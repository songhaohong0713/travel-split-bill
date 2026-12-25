"""Receipt associations and durable object cleanup, independent of money calculations."""

import logging
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import delete, func, select

from app.db.models import (
    ExpenseRecord,
    ReceiptCleanup,
    ReceiptImage,
    ReceiptJob,
    ReceiptViewCopy,
)
from app.providers.cloudbase_pg import CloudBasePgError
from app.providers.receipt_storage import ReceiptStorageError

logger = logging.getLogger(__name__)

# Far above a real day of travel. It bounds what one account can spend on
# recognition and storage; counting stored rows holds across instances.
RECEIPTS_PER_DAY = 100


def storage_error():
    return HTTPException(
        503,
        detail={
            "code": "RECEIPT_STORAGE_UNAVAILABLE",
            "message": "小票图片暂时无法保存或读取，请重试",
        },
    )


async def require_receipt_quota(cloud, session, user_id: str) -> None:
    since = datetime.now(UTC) - timedelta(days=1)
    if cloud is not None:
        rows = await cloud.request(
            "GET",
            "/receipt_images",
            params={
                "owner_id": f"eq.{user_id}",
                "created_at": f"gte.{since.isoformat()}",
                "select": "id",
                "limit": str(RECEIPTS_PER_DAY),
            },
        )
        used = len(rows) if isinstance(rows, list) else 0
    else:
        used = session.scalar(
            select(func.count())
            .select_from(ReceiptImage)
            .where(ReceiptImage.owner_id == user_id, ReceiptImage.created_at >= since)
        )
    if used >= RECEIPTS_PER_DAY:
        raise HTTPException(
            429,
            detail={
                "code": "RECEIPT_LIMIT_REACHED",
                "message": "最近 24 小时上传的小票太多了，请稍后再试，或手动填写",
            },
        )


async def discard_failed_upload(storage, key, cloud):
    try:
        await storage.delete(key)
    except ReceiptStorageError:
        # A concurrently deleted trip may have removed the reservation and its old queue item.
        try:
            await cloud.request("POST", "/receipt_cleanup", payload={"object_key": key})
        except CloudBasePgError:
            logger.warning("receipt_upload_cleanup_retry_pending")


async def image_for_job(trip_id, job_id, cloud, session):
    from app.api.v1.trips import _not_found

    try:
        UUID(str(job_id))
    except (ValueError, TypeError):
        raise _not_found() from None
    if cloud is not None:
        jobs = await cloud.request(
            "GET",
            "/receipt_jobs",
            params={"id": f"eq.{job_id}", "select": "image_id", "limit": "1"},
        )
        if not jobs:
            raise _not_found()
        images = await cloud.request(
            "GET",
            "/receipt_images",
            params={
                "id": f"eq.{jobs[0]['image_id']}",
                "trip_id": f"eq.{trip_id}",
                "select": "id,object_key,status",
                "limit": "1",
            },
        )
        if not images:
            raise _not_found()
        return images[0]
    job = session.get(ReceiptJob, job_id)
    image = session.get(ReceiptImage, job.image_id) if job else None
    if image is None or image.trip_id != trip_id:
        raise _not_found()
    return {"id": image.id, "object_key": image.object_key, "status": image.status}


async def validate_receipt_reference(trip_id, payload, cloud, session):
    if not payload.get("receipt_job_id"):
        return
    image = await image_for_job(trip_id, payload["receipt_job_id"], cloud, session)
    if image["status"] not in {"uploaded", "stored"}:
        raise HTTPException(
            409,
            detail={
                "code": "RECEIPT_NOT_READY",
                "message": "小票尚未保存成功，请重新上传",
            },
        )


def queue_image(session, image):
    if (
        image.status == "stored"
        and session.get(ReceiptCleanup, image.object_key) is None
    ):
        session.add(ReceiptCleanup(object_key=image.object_key))
    for copy in session.scalars(
        select(ReceiptViewCopy).where(ReceiptViewCopy.image_id == image.id)
    ).all():
        if session.get(ReceiptCleanup, copy.object_key) is None:
            session.add(ReceiptCleanup(object_key=copy.object_key))
        session.delete(copy)
    session.execute(delete(ReceiptJob).where(ReceiptJob.image_id == image.id))
    session.delete(image)


def cleanup_unreferenced(session, trip_id, previous_job):
    if not previous_job:
        return
    # Two-person trips have small ledgers. Scan only this trip, retaining shared attachments.
    records = session.scalars(
        select(ExpenseRecord).where(ExpenseRecord.trip_id == trip_id)
    ).all()
    if any(r.payload_json.get("receipt_job_id") == previous_job for r in records):
        return
    job = session.get(ReceiptJob, previous_job)
    image = session.get(ReceiptImage, job.image_id) if job else None
    if image and image.trip_id == trip_id:
        queue_image(session, image)


async def drain_cleanup(cloud, session, storage) -> bool:
    """Bounded, idempotent worker. Failed deletions remain queued for the next run.

    Returns whether another run is needed: the queue could not be read, a
    deletion failed, or there may be more rows than one run takes."""
    if storage is None:
        return False
    pending = False
    try:
        rows = (
            await cloud.request(
                "GET",
                "/receipt_cleanup",
                params={
                    "select": "object_key,attempts",
                    "order": "attempts.asc,created_at.asc",
                    "limit": "20",
                },
            )
            if cloud
            else session.scalars(
                select(ReceiptCleanup)
                .order_by(ReceiptCleanup.attempts, ReceiptCleanup.created_at)
                .limit(20)
            ).all()
        )
        pending = len(rows) >= 20
        for row in rows:
            key = row["object_key"] if cloud else row.object_key
            try:
                await storage.delete(key)
                if cloud:
                    await cloud.request(
                        "DELETE", "/receipt_cleanup", params={"object_key": f"eq.{key}"}
                    )
                else:
                    session.delete(row)
                    session.commit()
            except (ReceiptStorageError, CloudBasePgError):
                pending = True
                try:
                    if cloud:
                        await cloud.request(
                            "PATCH",
                            "/receipt_cleanup",
                            params={"object_key": f"eq.{key}"},
                            payload={"attempts": row.get("attempts", 0) + 1},
                        )
                    else:
                        row.attempts += 1
                        session.commit()
                except CloudBasePgError:
                    logger.warning("receipt_cleanup_retry_update_failed")
                logger.warning("receipt_cleanup_retry_pending")
    except CloudBasePgError:
        logger.warning("receipt_cleanup_queue_unavailable")
        return True
    return pending


async def sweep_inbox(storage, *, max_age_seconds: int = 3600) -> None:
    """Delete inbox objects the upload request never consumed."""
    if storage is None or not hasattr(storage, "list_inbox"):
        return
    from datetime import UTC, datetime, timedelta

    cutoff = datetime.now(UTC) - timedelta(seconds=max_age_seconds)
    try:
        rows = await storage.list_inbox()
    except ReceiptStorageError:
        logger.warning("receipt_inbox_list_failed")
        return
    for row in rows:
        name = str(row.get("name") or "")
        stamp = row.get("created_at") or row.get("updated_at")
        if not name.startswith("inbox/") or not isinstance(stamp, str):
            continue
        try:
            created = datetime.fromisoformat(stamp)
        except ValueError:
            continue
        if created.tzinfo is None:
            created = created.replace(tzinfo=UTC)
        if created > cutoff:
            continue
        try:
            await storage.delete_shared(name)
        except ReceiptStorageError:
            logger.warning("receipt_inbox_sweep_failed")


async def cleanup_after_request(cloud, storage):
    from app.db.session import SessionLocal

    with SessionLocal() as session:
        await drain_cleanup(cloud, session, storage)
    await sweep_inbox(storage)

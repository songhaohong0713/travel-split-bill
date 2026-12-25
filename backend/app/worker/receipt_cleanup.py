"""Retry the durable deletion queue: python -m app.worker.receipt_cleanup."""

import asyncio
import logging
import time

from sqlalchemy.exc import SQLAlchemyError

from app.core.receipt_files import drain_cleanup, sweep_inbox
from app.db.session import SessionLocal
from app.providers.cloudbase_pg import CloudBasePgClient
from app.providers.receipt_storage import ReceiptStorage

SWEEP_EVERY = 600
SWEEP_AFTER_WRITE = 7200


async def cleanup_loop(application, interval: float = 60):
    """Delete queued receipt files.

    The queue is filled by writes this service makes, so it is read once after
    start and then only after a write, or while a run left work behind. An
    idle instance sends the database nothing, which lets the database pause.

    Uploads nobody claimed are an hour old before they are swept, so the
    inbox is listed after start and every ten minutes for two hours after a
    write. Whether listing storage wakes the database is not known, so an
    idle instance does not do that either.
    """
    application.state.cleanup_due = True
    application.state.last_write = time.monotonic()
    swept = None
    while True:
        await asyncio.sleep(interval)
        try:
            if getattr(application.state, "cleanup_due", True):
                application.state.cleanup_due = False
                with SessionLocal() as session:
                    pending = await drain_cleanup(
                        getattr(application.state, "cloudbase_pg", None),
                        session,
                        application.state.receipt_storage,
                    )
                if pending:
                    application.state.cleanup_due = True
            now = time.monotonic()
            last_write = getattr(application.state, "last_write", now)
            if swept is None or (
                now - last_write < SWEEP_AFTER_WRITE and now - swept >= SWEEP_EVERY
            ):
                swept = now
                await sweep_inbox(application.state.receipt_storage)
        except SQLAlchemyError:
            application.state.cleanup_due = True
            logging.getLogger(__name__).warning(
                "receipt_cleanup_database_retry_pending"
            )


async def main():
    cloud = CloudBasePgClient.from_environment()
    storage = ReceiptStorage.from_environment()
    try:
        with SessionLocal() as session:
            await drain_cleanup(cloud, session, storage)
    finally:
        await cloud.aclose()
        await storage.aclose()


if __name__ == "__main__":
    asyncio.run(main())

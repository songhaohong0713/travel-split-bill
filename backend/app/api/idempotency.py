"""Replay a stored mutation when the client retries with the same key."""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

from fastapi import HTTPException, status
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.db.models import IdempotencyRecord
from app.providers.cloudbase_pg import (
    CloudBasePgClient,
    CloudBasePgConfigurationError,
    CloudBasePgRequestError,
    CloudBasePgUnavailable,
)


def parse_idempotency_key(raw: str | None) -> str | None:
    if raw is None:
        return None
    try:
        UUID(raw)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"code": "IDEMPOTENCY_KEY_INVALID", "message": "幂等键格式无效"},
        ) from exc
    return raw


def fingerprint(payload: Any) -> str:
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)


def replay_response(stored: dict[str, Any], expected: str) -> JSONResponse:
    if stored.get("fingerprint") == expected:
        return JSONResponse(
            status_code=int(stored.get("status_code") or 200),
            content=stored.get("response"),
        )
    raise HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={"code": "IDEMPOTENCY_KEY_REUSED", "message": "上一次已保存"},
    )


def _stored_payload(raw: Any) -> dict[str, Any] | None:
    if isinstance(raw, dict):
        data = raw
    elif isinstance(raw, str):
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            return None
    else:
        return None
    return data if isinstance(data, dict) and "fingerprint" in data else None


async def load_replay(
    *,
    key: str | None,
    user_id: str,
    expected: str,
    session,
    cloud: CloudBasePgClient | None,
) -> JSONResponse | None:
    if key is None:
        return None
    stored = await _load_stored(key, user_id, session, cloud)
    if stored is None:
        return None
    return replay_response(stored, expected)


async def remember(
    *,
    key: str | None,
    user_id: str,
    expected: str,
    status_code: int,
    response: Any,
    session,
    cloud: CloudBasePgClient | None,
) -> None:
    if key is None:
        return
    payload = {
        "fingerprint": expected,
        "status_code": status_code,
        "response": response,
    }
    encoded = json.dumps(payload, default=str)
    if cloud is not None:
        try:
            await cloud.rpc(
                "tsb_put_idempotency",
                {
                    "p_owner_id": user_id,
                    "p_key": key,
                    "p_status": status_code,
                    "p_response": encoded,
                },
            )
        except (
            CloudBasePgConfigurationError,
            CloudBasePgRequestError,
            CloudBasePgUnavailable,
        ) as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail={
                    "code": "DATABASE_UNAVAILABLE",
                    "message": "CloudBase PostgreSQL is unavailable",
                },
            ) from exc
        return
    session.add(
        IdempotencyRecord(
            owner_id=user_id,
            key=key,
            status_code=status_code,
            response_json=encoded,
        )
    )
    try:
        session.commit()
    except IntegrityError:
        session.rollback()


async def _load_stored(key, user_id, session, cloud) -> dict[str, Any] | None:
    if cloud is not None:
        try:
            result = await cloud.rpc(
                "tsb_get_idempotency",
                {"p_owner_id": user_id, "p_key": key},
            )
        except (
            CloudBasePgConfigurationError,
            CloudBasePgRequestError,
            CloudBasePgUnavailable,
        ) as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail={
                    "code": "DATABASE_UNAVAILABLE",
                    "message": "CloudBase PostgreSQL is unavailable",
                },
            ) from exc
        if not isinstance(result, dict):
            return None
        return _stored_payload(result.get("response_json"))
    existing = session.scalar(
        select(IdempotencyRecord).where(
            IdempotencyRecord.owner_id == user_id,
            IdempotencyRecord.key == key,
        )
    )
    if existing is None:
        return None
    return _stored_payload(existing.response_json)

from datetime import date
from typing import Annotated, Literal
from uuid import uuid4

import httpx
from fastapi import APIRouter, Header, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.api.dependencies import CurrentUser, DbSession
from app.api.idempotency import (
    fingerprint,
    load_replay,
    parse_idempotency_key,
    remember,
)
from app.api.v1.trips import _not_found, require_trip_member
from app.core.allocation import Allocation
from app.core.business_time import business_today
from app.core.limits import MAX_TRIP_MEMBERS
from app.core.money import Money
from app.core.settlement import (
    Adjustment,
    Expense,
    LineItem,
    calculate_grouped_settlement,
)
from app.db.models import SettlementVersion, Trip
from app.providers.cloudbase_pg import (
    CloudBasePgClient,
    CloudBasePgConfigurationError,
    CloudBasePgUnavailable,
)
from app.providers.rates import FrankfurterRates, RateUnavailable

router = APIRouter(prefix="/v1", tags=["settlements"])


class MoneyInput(BaseModel):
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    amount: str = Field(pattern=r"^-?\d+(\.\d+)?$", max_length=24)

    def to_money(self) -> Money:
        return Money(currency=self.currency, amount=self.amount)


class ItemInput(BaseModel):
    item_id: str = Field(min_length=1, max_length=120)
    amount: MoneyInput
    allocation: dict[str, str]
    tax_amount: MoneyInput | None = None
    tax_included: bool = False
    allocation_amounts: dict[str, str] | None = None

    def to_line_item(self) -> LineItem:
        return LineItem(
            item_id=self.item_id,
            amount=self.amount.to_money(),
            allocation=Allocation.from_shares(self.allocation),
            tax_amount=self.tax_amount.to_money() if self.tax_amount else None,
            tax_included=self.tax_included,
            allocation_amounts=self.allocation_amounts,
        )


class AdjustmentInput(BaseModel):
    adjustment_id: str
    amount: MoneyInput
    allocation: dict[str, str]
    reason: str
    received_by: str | None = None

    def to_adjustment(self) -> Adjustment:
        return Adjustment(
            adjustment_id=self.adjustment_id,
            amount=self.amount.to_money(),
            allocation=Allocation.from_shares(self.allocation),
            reason=self.reason,
            received_by=self.received_by,
        )


class ExpenseInput(BaseModel):
    calculation_version: Literal["legacy", "v2", "v3"] = "legacy"
    expense_id: str
    payer_id: str
    items: list[ItemInput] = Field(min_length=1, max_length=1000)
    adjustments: list[AdjustmentInput] = []
    actual_payment: MoneyInput | None = None
    reference_rate: str | None = None
    reference_rate_source: str | None = None
    payment_to_settlement_rate: str | None = None
    payment_to_settlement_rate_source: str | None = None
    rounding_owner_id: str | None = None
    settlement_currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")

    def to_expense(self, default_settlement_currency: str) -> Expense:
        return Expense(
            calculation_version=self.calculation_version,
            expense_id=self.expense_id,
            payer_id=self.payer_id,
            items=tuple(item.to_line_item() for item in self.items),
            adjustments=tuple(
                adjustment.to_adjustment() for adjustment in self.adjustments
            ),
            actual_payment=self.actual_payment.to_money()
            if self.actual_payment
            else None,
            reference_rate=self.reference_rate,
            reference_rate_source=self.reference_rate_source,
            payment_to_settlement_rate=self.payment_to_settlement_rate,
            payment_to_settlement_rate_source=self.payment_to_settlement_rate_source,
            rounding_owner_id=self.rounding_owner_id,
            settlement_currency=self.settlement_currency or default_settlement_currency,
        )


class PreviewRequest(BaseModel):
    # Up to a full trip: the expense page previews every member's share.
    participants: list[str] = Field(min_length=1, max_length=MAX_TRIP_MEMBERS)
    settlement_currency: str = Field(pattern=r"^[A-Z]{3}$")
    expenses: list[ExpenseInput] = Field(max_length=1000)


class PublishRequest(PreviewRequest):
    # Publishing keeps its two-person limit; only the preview was widened.
    participants: list[str] = Field(min_length=1, max_length=2)


def _calculate(body: PreviewRequest):
    try:
        expenses = tuple(e.to_expense(body.settlement_currency) for e in body.expenses)
        return _grouped_payload(tuple(body.participants), expenses)
    except (ValueError, ArithmeticError) as exc:
        raise HTTPException(
            422,
            detail={
                "code": "INVALID_SETTLEMENT",
                "message": "分摊或汇率数据无效，请核对后重试",
            },
        ) from exc


def _money(money: Money) -> dict[str, str]:
    return {"currency": money.currency, "amount": money.amount}


def _result_payload(result) -> dict[str, object]:
    return {
        "responsibility_by_participant": {
            key: _money(value)
            for key, value in result.responsibility_by_participant.items()
        },
        "paid_by_participant": {
            key: _money(value) for key, value in result.paid_by_participant.items()
        },
        "net_by_participant": {
            key: _money(value) for key, value in result.net_by_participant.items()
        },
        "transfers": [
            {
                "from_participant_id": transfer.from_participant_id,
                "to_participant_id": transfer.to_participant_id,
                "amount": _money(transfer.amount),
            }
            for transfer in result.transfers
        ],
        "audit_lines": [
            {
                "expense_id": line.expense_id,
                "participant_id": line.participant_id,
                "amount": _money(line.amount),
                "reason": line.reason,
                "rate_source": line.rate_source,
            }
            for line in result.audit_lines
        ],
    }


def _grouped_payload(
    participants: tuple[str, ...], expenses: tuple[Expense, ...]
) -> dict[str, object]:
    groups = calculate_grouped_settlement(participants, expenses)
    result: dict[str, object] = {
        "groups": [
            {"currency": currency, **_result_payload(group)}
            for currency, group in groups.items()
        ]
    }
    if len(groups) == 1:
        result.update(_result_payload(next(iter(groups.values()))))
    return result


async def _trip_today(trip_id: str, request: Request, session, user_id: str) -> str:
    cloud = _cloudbase(request)
    if cloud is not None:
        try:
            members = await cloud.request(
                "GET",
                "/trip_members",
                params={
                    "trip_id": f"eq.{trip_id}",
                    "user_id": f"eq.{user_id}",
                    "select": "id",
                    "limit": "1",
                },
            )
            rows = await cloud.request(
                "GET",
                "/trips",
                params={
                    "id": f"eq.{trip_id}",
                    "select": "timezone_offset_minutes",
                    "limit": "1",
                },
            )
        except (CloudBasePgConfigurationError, CloudBasePgUnavailable) as exc:
            raise _cloudbase_error(exc) from exc
        if not isinstance(members, list) or not members or not isinstance(rows, list) or not rows:
            raise _not_found()
        return _calendar_today(rows[0].get("timezone_offset_minutes"))
    trip = require_trip_member(session, trip_id, user_id)
    return _calendar_today(trip.timezone_offset_minutes)


def _calendar_today(offset) -> str:
    from app.core.ledger import trip_today

    return trip_today({"timezone_offset_minutes": offset})


def _cloudbase(request: Request) -> CloudBasePgClient | None:
    return getattr(request.app.state, "cloudbase_pg", None)


def _cloudbase_error(exc: Exception) -> HTTPException:
    return HTTPException(
        status_code=503,
        detail={
            "code": "DATABASE_UNAVAILABLE",
            "message": "CloudBase PostgreSQL is unavailable",
        },
    )


@router.get("/exchange-rates")
async def exchange_rate(
    request: Request,
    user_id: CurrentUser,
    session: DbSession,
    requested_date: Annotated[date, Query(alias="date")],
    from_currency: Annotated[str, Query(pattern=r"^[A-Z]{3}$")],
    to_currency: Annotated[str, Query(pattern=r"^[A-Z]{3}$")],
    trip_id: Annotated[str | None, Query()] = None,
) -> dict[str, object]:
    today = None
    if trip_id:
        today = await _trip_today(trip_id, request, session, user_id)
    # Money paid before its day in the ledger, such as a ticket booked ahead,
    # is converted at the latest rate there is. The provider still refuses a
    # future date; which day is "today" is decided here, in the trip's timezone.
    rate_date = min(requested_date, date.fromisoformat(today or business_today()))
    try:
        async with httpx.AsyncClient() as client:
            quote = await FrankfurterRates(client).quote(
                rate_date, from_currency, to_currency, today=today
            )
    except RateUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={"code": "RATE_UNAVAILABLE", "message": str(exc)},
        ) from exc
    quote["requested_date"] = requested_date.isoformat()
    quote["rate_date"] = rate_date.isoformat()
    return {"data": quote}


@router.post("/trips/{trip_id}/settlements/preview")
async def preview_settlement(
    trip_id: str,
    body: PreviewRequest,
    http_request: Request,
    session: DbSession,
    user_id: CurrentUser,
) -> dict[str, object]:
    cloudbase = _cloudbase(http_request)
    if cloudbase is not None:
        try:
            rows = await cloudbase.request(
                "GET",
                "/trip_members",
                params={
                    "trip_id": f"eq.{trip_id}",
                    "user_id": f"eq.{user_id}",
                    "select": "id",
                    "limit": "1",
                },
            )
        except (CloudBasePgConfigurationError, CloudBasePgUnavailable) as exc:
            raise _cloudbase_error(exc) from exc
        if not isinstance(rows, list) or not rows:
            raise _not_found()
    else:
        require_trip_member(session, trip_id, user_id)
    return {"data": _calculate(body)}


@router.post(
    "/trips/{trip_id}/settlements/publish", status_code=status.HTTP_201_CREATED
)
async def publish_settlement(
    trip_id: str,
    body: PublishRequest,
    http_request: Request,
    session: DbSession,
    user_id: CurrentUser,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
):
    key = parse_idempotency_key(idempotency_key)
    expected = fingerprint(
        {
            "op": "publish_settlement",
            "trip_id": trip_id,
            "body": body.model_dump(mode="json"),
        }
    )
    replayed = await load_replay(
        key=key,
        user_id=user_id,
        expected=expected,
        session=session,
        cloud=_cloudbase(http_request),
    )
    if replayed is not None:
        return replayed
    projection = _calculate(body)
    projection["kind"] = "calculation_snapshot"
    cloudbase = _cloudbase(http_request)
    if cloudbase is not None:
        version_id = str(uuid4())
        try:
            response = await cloudbase.rpc(
                "tsb_publish_settlement_version",
                {
                    "p_version_id": version_id,
                    "p_trip_id": trip_id,
                    "p_owner_id": user_id,
                    "p_result": projection,
                    "p_public": projection,
                },
            )
        except (CloudBasePgConfigurationError, CloudBasePgUnavailable) as exc:
            raise _cloudbase_error(exc) from exc
        if not isinstance(response, dict) or response.get("not_found"):
            raise _not_found()
        published = {
            "data": {
                "id": str(response["id"]),
                "trip_id": trip_id,
                "result": projection,
            }
        }
        await remember(
            key=key,
            user_id=user_id,
            expected=expected,
            status_code=201,
            response=published,
            session=session,
            cloud=cloudbase,
        )
        return published
    trip = session.scalar(
        select(Trip).where(Trip.id == trip_id, Trip.owner_id == user_id)
    )
    if trip is None:
        raise _not_found()
    version = SettlementVersion(
        trip_id=trip_id, result_json=projection, public_json=projection
    )
    session.add(version)
    session.flush()
    trip.latest_version_id = version.id
    session.commit()
    published = {"data": {"id": version.id, "trip_id": trip_id, "result": projection}}
    await remember(
        key=key,
        user_id=user_id,
        expected=expected,
        status_code=201,
        response=published,
        session=session,
        cloud=None,
    )
    return published

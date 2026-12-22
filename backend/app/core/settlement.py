from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import ROUND_DOWN, ROUND_FLOOR, Decimal

from app.core.allocation import Allocation, allocate_decimal
from app.core.money import (
    Money,
    currency_scale,
    decimal_from_string,
    decimal_to_string,
    quantize_decimal,
    quantized_money,
)


@dataclass(frozen=True)
class LineItem:
    item_id: str
    amount: Money
    allocation: Allocation
    tax_amount: Money | None = None
    tax_included: bool = False
    allocation_amounts: dict[str, str] | None = None


@dataclass(frozen=True)
class Adjustment:
    adjustment_id: str
    amount: Money
    allocation: Allocation
    reason: str
    received_by: str | None = None


@dataclass(frozen=True)
class Expense:
    expense_id: str
    payer_id: str
    items: tuple[LineItem, ...]
    adjustments: tuple[Adjustment, ...] = field(default_factory=tuple)
    actual_payment: Money | None = None
    reference_rate: str | None = None
    reference_rate_source: str | None = None
    payment_to_settlement_rate: str | None = None
    payment_to_settlement_rate_source: str | None = None
    rounding_owner_id: str | None = None
    settlement_currency: str | None = None
    calculation_version: str = "legacy"


@dataclass(frozen=True)
class CalculateSettlementInput:
    settlement_currency: str
    participants: tuple[str, ...]
    expenses: tuple[Expense, ...]


@dataclass(frozen=True)
class AuditLine:
    expense_id: str
    participant_id: str
    amount: Money
    reason: str
    rate_source: str


@dataclass(frozen=True)
class Transfer:
    from_participant_id: str
    to_participant_id: str
    amount: Money


@dataclass(frozen=True)
class SettlementResult:
    responsibility_by_participant: dict[str, Money]
    paid_by_participant: dict[str, Money]
    net_by_participant: dict[str, Money]
    transfers: tuple[Transfer, ...]
    audit_lines: tuple[AuditLine, ...]


def later_tax_refund(
    *,
    adjustment_id: str,
    amount: Money,
    received_by: str,
    items: Sequence[LineItem],
) -> Adjustment:
    if amount.decimal >= 0:
        raise ValueError("a later tax refund must be a negative amount")
    tax_by_participant: dict[str, Decimal] = {}
    for item in sorted(items, key=lambda value: value.item_id):
        if item.tax_amount is None:
            raise ValueError("every item needs tax_amount for a tax-based refund")
        if item.tax_amount.currency != amount.currency:
            raise ValueError("refund and item tax currencies must match")
        for participant_id, tax in allocate_decimal(
            item.tax_amount.decimal, item.allocation
        ).items():
            tax_by_participant[participant_id] = (
                tax_by_participant.get(participant_id, Decimal(0)) + tax
            )
    positive_tax = {
        participant_id: tax
        for participant_id, tax in tax_by_participant.items()
        if tax > 0
    }
    if not positive_tax:
        raise ValueError("tax-based refund requires positive allocated item tax")
    allocation = Allocation.from_weights(
        {
            participant_id: decimal_to_string(tax)
            for participant_id, tax in positive_tax.items()
        }
    )
    return Adjustment(
        adjustment_id=adjustment_id,
        amount=amount,
        allocation=allocation,
        reason="later_tax_refund",
        received_by=received_by,
    )


def calculate_settlement(data: CalculateSettlementInput) -> SettlementResult:
    participants = _validated_participants(data.participants)
    settlement_currency = data.settlement_currency
    quantize_decimal(Decimal(0), settlement_currency)

    responsibility = {participant_id: Decimal(0) for participant_id in participants}
    paid = {participant_id: Decimal(0) for participant_id in participants}
    audit_lines: list[AuditLine] = []

    for expense in sorted(data.expenses, key=lambda value: value.expense_id):
        expense_responsibility, expense_paid, expense_audit = _calculate_expense(
            expense=expense,
            participants=participants,
            settlement_currency=settlement_currency,
        )
        for participant_id in participants:
            responsibility[participant_id] += expense_responsibility[participant_id]
            paid[participant_id] += expense_paid[participant_id]
        audit_lines.extend(expense_audit)

    net = {
        participant_id: paid[participant_id] - responsibility[participant_id]
        for participant_id in participants
    }
    if sum(net.values(), start=Decimal(0)) != Decimal(0):
        raise AssertionError("quantized net balances must sum to zero")

    return SettlementResult(
        responsibility_by_participant=_money_map(responsibility, settlement_currency),
        paid_by_participant=_money_map(paid, settlement_currency),
        net_by_participant=_money_map(net, settlement_currency),
        transfers=minimum_transfers(net, settlement_currency),
        audit_lines=tuple(audit_lines),
    )


def calculate_grouped_settlement(
    participants: tuple[str, ...], expenses: tuple[Expense, ...]
) -> dict[str, SettlementResult]:
    groups: dict[str, list[Expense]] = {}
    for expense in expenses:
        if not expense.items:
            raise ValueError("expense must include at least one item")
        currency = expense.settlement_currency or expense.items[0].amount.currency
        groups.setdefault(currency, []).append(expense)
    return {
        currency: calculate_settlement(
            CalculateSettlementInput(
                settlement_currency=currency,
                participants=participants,
                expenses=tuple(group),
            )
        )
        for currency, group in sorted(groups.items())
    }


def _calculate_expense(
    *,
    expense: Expense,
    participants: tuple[str, ...],
    settlement_currency: str,
) -> tuple[dict[str, Decimal], dict[str, Decimal], list[AuditLine]]:
    if expense.payer_id not in participants:
        raise ValueError(f"unknown payer: {expense.payer_id}")
    if not expense.items:
        raise ValueError("expense must include at least one item")

    source_currency = expense.items[0].amount.currency
    components: list[tuple[str, Decimal, str]] = []
    base_total = Decimal(0)
    cash_adjustments: list[Adjustment] = []

    for item in sorted(expense.items, key=lambda value: value.item_id):
        _require_currency(item.amount, source_currency)
        _validate_allocation(item.allocation, participants)
        base_total += item.amount.decimal
        if (
            expense.calculation_version in ("v2", "v3")
            and item.allocation_amounts is not None
        ):
            exact = {
                pid: decimal_from_string(value)
                for pid, value in item.allocation_amounts.items()
            }
            if set(exact) != set(item.allocation.participant_ids) or any(
                pid not in participants for pid in exact
            ):
                raise ValueError("exact allocation members must match item allocation")
            if any(
                value < 0 or quantize_decimal(value, source_currency) != value
                for value in exact.values()
            ):
                raise ValueError(
                    "exact allocations must use nonnegative source minor units"
                )
            if sum(exact.values(), Decimal(0)) != item.amount.decimal:
                raise ValueError("exact allocations must total item amount")
            components.extend(
                (pid, value, f"item:{item.item_id}") for pid, value in exact.items()
            )
        else:
            _append_allocated_component(
                components, item.amount.decimal, item.allocation, f"item:{item.item_id}"
            )
        if item.tax_amount is not None:
            _require_currency(item.tax_amount, source_currency)
            if not item.tax_included:
                base_total += item.tax_amount.decimal
                _append_allocated_component(
                    components,
                    item.tax_amount.decimal,
                    item.allocation,
                    f"item_tax:{item.item_id}",
                )

    for adjustment in sorted(
        expense.adjustments, key=lambda value: value.adjustment_id
    ):
        _require_currency(adjustment.amount, source_currency)
        _validate_allocation(adjustment.allocation, participants)
        _append_allocated_component(
            components,
            adjustment.amount.decimal,
            adjustment.allocation,
            adjustment.reason,
        )
        if adjustment.received_by is None:
            base_total += adjustment.amount.decimal
        else:
            if adjustment.received_by not in participants:
                raise ValueError(
                    f"unknown adjustment recipient: {adjustment.received_by}"
                )
            if adjustment.amount.decimal >= 0:
                raise ValueError("received adjustments must be negative refunds")
            cash_adjustments.append(adjustment)

    if expense.calculation_version not in ("legacy", "v2", "v3"):
        raise ValueError("unknown calculation version")
    if expense.calculation_version == "v2":
        # Quantize each source component before conversion; the payer absorbs tails.
        quantum = Decimal(1).scaleb(-currency_scale(source_currency))
        quantized_components = []
        remainder = Decimal(0)
        for participant_id, value, reason in components:
            rounded = value.quantize(quantum, rounding=ROUND_DOWN)
            remainder += value - rounded
            quantized_components.append((participant_id, rounded, reason))
        quantized_components.append((expense.payer_id, remainder, "source_rounding"))
        components = quantized_components

    rate, rate_source, base_paid = _resolve_rate(
        expense=expense,
        source_currency=source_currency,
        settlement_currency=settlement_currency,
        base_total=base_total,
    )

    raw_responsibility = {participant_id: Decimal(0) for participant_id in participants}
    audit_lines: list[AuditLine] = []
    for participant_id, source_amount, reason in components:
        converted = source_amount * rate
        raw_responsibility[participant_id] += converted
        audit_lines.append(
            AuditLine(
                expense_id=expense.expense_id,
                participant_id=participant_id,
                amount=Money.from_decimal(settlement_currency, converted),
                reason=reason,
                rate_source=rate_source,
            )
        )

    raw_paid = {participant_id: Decimal(0) for participant_id in participants}
    raw_paid[expense.payer_id] += base_paid
    for adjustment in cash_adjustments:
        assert adjustment.received_by is not None
        raw_paid[adjustment.received_by] += adjustment.amount.decimal * rate
    expense_paid = {
        participant_id: quantize_decimal(amount, settlement_currency)
        for participant_id, amount in raw_paid.items()
    }

    if expense.calculation_version == "v3":
        expense_responsibility = _round_to_total(
            raw_responsibility,
            total=sum(expense_paid.values(), start=Decimal(0)),
            sharing={pid for pid, amount, _ in components if amount != 0},
            currency=settlement_currency,
        )
    else:
        expense_responsibility = {
            participant_id: quantize_decimal(amount, settlement_currency)
            for participant_id, amount in raw_responsibility.items()
        }
    for participant_id in participants:
        quantization_difference = (
            expense_responsibility[participant_id] - raw_responsibility[participant_id]
        )
        if quantization_difference != 0:
            audit_lines.append(
                AuditLine(
                    expense_id=expense.expense_id,
                    participant_id=participant_id,
                    amount=Money.from_decimal(
                        settlement_currency, quantization_difference
                    ),
                    reason="quantization",
                    rate_source=rate_source,
                )
            )

    if expense.calculation_version == "v3":
        # Shares already total what was paid, so nobody absorbs a difference.
        return expense_responsibility, expense_paid, audit_lines

    rounding_owner = (
        expense.payer_id
        if expense.calculation_version == "v2"
        else expense.rounding_owner_id or expense.payer_id
    )
    if rounding_owner not in participants:
        raise ValueError(f"unknown rounding owner: {rounding_owner}")
    rounding_difference = sum(expense_paid.values(), start=Decimal(0)) - sum(
        expense_responsibility.values(), start=Decimal(0)
    )
    expense_responsibility[rounding_owner] += rounding_difference
    audit_lines.append(
        AuditLine(
            expense_id=expense.expense_id,
            participant_id=rounding_owner,
            amount=quantized_money(settlement_currency, rounding_difference),
            reason="rounding",
            rate_source=rate_source,
        )
    )
    return expense_responsibility, expense_paid, audit_lines


def _round_to_total(
    raw: dict[str, Decimal], *, total: Decimal, sharing: set[str], currency: str
) -> dict[str, Decimal]:
    """Round shares down, then hand the missing minor units out one each.

    The largest dropped fraction goes first and participant id breaks ties, so
    the result never depends on input order. Refunds are rounded on their own
    and can leave the shares above the total; units then come back from the
    smallest fraction first. People without a share stay at zero.
    """
    unit = Decimal(1).scaleb(-currency_scale(currency))
    rounded = {pid: Decimal(0) for pid in raw}
    for pid in sharing:
        rounded[pid] = raw[pid].quantize(unit, rounding=ROUND_FLOOR)
    missing = int((total - sum(rounded.values(), start=Decimal(0))) / unit)
    if missing == 0:
        return rounded
    if not sharing:
        raise ValueError("a paid expense needs at least one share")
    sign = 1 if missing > 0 else -1
    order = sorted(sharing, key=lambda pid: (sign * (rounded[pid] - raw[pid]), pid))
    for index in range(abs(missing)):
        rounded[order[index % len(order)]] += sign * unit
    return rounded


def _resolve_rate(
    *,
    expense: Expense,
    source_currency: str,
    settlement_currency: str,
    base_total: Decimal,
) -> tuple[Decimal, str, Decimal]:
    if expense.actual_payment is not None:
        if base_total == 0:
            raise ValueError("cannot map an actual payment from a zero source total")
        payment_rate = Decimal(1)
        payment_rate_source = "same-currency"
        if expense.actual_payment.currency != settlement_currency:
            if expense.payment_to_settlement_rate is None:
                raise ValueError(
                    "actual payment needs a saved rate to use another settlement currency"
                )
            payment_rate = decimal_from_string(
                expense.payment_to_settlement_rate, label="payment to settlement rate"
            )
            if payment_rate <= 0:
                raise ValueError("payment to settlement rate must be positive")
            payment_rate_source = (
                expense.payment_to_settlement_rate_source or "payment-reference-rate"
            )
        return (
            (expense.actual_payment.decimal / base_total) * payment_rate,
            "actual-payment"
            if payment_rate_source == "same-currency"
            else f"actual-payment+{payment_rate_source}",
            expense.actual_payment.decimal * payment_rate,
        )
    if source_currency == settlement_currency:
        return Decimal(1), "same-currency", base_total
    if expense.reference_rate is None:
        raise ValueError(
            "cross-currency expense requires actual payment or a saved rate"
        )
    rate = decimal_from_string(expense.reference_rate, label="reference rate")
    if rate <= 0:
        raise ValueError("reference rate must be positive")
    source = expense.reference_rate_source or "reference-rate"
    return rate, source, base_total * rate


def _append_allocated_component(
    components: list[tuple[str, Decimal, str]],
    amount: Decimal,
    allocation: Allocation,
    reason: str,
) -> None:
    if not reason:
        raise ValueError("audit reason cannot be empty")
    for participant_id, participant_amount in allocate_decimal(
        amount, allocation
    ).items():
        components.append((participant_id, participant_amount, reason))


def _validate_allocation(allocation: Allocation, participants: tuple[str, ...]) -> None:
    unknown = set(allocation.participant_ids) - set(participants)
    if unknown:
        raise ValueError(f"allocation includes unknown participants: {sorted(unknown)}")


def _require_currency(amount: Money, currency: str) -> None:
    if amount.currency != currency:
        raise ValueError("all expense components must use the same source currency")


def _validated_participants(participants: Sequence[str]) -> tuple[str, ...]:
    if not participants:
        raise ValueError("settlement needs at least one participant")
    if any(not participant_id for participant_id in participants):
        raise ValueError("participant id cannot be empty")
    if len(set(participants)) != len(participants):
        raise ValueError("participant ids must be unique")
    return tuple(sorted(participants))


def _money_map(values: dict[str, Decimal], currency: str) -> dict[str, Money]:
    return {
        participant_id: quantized_money(currency, value)
        for participant_id, value in values.items()
    }


def minimum_transfers(net: dict[str, Decimal], currency: str) -> tuple[Transfer, ...]:
    creditors = sorted(
        (
            (participant_id, amount)
            for participant_id, amount in net.items()
            if amount > 0
        ),
        key=lambda value: (-value[1], value[0]),
    )
    debtors = sorted(
        (
            (participant_id, -amount)
            for participant_id, amount in net.items()
            if amount < 0
        ),
        key=lambda value: (-value[1], value[0]),
    )
    transfers: list[Transfer] = []
    creditor_index = 0
    debtor_index = 0
    while creditor_index < len(creditors) and debtor_index < len(debtors):
        creditor_id, credit = creditors[creditor_index]
        debtor_id, debt = debtors[debtor_index]
        amount = min(credit, debt)
        transfers.append(
            Transfer(
                from_participant_id=debtor_id,
                to_participant_id=creditor_id,
                amount=quantized_money(currency, amount),
            )
        )
        credit -= amount
        debt -= amount
        creditors[creditor_index] = (creditor_id, credit)
        debtors[debtor_index] = (debtor_id, debt)
        if credit == 0:
            creditor_index += 1
        if debt == 0:
            debtor_index += 1
    return tuple(transfers)

"""Saved results of the legacy and v2 algorithms, recorded before v3 existed.

Stored expenses keep the version they were saved with, so these must never
change. Do not regenerate the file to make a failing test pass. It was written
with: uv run python backend/tests/unit/rounding_baseline.py
"""

import json
import random
from pathlib import Path

from app.api.v1.settlements import ExpenseInput
from app.core.settlement import calculate_grouped_settlement

PATH = Path(__file__).with_name("rounding_baseline.json")
PEOPLE = ("a", "b", "c", "d", "e", "f")
DIGITS = {"JPY": 0, "CNY": 2, "USD": 2}
SCALE = 10**18


def decimal(units: int, digits: int) -> str:
    sign, text = "-" if units < 0 else "", str(abs(units)).rjust(digits + 1, "0")
    return f"{sign}{text[:-digits]}.{text[-digits:]}" if digits else sign + text


def shares(rng: random.Random, people: list[str]) -> dict[str, str]:
    weights = [rng.choice((1, 1, 1, 2, 3)) for _ in people]
    parts = [SCALE * weight // sum(weights) for weight in weights]
    parts[-1] += SCALE - sum(parts)
    return {pid: decimal(part, 18) for pid, part in zip(people, parts, strict=True)}


def amounts(rng: random.Random, total: int, people: list[str]) -> list[int]:
    cuts = sorted(rng.randint(0, total) for _ in people[1:])
    return [b - a for a, b in zip([0, *cuts], [*cuts, total], strict=True)]


def make_case(rng: random.Random, version: str) -> tuple[list[str], dict]:
    people = list(PEOPLE[: rng.randint(2, 6)])
    payer = rng.choice(people)
    sharing = [p for p in people if p != payer] if rng.random() < 0.4 else people
    source, target = rng.choice(list(DIGITS)), rng.choice(("CNY", "CNY", "JPY"))
    digits = DIGITS[source]

    def money(units: int, currency: str = source) -> dict[str, str]:
        return {"currency": currency, "amount": decimal(units, DIGITS[currency])}

    items = []
    for index in range(rng.randint(1, 4)):
        total = rng.randint(1, 200_000)
        item = {
            "item_id": f"i{index}",
            "amount": money(total),
            "allocation": shares(rng, sharing),
        }
        if rng.random() < 0.4:
            parts = amounts(rng, total, sharing)
            item["allocation_amounts"] = {
                pid: decimal(part, digits)
                for pid, part in zip(sharing, parts, strict=True)
            }
        if rng.random() < 0.2:
            item["tax_amount"] = money(rng.randint(1, 500))
            item["tax_included"] = rng.random() < 0.5
        items.append(item)
    adjustments = []
    if rng.random() < 0.3:
        adjustments.append(
            {
                "adjustment_id": "x",
                "amount": money(-rng.randint(1, 300)),
                "allocation": shares(rng, sharing),
                "reason": "shared_discount_or_refund",
                "received_by": rng.choice((None, rng.choice(people))),
            }
        )
    bill = {
        "calculation_version": version,
        "expense_id": "e",
        "payer_id": payer,
        "items": items,
        "adjustments": adjustments,
        "settlement_currency": target,
    }
    rate = decimal(rng.randint(1, 3_000_000), 6)
    if rng.random() < 0.25:
        paid_in = rng.choice(("CNY", "JPY"))
        bill["actual_payment"] = money(rng.randint(1, 500_000), paid_in)
        if paid_in != target:
            bill["payment_to_settlement_rate"] = rate
    elif source != target:
        bill["reference_rate"] = rate
    return people, bill


def calculate(people: list[str], bill: dict) -> dict:
    expense = ExpenseInput.model_validate(bill).to_expense(bill["settlement_currency"])
    result = calculate_grouped_settlement(tuple(people), (expense,))[
        bill["settlement_currency"]
    ]
    return {
        "responsibility": {
            pid: money.amount
            for pid, money in result.responsibility_by_participant.items()
        },
        "paid": {
            pid: money.amount for pid, money in result.paid_by_participant.items()
        },
        "transfers": [
            [t.from_participant_id, t.to_participant_id, t.amount.amount]
            for t in result.transfers
        ],
    }


if __name__ == "__main__":
    generator = random.Random(20261222)
    cases = []
    for number in range(240):
        members, saved = make_case(generator, ("legacy", "v2")[number % 2])
        cases.append(
            {"people": members, "bill": saved, "result": calculate(members, saved)}
        )
    PATH.write_text(
        "[\n" + ",\n".join(json.dumps(case, separators=(",", ":")) for case in cases) + "\n]\n",
        encoding="utf-8",
    )

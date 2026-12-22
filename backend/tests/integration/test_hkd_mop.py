"""Trips settled in Hong Kong dollars or Macau patacas."""

from pathlib import Path
from uuid import uuid4

import pytest
from postgres_scratch import requires_postgres
from test_ledger import auth
from test_ledger import ledger as ledger  # noqa: PLC0414
from test_payment_projection_postgres import TRANSFER, commit
from test_payment_projection_postgres import psql as psql  # noqa: PLC0414

MIGRATION = Path("cloudbase/migrations/20261222020000_hkd_mop_currencies.sql")


@pytest.mark.parametrize(
    ("settlement", "spent", "rate", "owed"),
    [
        ("HKD", "HKD", None, "50.03"),
        ("MOP", "MOP", None, "50.03"),
        ("MOP", "HKD", "1.03", "51.53"),
        ("HKD", "CNY", "1.1698", "58.53"),
        ("CNY", "MOP", "0.82998", "41.52"),
    ],
)
def test_record_and_settle(ledger, settlement, spent, rate, owed):
    c, _ = ledger
    trip = c.post(
        "/v1/trips",
        headers=auth(),
        json={
            "name": "港澳",
            "default_currency": settlement,
            "timezone_offset_minutes": -480,
        },
    ).json()["data"]["id"]
    base = f"/v1/trips/{trip}"
    invite = c.post(base + "/invites", headers=auth()).json()["data"]["token"]
    c.post(f"/v1/trip-invites/{invite}/accept", headers=auth("b"))
    bill = {
        "expense_id": str(uuid4()),
        "payer_id": "a",
        "settlement_currency": settlement,
        "items": [
            {
                "item_id": "tea",
                "amount": {"currency": spent, "amount": "100.06"},
                "allocation": {"a": "0.5", "b": "0.5"},
            }
        ],
    }
    if rate:
        bill["reference_rate"] = rate
    saved = c.post(
        base + "/expenses",
        headers={**auth(), "Idempotency-Key": str(uuid4())},
        json={
            "occurred_at": "2026-10-07",
            "payload": {
                "title": "早茶",
                "participants": ["a", "b"],
                "expenses": [bill],
            },
        },
    )
    assert saved.status_code == 201, saved.text

    preview = c.post(
        base + "/payments/preview", headers=auth(), json={"dates": ["2026-10-07"]}
    ).json()["data"]
    [group] = preview["groups"]
    assert (group["currency"], group["amount"]) == (settlement, owed)
    paid = c.post(
        base + "/payments",
        headers=auth(group["to_participant_id"]),
        json={
            "dates": preview["dates"],
            "token": preview["token"],
            "currency": settlement,
        },
    )
    assert paid.status_code in {200, 201}, paid.text
    [payment] = c.get(base + "/ledger", headers=auth()).json()["data"]["payments"]
    assert (payment["currency"], payment["amount"]) == (settlement, owed)


@requires_postgres
def test_payment_table_accepts_the_new_currencies(psql):
    payments = [
        {**TRANSFER, "id": code, "currency": code} for code in ("CNY", "HKD", "MOP")
    ]
    refused = commit(psql, payments, check=False)
    assert "payment_records_currency_check" in refused.stderr

    psql(MIGRATION.read_text("utf-8"))
    commit(psql, payments)
    rows = psql("SELECT currency, amount FROM payment_records ORDER BY id")
    assert rows.stdout.split() == ["CNY|100.00", "HKD|100.00", "MOP|100.00"]

    extra = {**TRANSFER, "id": "x", "currency": "XXX"}
    unknown = commit(psql, [*payments, extra], check=False)
    assert "payment_records_currency_check" in unknown.stderr

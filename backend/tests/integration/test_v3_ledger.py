"""v3 rounding next to expenses saved with earlier versions."""

from uuid import uuid4

from test_ledger import auth, expense, pay, preview
from test_ledger import ledger as ledger  # noqa: PLC0414


def test_capabilities_keep_the_value_released_mini_programs_require(ledger):
    c, _ = ledger
    data = c.get("/v1/capabilities", headers=auth()).json()["data"]
    assert data["calculation_version"] == "v2"
    assert data["supported_calculation_versions"] == ["v2", "v3"]


def yen(c, base, version, day):
    body = {
        "occurred_at": day,
        "payload": {
            "title": "拉面",
            "participants": ["a", "b"],
            "expenses": [
                {
                    "calculation_version": version,
                    "expense_id": str(uuid4()),
                    "payer_id": "a",
                    "settlement_currency": "CNY",
                    "reference_rate": "0.0471",
                    "items": [
                        {
                            "item_id": "i",
                            "amount": {"currency": "JPY", "amount": "1001"},
                            "allocation": {"a": "0.5", "b": "0.5"},
                        }
                    ],
                }
            ],
        },
    }
    r = c.post(
        base + "/expenses",
        headers={**auth(), "Idempotency-Key": str(uuid4())},
        json=body,
    )
    assert r.status_code == 201, r.text
    return r.json()["data"], body


def test_settled_older_expenses_stay_settled_beside_a_v3_expense(ledger):
    c, base = ledger
    expense(c, base, amount="100.01", day="2026-10-07")
    yen(c, base, "v2", "2026-10-07")
    settled = preview(c, base)
    # Legacy gives b 50.01 (rounded half up). v2 rounds 500.5 yen down to 500.
    assert settled["groups"][0]["amount"] == "73.56"
    assert pay(c, base, settled).status_code == 201

    yen(c, base, "v3", "2026-10-08")

    days = c.get(base + "/ledger", headers=auth()).json()["data"]["days"]
    assert {d["date"]: d["status"] for d in days} == {
        "2026-10-07": "settled",
        "2026-10-08": "pending",
    }
    # Only the v3 expense is owed: 47.1471 / 2 = 23.57355 each, 47.15 in total,
    # and a comes first when the dropped fractions are equal.
    assert preview(c, base)["groups"][0]["amount"] == "23.57"


def test_renaming_a_settled_v2_expense_owes_nothing_new(ledger):
    c, base = ledger
    saved, body = yen(c, base, "v2", "2026-10-07")
    assert pay(c, base, preview(c, base)).status_code == 201
    body["payload"]["title"] = "拉面和饺子"
    r = c.patch(
        base + "/expenses/" + saved["id"], headers=auth(), json={**body, "revision": 1}
    )
    assert r.status_code == 200
    days = c.get(base + "/ledger", headers=auth()).json()["data"]["days"]
    assert [d["status"] for d in days] == ["settled"]

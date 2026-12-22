from test_ledger import auth, expense, preview
from test_ledger import ledger as ledger  # noqa: PLC0414


def test_confirm_without_dates_is_rejected_after_preview_with_null_dates(ledger):
    c, base = ledger
    expense(c, base, day="2026-10-07")
    previewed = c.post(
        base + "/payments/preview", headers=auth("b"), json={"dates": None}
    )
    assert previewed.status_code == 200, previewed.text
    proposal = previewed.json()["data"]
    assert proposal["dates"] == ["2026-10-07"]

    expense(c, base, day="2026-10-08")
    refused = c.post(
        base + "/payments",
        headers=auth("a"),
        json={"dates": None, "token": proposal["token"], "currency": "CNY"},
    )
    missing = c.post(
        base + "/payments/mark-paid",
        headers=auth("b"),
        json={"token": proposal["token"], "currency": "CNY"},
    )

    empty = c.post(
        base + "/payments",
        headers=auth("a"),
        json={"dates": [], "token": proposal["token"], "currency": "CNY"},
    )

    assert refused.status_code == 422
    assert missing.status_code == 422
    assert empty.status_code == 422
    assert empty.json()["error"]["message"] == "没有可结清的日期，请刷新后重试"
    ledger_data = c.get(base + "/ledger", headers=auth()).json()["data"]
    assert ledger_data["payments"] == []
    assert {day["date"]: day["status"] for day in ledger_data["days"]} == {
        "2026-10-07": "pending",
        "2026-10-08": "pending",
    }


def test_confirm_keeps_the_previewed_dates_after_another_day_closes(ledger):
    c, base = ledger
    expense(c, base, day="2026-10-07")
    proposal = preview(c, base)
    expense(c, base, day="2026-10-08")
    stale = c.post(
        base + "/payments",
        headers=auth("a"),
        json={
            "dates": proposal["dates"],
            "token": proposal["token"],
            "currency": "CNY",
        },
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "LEDGER_CONFLICT"

from uuid import uuid4

from test_ledger import auth, expense, preview
from test_ledger import ledger as ledger  # noqa: PLC0414


def test_retry_after_lost_payment_response_does_not_create_a_second_record(ledger):
    c, base = ledger
    expense(c, base)
    proposal = preview(c, base)
    headers = {
        **auth("a"),
        "Idempotency-Key": str(uuid4()),
    }
    body = {
        "dates": proposal["dates"],
        "token": proposal["token"],
        "currency": "CNY",
    }

    first = c.post(base + "/payments", headers=headers, json=body)
    second = c.post(base + "/payments", headers=headers, json=body)
    payments = c.get(base + "/ledger", headers=auth()).json()["data"]["payments"]

    assert first.status_code == second.status_code == 201
    assert first.json() == second.json()
    assert len([p for p in payments if not p.get("revoked_at")]) == 1


def test_same_payment_key_with_a_different_body_conflicts(ledger):
    c, base = ledger
    expense(c, base)
    proposal = preview(c, base)
    headers = {
        **auth("a"),
        "Idempotency-Key": str(uuid4()),
    }
    first = c.post(
        base + "/payments",
        headers=headers,
        json={
            "dates": proposal["dates"],
            "token": proposal["token"],
            "currency": "CNY",
        },
    )
    second = c.post(
        base + "/payments",
        headers=headers,
        json={
            "dates": proposal["dates"],
            "token": proposal["token"],
            "currency": "USD",
        },
    )

    assert first.status_code == 201
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "IDEMPOTENCY_KEY_REUSED"


def test_retry_mark_paid_and_revoke_reuse_the_original_result(ledger):
    c, base = ledger
    expense(c, base)
    proposal = preview(c, base)
    paid_headers = {**auth("b"), "Idempotency-Key": str(uuid4())}
    paid_body = {
        "dates": proposal["dates"],
        "token": proposal["token"],
        "currency": "CNY",
    }
    first_mark = c.post(base + "/payments/mark-paid", headers=paid_headers, json=paid_body)
    second_mark = c.post(base + "/payments/mark-paid", headers=paid_headers, json=paid_body)
    marks = c.get(base + "/ledger", headers=auth()).json()["data"]["payer_marks"]

    assert first_mark.status_code == second_mark.status_code == 201
    assert first_mark.json() == second_mark.json()
    assert len([m for m in marks if not m.get("revoked_at")]) == 1

    confirmed = preview(c, base)
    paid = c.post(
        base + "/payments",
        headers=auth("a"),
        json={
            "dates": confirmed["dates"],
            "token": confirmed["token"],
            "currency": "CNY",
            "mark_id": first_mark.json()["data"]["id"],
        },
    )
    assert paid.status_code == 201, paid.text
    payment_id = paid.json()["data"]["id"]
    revoke_headers = {**auth("a"), "Idempotency-Key": str(uuid4())}
    first_revoke = c.post(
        base + "/payments/" + payment_id + "/revoke", headers=revoke_headers
    )
    second_revoke = c.post(
        base + "/payments/" + payment_id + "/revoke", headers=revoke_headers
    )
    assert first_revoke.status_code == second_revoke.status_code == 200
    assert first_revoke.json() == second_revoke.json()

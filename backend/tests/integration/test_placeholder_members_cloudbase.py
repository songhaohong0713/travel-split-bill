"""Placeholder members on the cloud path: what is sent and how answers map."""

from copy import deepcopy

import pytest
from app.api.v1.auth import create_access_token
from app.main import app
from fastapi.testclient import TestClient
from test_ledger_cloudbase import LedgerCloud


class Cloud(LedgerCloud):
    def __init__(self):
        super().__init__()
        self.state["members"] = ["a", "b", "p"]
        self.state["state"] = {"payments": []}
        self.placeholders = [{"user_id": "p", "nickname": "小王"}]
        self.answers = {}
        self.calls = []

    async def request(self, method, path, *, params=None, payload=None):
        self.calls.append((path, params))
        if (
            path == "/trip_members"
            and (params or {}).get("is_placeholder") == "eq.true"
        ):
            return self.placeholders
        if path == "/trip_invites":
            return [{"trip_id": "t", "expires_at": "2099-01-01T00:00:00"}]
        if path == "/trips":
            return [{"id": "t", "name": "京都", "owner_id": "a"}]
        return []

    async def rpc(self, name, payload):
        self.calls.append((name, payload))
        if name in self.answers:
            answer = self.answers[name]
            return answer(payload) if callable(answer) else answer
        return await super().rpc(name, payload)


@pytest.fixture
def cloud(monkeypatch):
    provider = Cloud()
    monkeypatch.setattr(app.state, "cloudbase_pg", provider, raising=False)
    with TestClient(app) as client:
        yield client, provider


def auth(user="a"):
    return {"Authorization": f"Bearer {create_access_token(user)}"}


def sent(provider, name):
    return [payload for called, payload in provider.calls if called == name]


def test_add_sends_a_server_made_id_and_maps_refusals(cloud):
    client, provider = cloud
    provider.answers["tsb_add_placeholder_member"] = {"id": "x", "nickname": "小李"}

    added = client.post(
        "/v1/trips/t/placeholders", headers=auth(), json={"nickname": " 小李 "}
    )

    assert added.status_code == 201
    payload = sent(provider, "tsb_add_placeholder_member")[0]
    assert (payload["p_trip_id"], payload["p_user_id"], payload["p_nickname"]) == (
        "t",
        "a",
        "小李",
    )
    assert added.json()["data"] == {
        "id": payload["p_placeholder_id"],
        "nickname": "小李",
        "is_placeholder": True,
    }
    assert 16 <= len(payload["p_placeholder_id"]) <= 36
    assert payload["p_member_id"] != payload["p_placeholder_id"]
    for answer, status in (({"not_found": True}, 404), ({"full": True}, 409)):
        provider.answers["tsb_add_placeholder_member"] = answer
        refused = client.post(
            "/v1/trips/t/placeholders", headers=auth(), json={"nickname": "小李"}
        )
        assert refused.status_code == status


def test_delete_decides_from_the_snapshot_and_sends_it_back(cloud):
    client, provider = cloud
    provider.state["expenses"][0]["payload"]["participants"] = ["a", "b", "p"]
    provider.answers["tsb_delete_placeholder_member"] = {"ok": True}

    removed = client.delete("/v1/trips/t/placeholders/p", headers=auth())

    assert removed.status_code == 204
    payload = sent(provider, "tsb_delete_placeholder_member")[0]
    assert payload["p_expected"] == provider.state
    assert [e["id"] for e in payload["p_expenses"]] == ["e"]
    assert payload["p_expenses"][0]["payload"]["participants"] == ["a", "b"]
    for answer, status, code in (
        ({"conflict": True}, 409, "TRIP_CHANGED"),
        ({"not_found": True}, 404, "NOT_FOUND"),
    ):
        provider.answers["tsb_delete_placeholder_member"] = answer
        refused = client.delete("/v1/trips/t/placeholders/p", headers=auth())
        assert (refused.status_code, refused.json()["error"]["code"]) == (status, code)
    # In use: refused before anything is sent.
    provider.state["expenses"][0]["payload"]["expenses"][0]["payer_id"] = "p"
    before = len(sent(provider, "tsb_delete_placeholder_member"))
    in_use = client.delete("/v1/trips/t/placeholders/p", headers=auth())
    assert in_use.json()["error"]["code"] == "PLACEHOLDER_IN_USE"
    assert len(sent(provider, "tsb_delete_placeholder_member")) == before


def test_claim_rewrites_the_snapshot_it_was_given_and_maps_every_refusal(cloud):
    client, provider = cloud
    bill = provider.state["expenses"][0]["payload"]["expenses"][0]
    bill["items"][0]["allocation"] = {"a": "0.5", "p": "0.5"}
    old = deepcopy(provider.state)
    provider.answers["tsb_claim_snapshot"] = {"snapshot": old}
    provider.answers["tsb_claim_placeholder_member"] = {
        "id": "t",
        "name": "京都",
        "default_currency": "CNY",
        "member_count": 3,
    }

    claimed = client.post(
        "/v1/trip-invites/token/claim", headers=auth("r"), json={"placeholder_id": "p"}
    )

    assert claimed.status_code == 200, claimed.text
    assert claimed.json()["data"]["member_count"] == 3
    payload = sent(provider, "tsb_claim_placeholder_member")[0]
    assert (payload["p_user_id"], payload["p_placeholder_id"]) == ("r", "p")
    assert payload["p_expected"] == old
    allocation = payload["p_expenses"][0]["payload"]["expenses"][0]["items"][0]
    assert allocation["allocation"] == {"a": "0.5", "r": "0.5"}
    assert payload["p_payments"] == []
    for name in ("tsb_claim_snapshot", "tsb_claim_placeholder_member"):
        for answer, status, code in (
            ({"expired": True}, 410, "INVITE_EXPIRED"),
            ({"already_member": True}, 409, "ALREADY_A_MEMBER"),
            ({"unavailable": True}, 409, "PLACEHOLDER_UNAVAILABLE"),
            ({"conflict": True}, 409, "TRIP_CHANGED"),
        ):
            provider.answers["tsb_claim_snapshot"] = {"snapshot": old}
            provider.answers[name] = answer
            refused = client.post(
                "/v1/trip-invites/token/claim",
                headers=auth("r"),
                json={"placeholder_id": "p"},
            )
            assert (refused.status_code, refused.json()["error"]["code"]) == (
                status,
                code,
            )


def test_invite_preview_lists_placeholders_for_a_newcomer(cloud):
    client, _ = cloud

    preview = client.get("/v1/trip-invites/token", headers=auth("r"))

    assert preview.status_code == 200, preview.text
    assert preview.json()["data"]["placeholders"] == [{"id": "p", "nickname": "小王"}]


def test_payer_marking_payment_to_a_placeholder_commits_a_settlement(cloud):
    client, provider = cloud
    bill = provider.state["expenses"][0]["payload"]["expenses"][0]
    bill["payer_id"] = "p"
    bill["items"][0]["allocation"] = {"p": "0.5", "a": "0.5"}
    preview = client.post(
        "/v1/trips/t/payments/preview", headers=auth(), json={}
    ).json()["data"]

    paid = client.post(
        "/v1/trips/t/payments/mark-paid",
        headers=auth(),
        json={
            "dates": preview["dates"],
            "token": preview["token"],
            "currency": "CNY",
            "from_participant_id": "a",
            "to_participant_id": "p",
        },
    )

    assert paid.status_code == 201, paid.text
    assert paid.json()["data"]["on_behalf"] == {"by": "a", "placeholder": "recipient"}
    committed = sent(provider, "tsb_commit_ledger")[0]["p_state"]
    assert len(committed["payments"]) == 1 and not committed.get("payer_marks")


def test_claim_sends_the_rewritten_state_and_settlements_together(cloud):
    client, provider = cloud
    old = deepcopy(provider.state)
    old["revision"] = 3
    old["state"] = {
        "payments": [
            {
                "id": "paid",
                "format_version": 2,
                "currency": "CNY",
                "amount": "50.00",
                "from_participant_id": "p",
                "to_participant_id": "a",
                "allocations": [{"date": "2026-10-07", "amount": "50.00"}],
                "payer_allocations": [{"date": "2026-10-07", "amount": "-50.00"}],
                "freeze_basis": [],
            }
        ]
    }
    provider.answers["tsb_claim_snapshot"] = {"snapshot": old}
    provider.answers["tsb_claim_placeholder_member"] = {"id": "t", "member_count": 3}

    claimed = client.post(
        "/v1/trip-invites/token/claim", headers=auth("r"), json={"placeholder_id": "p"}
    )

    assert claimed.status_code == 200, claimed.text
    payload = sent(provider, "tsb_claim_placeholder_member")[0]
    assert payload["p_state"] is not None
    assert "p" not in [
        payload["p_state"]["payments"][0]["from_participant_id"],
        payload["p_state"]["payments"][0]["to_participant_id"],
    ]
    assert [(x["id"], x["from_id"], x["to_id"]) for x in payload["p_payments"]] == [
        ("paid", "r", "a")
    ]
    assert payload["p_payments"][0]["payload"] == payload["p_state"]["payments"][0]


def test_member_list_reports_placeholders_and_name_refusal_is_mapped(cloud):
    client, provider = cloud

    async def rows(method, path, *, params=None, payload=None):
        if path == "/trip_members":
            return [
                {"user_id": "a", "nickname": None},
                {"user_id": "p", "nickname": "小王", "is_placeholder": True},
            ]
        return []

    provider.request = rows
    provider.answers["tsb_list_member_trips"] = [{"id": "t", "is_owner": True}]

    listed = client.get("/v1/trips/t/members", headers=auth()).json()["data"]

    assert [(m["id"], m["is_placeholder"]) for m in listed] == [
        ("a", False),
        ("p", True),
    ]
    provider.answers["tsb_add_placeholder_member"] = {"name_taken": True}
    refused = client.post(
        "/v1/trips/t/placeholders", headers=auth(), json={"nickname": "小王"}
    )
    assert refused.json()["error"]["code"] == "MEMBER_NAME_TAKEN"


def test_preview_hides_placeholders_from_members_and_delete_checks_the_flag_first(
    cloud,
):
    client, provider = cloud
    original = provider.request

    async def as_member(method, path, *, params=None, payload=None):
        if path == "/trip_members" and "user_id" in (params or {}):
            provider.calls.append((path, params))
            return [{"user_id": "a"}]
        return await original(method, path, params=params, payload=payload)

    provider.request = as_member

    preview = client.get("/v1/trip-invites/token", headers=auth()).json()["data"]

    assert (preview["already_member"], preview["placeholders"]) == (True, [])
    assert not [
        1
        for path, params in provider.calls
        if path == "/trip_members" and (params or {}).get("is_placeholder")
    ]
    # A real member's id is not a placeholder: 404, and nothing is sent.
    refused = client.delete("/v1/trips/t/placeholders/b", headers=auth())
    assert refused.status_code == 404
    assert sent(provider, "tsb_delete_placeholder_member") == []

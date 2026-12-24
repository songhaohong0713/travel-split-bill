"""An expense dated ahead, such as a ticket booked before the trip, is
converted at the latest rate there is and is not due before its day."""

from datetime import UTC, datetime, timedelta

import httpx
import pytest
from app.api.v1.auth import create_access_token
from test_ledger import auth, expense
from test_ledger import ledger as ledger  # noqa: PLC0414
from test_timezone_defaults import client as client  # noqa: PLC0414

NOW = datetime(2026, 12, 23, 16, 30, tzinfo=UTC)


def quote(client, monkeypatch, trip_offset, requested, phone_offset="0"):
    """Ask for a rate at NOW. Return the response and the day the provider saw."""
    owner = {"Authorization": f"Bearer {create_access_token('owner')}"}
    trip = client.post(
        "/v1/trips",
        headers=owner,
        json={
            "name": "东京",
            "default_currency": "CNY",
            "timezone_offset_minutes": trip_offset,
        },
    ).json()["data"]

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW

    monkeypatch.setattr(
        "app.api.v1.settlements._calendar_today",
        lambda offset: (NOW - timedelta(minutes=int(offset))).date().isoformat(),
    )
    monkeypatch.setattr("app.providers.rates.datetime", Clock)
    asked = []

    def respond(request):
        asked.append(request.url.params["date"])
        return httpx.Response(
            200,
            json={
                "date": request.url.params["date"],
                "base": "JPY",
                "quote": "CNY",
                "rate": "0.0422",
            },
        )

    original = httpx.AsyncClient
    monkeypatch.setattr(
        "app.api.v1.settlements.httpx.AsyncClient",
        lambda **_: original(transport=httpx.MockTransport(respond)),
    )
    response = client.get(
        "/v1/exchange-rates",
        headers={**owner, "X-Client-Timezone-Offset": phone_offset},
        params={
            "date": requested,
            "from_currency": "JPY",
            "to_currency": "CNY",
            "trip_id": trip["id"],
        },
    )
    return response, asked


def test_a_future_day_gets_todays_rate(client, monkeypatch):
    # In the trip's timezone (UTC+8) it is already the 24th.
    response, asked = quote(client, monkeypatch, -480, "2027-01-13")

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["requested_date"] == "2027-01-13"
    assert data["rate_date"] == "2026-12-24"
    assert data["rate"] == "0.0422"
    # The provider publishes by UTC day, where it is still the 23rd.
    assert asked == ["2026-12-23"]
    assert data["effective_date"] == "2026-12-23"


@pytest.mark.parametrize(
    ("trip_offset", "phone_offset", "requested", "rate_date"),
    [
        # Phone already on the 24th, trip (UTC-5) still on the 23rd.
        (300, "-480", "2026-12-24", "2026-12-23"),
        # Trip already on the 24th, phone (UTC-5) still on the 23rd.
        (-480, "300", "2026-12-24", "2026-12-24"),
        (-480, "300", "2026-12-23", "2026-12-23"),
    ],
)
def test_midnight_between_phone_and_trip_is_not_refused(
    client, monkeypatch, trip_offset, phone_offset, requested, rate_date
):
    response, _ = quote(client, monkeypatch, trip_offset, requested, phone_offset)

    assert response.status_code == 200, response.text
    assert response.json()["data"]["requested_date"] == requested
    assert response.json()["data"]["rate_date"] == rate_date


def test_a_past_day_is_quoted_as_before(client, monkeypatch):
    response, asked = quote(client, monkeypatch, -480, "2026-12-01")

    data = response.json()["data"]
    assert (data["requested_date"], data["rate_date"]) == ("2026-12-01", "2026-12-01")
    assert asked == ["2026-12-01"]


def test_an_expense_dated_ahead_is_not_due_before_its_day(ledger):
    c, base = ledger
    ahead = (datetime.now(UTC) + timedelta(days=20)).date().isoformat()
    expense(c, base, day=ahead)

    [day] = c.get(base + "/ledger", headers=auth()).json()["data"]["days"]
    assert (day["date"], day["status"]) == (ahead, "recording")
    for dates in (None, [ahead]):
        refused = c.post(
            base + "/payments/preview", headers=auth("b"), json={"dates": dates}
        )
        assert refused.status_code == 422, refused.text
        assert refused.json()["error"]["code"] == "INVALID_SETTLEMENT_SCOPE"

from datetime import UTC, datetime, timedelta

import httpx
import pytest
from app.api.v1.auth import create_access_token
from app.db.session import configure_database, create_schema, drop_schema
from app.main import app
from fastapi.testclient import TestClient


@pytest.fixture
def client(tmp_path):
    configure_database(f"sqlite+pysqlite:///{tmp_path / 'timezone.db'}")
    create_schema()
    with TestClient(app) as test_client:
        yield test_client
    drop_schema()


def auth():
    return {"Authorization": f"Bearer {create_access_token('owner')}"}


def test_creating_a_trip_without_timezone_is_rejected(client):
    response = client.post(
        "/v1/trips",
        headers=auth(),
        json={"name": "东京", "default_currency": "CNY"},
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "TIMEZONE_REQUIRED"


def test_creating_a_trip_accepts_header_timezone(client):
    response = client.post(
        "/v1/trips",
        headers={**auth(), "X-Client-Timezone-Offset": "-480"},
        json={"name": "东京", "default_currency": "CNY"},
    )
    assert response.status_code == 201
    listed = client.get("/v1/trips", headers=auth()).json()["data"][0]
    assert listed["timezone_offset_minutes"] == -480


def test_rate_future_guard_uses_trip_timezone_not_requester(client, monkeypatch):
    trip = client.post(
        "/v1/trips",
        headers=auth(),
        json={
            "name": "东京",
            "default_currency": "CNY",
            "timezone_offset_minutes": -480,
        },
    ).json()["data"]

    frozen = datetime(2026, 12, 21, 16, 0, tzinfo=UTC)

    def trip_today(offset):
        minutes = -480 if offset is None else int(offset)
        return (frozen - timedelta(minutes=minutes)).date().isoformat()

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return frozen

    monkeypatch.setattr("app.api.v1.settlements._calendar_today", trip_today)
    monkeypatch.setattr("app.providers.rates.datetime", Clock)

    def respond(request):
        assert request.url.params["date"] == "2026-12-21"
        return httpx.Response(
            200,
            json={
                "date": "2026-12-21",
                "base": "JPY",
                "quote": "CNY",
                "rate": "0.05",
            },
        )

    original_client = httpx.AsyncClient
    monkeypatch.setattr(
        "app.api.v1.settlements.httpx.AsyncClient",
        lambda **_: original_client(transport=httpx.MockTransport(respond)),
    )
    response = client.get(
        "/v1/exchange-rates",
        headers={**auth(), "X-Client-Timezone-Offset": "300"},
        params={
            "date": "2026-12-22",
            "from_currency": "JPY",
            "to_currency": "CNY",
            "trip_id": trip["id"],
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["data"]["requested_date"] == "2026-12-22"

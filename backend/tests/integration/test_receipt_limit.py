"""One account can upload a bounded number of receipts in 24 hours."""

from datetime import UTC, datetime, timedelta

import pytest
from app.api.v1.auth import create_access_token
from app.db.models import ReceiptImage
from app.db.session import SessionLocal
from fastapi.testclient import TestClient
from test_uploads import client, jpeg  # noqa: F401
from test_uploads_cloudbase import FakeCloudBasePg
from test_uploads_cloudbase import client as cloud_client  # noqa: F401


def test_receipt_limit_counts_one_day_for_each_user(
    client: TestClient,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.core.receipt_files.RECEIPTS_PER_DAY", 2)

    def upload(user: str) -> int:
        headers = {"Authorization": f"Bearer {create_access_token(user)}"}
        trip = client.post('/v1/trips', headers=headers, json={'name': '东京', 'default_currency': 'JPY', 'timezone_offset_minutes': 0}).json()['data']
        return client.post(
            '/v1/receipt-jobs',
            headers=headers,
            data={'trip_id': trip['id']},
            files={'file': ('receipt.jpg', jpeg(), 'image/jpeg')},
        ).status_code

    assert [upload('a'), upload('a'), upload('a')] == [202, 202, 429]
    assert upload('b') == 202
    with SessionLocal() as session:
        for image in session.query(ReceiptImage).filter_by(owner_id='a'):
            image.created_at = datetime.now(UTC) - timedelta(hours=25)
        session.commit()
    assert upload('a') == 202


def test_cloudbase_receipt_limit_stops_before_anything_is_stored(
    cloud_client: tuple[TestClient, FakeCloudBasePg],  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_client, provider = cloud_client
    monkeypatch.setattr("app.core.receipt_files.RECEIPTS_PER_DAY", 2)
    queries = []

    async def request(method: str, path: str, **kwargs: object) -> list[object]:
        queries.append((method, path, kwargs["params"]))
        return [{"id": "one"}, {"id": "two"}]

    monkeypatch.setattr(provider, "request", request)
    response = test_client.post(
        "/v1/receipt-jobs",
        headers={"Authorization": f"Bearer {create_access_token('owner-1')}"},
        data={"trip_id": "trip-1"},
        files={"file": ("receipt.jpg", jpeg(), "image/jpeg")},
    )

    assert response.status_code == 429
    assert response.json()["error"]["code"] == "RECEIPT_LIMIT_REACHED"
    assert provider.calls == []
    [(method, path, params)] = queries
    assert (method, path) == ("GET", "/receipt_images")
    assert params["owner_id"] == "eq.owner-1"
    assert params["created_at"].startswith("gte.")

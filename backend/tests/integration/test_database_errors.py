"""A rejected or failed CloudBase request is a 503 on every endpoint."""

import pytest
from app.api.v1.auth import create_access_token
from app.main import app
from app.providers.cloudbase_pg import (
    CloudBasePgConfigurationError,
    CloudBasePgRequestError,
    CloudBasePgUnavailable,
)
from fastapi.testclient import TestClient

ERRORS = [
    CloudBasePgRequestError(400, "private database detail"),
    CloudBasePgUnavailable("private database detail"),
    CloudBasePgConfigurationError("private database detail"),
]


class FailingPg:
    def __init__(self, error):
        self.error = error

    async def request(self, *_args, **_kwargs):
        raise self.error

    async def rpc(self, *_args, **_kwargs):
        raise self.error


@pytest.mark.parametrize("error", ERRORS, ids=lambda e: type(e).__name__)
@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("GET", "/public/share/token", None),
        ("POST", "/v1/trips/t/share-links", {"expires_in_days": 7}),
        ("GET", "/v1/receipt-jobs/job", None),
        ("POST", "/v1/auth/refresh", {"refresh_token": "r" * 40}),
        ("GET", "/v1/trips", None),
        ("GET", "/v1/trips/t/ledger", None),
    ],
)
def test_database_failure_is_service_unavailable(error, method, path, body):
    app.state.cloudbase_pg = FailingPg(error)
    try:
        with TestClient(app) as client:
            response = client.request(
                method,
                path,
                json=body,
                headers={"Authorization": f"Bearer {create_access_token('a')}"},
            )
    finally:
        delattr(app.state, "cloudbase_pg")
    assert response.status_code == 503, response.text
    assert response.json()["error"]["code"] == "DATABASE_UNAVAILABLE"
    assert "private database detail" not in response.text

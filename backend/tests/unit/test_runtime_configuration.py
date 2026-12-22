import pytest
from app.api.v1.auth import validate_auth_configuration
from app.main import app, configure_cloudbase_pg, validate_cloudbase_configuration
from fastapi.testclient import TestClient


def test_production_cannot_use_public_development_signing_key():
    with pytest.raises(RuntimeError):
        validate_auth_configuration({"APP_ENV": "production"})
    with pytest.raises(RuntimeError):
        validate_auth_configuration({"APP_ENV": "production", "JWT_SECRET": "short"})
    validate_auth_configuration(
        {
            "APP_ENV": "production",
            "JWT_SECRET": "private-test-key-that-is-long-enough-123",
        }
    )
    validate_auth_configuration({})


def test_production_cannot_start_without_cloudbase_configuration():
    with pytest.raises(RuntimeError, match="CLOUDBASE_ENV_ID"):
        validate_cloudbase_configuration({"APP_ENV": "production"})
    with pytest.raises(RuntimeError, match="CLOUDBASE_ENV_ID"):
        validate_cloudbase_configuration(
            {"APP_ENV": "production", "CLOUDBASE_ENV_ID": "travel-split-bill"}
        )
    with pytest.raises(RuntimeError, match="CLOUDBASE_ENV_ID"):
        validate_cloudbase_configuration(
            {"APP_ENV": "prod", "CLOUDBASE_API_KEY": "server-key"}
        )
    validate_cloudbase_configuration(
        {
            "APP_ENV": "production",
            "CLOUDBASE_ENV_ID": "travel-split-bill",
            "CLOUDBASE_API_KEY": "server-key",
        }
    )


def test_development_starts_without_cloudbase_configuration(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.delenv("APP_ENV", raising=False)
    monkeypatch.delenv("CLOUDBASE_ENV_ID", raising=False)
    monkeypatch.delenv("CLOUDBASE_API_KEY", raising=False)
    monkeypatch.delenv("CLOUDBASE_APIKEY", raising=False)
    if hasattr(app.state, "cloudbase_pg"):
        delattr(app.state, "cloudbase_pg")

    validate_cloudbase_configuration({})
    configure_cloudbase_pg()

    assert app.state.cloudbase_pg is None


def test_production_lifespan_refuses_missing_cloudbase_configuration(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("JWT_SECRET", "private-test-key-that-is-long-enough-123")
    monkeypatch.delenv("CLOUDBASE_ENV_ID", raising=False)
    monkeypatch.delenv("CLOUDBASE_API_KEY", raising=False)
    monkeypatch.delenv("CLOUDBASE_APIKEY", raising=False)

    with pytest.raises(RuntimeError, match="CLOUDBASE_ENV_ID"), TestClient(app):
        pass

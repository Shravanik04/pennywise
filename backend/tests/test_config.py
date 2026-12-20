import pytest
from pydantic import ValidationError

from app.config import Settings


def test_default_cors_origins_allow_both_localhost_addresses():
    settings = Settings(_env_file=None)

    assert "http://localhost:5173" in settings.cors_origin_list
    assert "http://127.0.0.1:5173" in settings.cors_origin_list
    assert "http://localhost:5174" in settings.cors_origin_list
    assert "http://127.0.0.1:5174" in settings.cors_origin_list


def test_production_rejects_sqlite_and_placeholder_secrets():
    with pytest.raises(ValidationError, match="Production requires a PostgreSQL"):
        Settings(environment="production", database_url="sqlite:///./pennywise.db")


def test_production_requires_unique_secrets_and_exact_origins():
    with pytest.raises(ValidationError, match="JWT_SECRET"):
        Settings(
            environment="production",
            database_url="postgresql+psycopg://user:pass@localhost/pennywise",
            cors_origins="https://pennywise.example",
            jwt_secret="local-development-secret-change-before-deploying",
            otp_hash_secret="a-different-long-enough-secret-value-123456",
        )
    with pytest.raises(ValidationError, match="exact frontend origins"):
        Settings(
            environment="production",
            database_url="postgresql+psycopg://user:pass@localhost/pennywise",
            jwt_secret="a-unique-jwt-secret-value-that-is-long-enough-123",
            otp_hash_secret="a-different-long-enough-secret-value-123456",
            cors_origins="*",
        )


def test_postgresql_urls_use_the_installed_psycopg_driver():
    settings = Settings(
        database_url="postgresql://user:pass@localhost/pennywise",
    )

    assert settings.sqlalchemy_database_url == "postgresql+psycopg://user:pass@localhost/pennywise"

    alias_settings = Settings(database_url="postgres://user:pass@localhost/pennywise")
    assert alias_settings.sqlalchemy_database_url == "postgresql+psycopg://user:pass@localhost/pennywise"

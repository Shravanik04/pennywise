from functools import lru_cache

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    environment: str = "development"
    database_url: str = "sqlite:///./pennywise.db"
    jwt_secret: str = "local-development-secret-change-before-deploying"
    otp_hash_secret: str = "local-development-otp-secret-change-before-deploying"
    jwt_expire_minutes: int = 30
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174"
    frontend_origin: str = "http://localhost:5173"
    private_storage_dir: str = "./private-uploads"
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_from: str = ""
    smtp_use_tls: bool = True
    otp_expire_minutes: int = 10
    qr_expire_minutes: int = 5

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    @model_validator(mode="after")
    def require_production_secrets(self):
        if self.environment.lower() in {"prod", "production"}:
            if not self.database_url.startswith(("postgres://", "postgresql://", "postgresql+psycopg://")):
                raise ValueError("Production requires a PostgreSQL DATABASE_URL.")
            if len(self.jwt_secret) < 32 or self.jwt_secret.startswith("local-development-"):
                raise ValueError("Production requires a unique JWT_SECRET of at least 32 characters.")
            if len(self.otp_hash_secret) < 32 or self.otp_hash_secret.startswith("local-development-"):
                raise ValueError("Production requires a unique OTP_HASH_SECRET of at least 32 characters.")
            if not self.cors_origin_list or "*" in self.cors_origin_list:
                raise ValueError("Production CORS_ORIGINS must list exact frontend origins.")
        return self

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip().rstrip("/") for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def sqlalchemy_database_url(self) -> str:
        if self.database_url.startswith("postgres://"):
            return self.database_url.replace("postgres://", "postgresql+psycopg://", 1)
        if self.database_url.startswith("postgresql://"):
            return self.database_url.replace("postgresql://", "postgresql+psycopg://", 1)
        return self.database_url

    @property
    def email_configured(self) -> bool:
        return all((self.smtp_host, self.smtp_from))


@lru_cache
def get_settings() -> Settings:
    return Settings()

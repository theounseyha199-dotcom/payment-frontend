"""Application configuration powered by pydantic-settings."""

from functools import lru_cache
from typing import List, Optional

from pydantic import Field, computed_field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed environment settings loaded from .env and process environment."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # Application
    app_name: str = "Payment Service"
    app_env: str = "development"
    debug: bool = False
    cors_origins: List[str] = Field(default_factory=lambda: ["*"])

    # Database
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/payment_service"
    sync_database_url: Optional[str] = None
    db_echo: bool = False
    db_pool_size: int = 10
    db_max_overflow: int = 20

    # Bakong Open API
    bakong_base_url: str = "https://api-bakong.nbc.gov.kh"
    bakong_token: str = ""
    bakong_email: str = ""
    bakong_timeout_seconds: float = 30.0
    bakong_daily_request_limit: int = 100
    bakong_min_check_interval_seconds: int = 10

    # Default KHQR Receiver Settings
    bakong_default_account_id: str = ""
    bakong_default_merchant_name: str = "Merchant"
    bakong_default_merchant_city: str = "Phnom Penh"
    bakong_default_acquiring_bank: str = ""
    bakong_app_icon_url: Optional[str] = None
    bakong_app_name: Optional[str] = None
    bakong_app_deeplink_callback: Optional[str] = None

    # Stripe (Part 2 - never expose stripe_secret_key or stripe_webhook_secret to clients)
    stripe_secret_key: str = ""
    stripe_publishable_key: str = ""
    stripe_webhook_secret: str = ""
    stripe_default_currency: str = "usd"
    stripe_return_url: str = "http://localhost:3000/payment/return?session_id={CHECKOUT_SESSION_ID}"
    stripe_success_url: str = "http://localhost:3000/payment/return?session_id={CHECKOUT_SESSION_ID}"
    stripe_cancel_url: str = "http://localhost:3000/checkout?cancelled=true"

    # Part 3: IAM JWT Verification & Spring Boot Microservices Integration
    iam_issuer: str = "http://localhost:9000"
    iam_jwks_url: str = "http://localhost:9000/oauth2/jwks"
    iam_token_url: str = "http://localhost:9000/oauth2/token"
    iam_required_audience: Optional[str] = "payment-service"
    iam_jwks_cache_seconds: int = 300
    iam_service_client_id: str = "postman-client"
    iam_service_client_secret: str = "dev-secret-change-me"
    iam_service_scope: str = "api.read api.write"
    order_service_base_url: str = "http://localhost:9292"
    order_service_timeout_seconds: float = 10.0
    usd_to_khr_rate: int = 4050

    @computed_field  # type: ignore[prop-decorator]
    @property
    def resolved_sync_database_url(self) -> str:
        """Return explicit sync DB URL or derive one from DATABASE_URL."""
        if self.sync_database_url:
            return self.sync_database_url
        if "+asyncpg" in self.database_url:
            return self.database_url.replace("+asyncpg", "+psycopg2", 1)
        if "+aiosqlite" in self.database_url:
            return self.database_url.replace("+aiosqlite", "", 1)
        return self.database_url


@lru_cache
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()


settings = get_settings()

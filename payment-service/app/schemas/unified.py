"""Pydantic v2 schemas for Section C unified Payment Service API (/api/payments/*)."""

import enum
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Optional

from pydantic import BaseModel, Field, field_validator

from app.schemas.bakong import BakongCurrency, PaymentVerificationResult
from app.schemas.stripe import StripeUIMode


class UnifiedPaymentMethod(str, enum.Enum):
    BAKONG = "BAKONG"
    STRIPE = "STRIPE"


class UnifiedPaymentStatus(str, enum.Enum):
    PENDING = "PENDING"
    PAID = "PAID"
    FAILED = "FAILED"
    EXPIRED = "EXPIRED"
    CANCELLED = "CANCELLED"


class UnifiedPaymentCreateRequest(BaseModel):
    """
    Create a payment for an existing Order Service order.

    IMPORTANT: No amount is accepted from the website — the Payment Service always
    reads the authoritative order total directly from the Spring Boot Order Service.
    """

    order_id: str = Field(..., min_length=1, max_length=128)
    method: UnifiedPaymentMethod
    ui_mode: StripeUIMode = Field(
        default=StripeUIMode.ELEMENTS,
        description="Stripe Checkout UI mode (elements, form, embedded_page, or hosted_page).",
    )
    currency: BakongCurrency = Field(
        default=BakongCurrency.USD,
        description="Display/settlement currency for Bakong KHQR (USD or KHR; converted from Order USD total).",
    )
    customer_email: Optional[str] = Field(default=None, max_length=128)
    description: Optional[str] = Field(default=None, max_length=255)
    expires_in_minutes: int = Field(default=5, ge=1, le=1440)
    include_qr_image: bool = Field(default=True)
    return_url: Optional[str] = None
    success_url: Optional[str] = None
    cancel_url: Optional[str] = None

    @field_validator("method", mode="before")
    @classmethod
    def normalize_method(cls, value: str) -> str:
        if isinstance(value, str):
            upper = value.strip().upper()
            if upper in ("BAKONG_KHQR", "KHQR"):
                return "BAKONG"
            return upper
        return value


class UnifiedPaymentResponse(BaseModel):
    """Unified Section C payment response returned by POST /api/payments and GET /api/payments/{id}."""

    id: uuid.UUID
    order_id: str
    method: UnifiedPaymentMethod
    status: UnifiedPaymentStatus
    amount: Decimal
    currency: str
    order_total_usd: Optional[Decimal] = None
    transaction_ref: Optional[str] = None
    order_synced: bool = False

    # Bakong KHQR fields
    receiver_account: Optional[str] = None
    bill_number: Optional[str] = None
    khqr_string: Optional[str] = None
    khqr_md5: Optional[str] = None
    qr_url: Optional[str] = None
    qr_image_base64: Optional[str] = None
    recommended_poll_interval_seconds: Optional[int] = None
    verification: Optional[PaymentVerificationResult] = None
    cached: Optional[bool] = None
    daily_requests_used: Optional[int] = None
    daily_request_limit: Optional[int] = None

    # Stripe fields
    ui_mode: Optional[str] = None
    session_id: Optional[str] = None
    client_secret: Optional[str] = None
    checkout_url: Optional[str] = None
    publishable_key: Optional[str] = None
    webhook_confirmed: bool = False
    stripe_session_status: Optional[str] = None
    stripe_payment_status: Optional[str] = None

    expires_at: Optional[datetime] = None
    paid_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime

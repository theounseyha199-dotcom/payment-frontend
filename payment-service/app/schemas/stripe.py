"""Pydantic v2 request and response schemas for Stripe Checkout UI modes & webhooks."""

import enum
from decimal import Decimal
from typing import Any, Optional

from pydantic import BaseModel, Field, field_validator

from app.schemas.payment import PaymentResponse


class StripeUIMode(str, enum.Enum):
    """Stripe Checkout Session UI modes (hosted_page + the 3 embedded/custom modes)."""

    HOSTED_PAGE = "hosted_page"
    EMBEDDED_PAGE = "embedded_page"
    FORM = "form"
    ELEMENTS = "elements"


class StripeLineItemInput(BaseModel):
    """Individual item in a Stripe Checkout order."""

    name: str = Field(..., min_length=1, max_length=120)
    unit_amount: Decimal = Field(..., gt=Decimal("0"), description="Unit price in major currency units (e.g. 12.50 USD).")
    quantity: int = Field(default=1, ge=1, le=999)
    description: Optional[str] = Field(default=None, max_length=255)
    image_url: Optional[str] = Field(default=None, max_length=500)


class StripeCheckoutSessionCreateRequest(BaseModel):
    """Create a Stripe Checkout Session for embedded_page, form, elements, or hosted_page mode."""

    order_id: str = Field(..., min_length=1, max_length=128)
    ui_mode: StripeUIMode = Field(
        default=StripeUIMode.ELEMENTS,
        description="Stripe Checkout UI mode: elements, form, embedded_page, or hosted_page.",
    )
    amount: Optional[Decimal] = Field(
        default=None,
        gt=Decimal("0"),
        description="Total amount in major currency units when line_items is omitted.",
    )
    currency: str = Field(default="USD", min_length=3, max_length=3)
    line_items: Optional[list[StripeLineItemInput]] = Field(default=None, min_length=1)
    customer_email: Optional[str] = Field(default=None, max_length=128)
    description: Optional[str] = Field(default=None, max_length=255)
    return_url: Optional[str] = Field(
        default=None,
        description="Return URL containing {CHECKOUT_SESSION_ID} for embedded_page, form, and elements modes.",
    )
    success_url: Optional[str] = Field(
        default=None,
        description="Success redirect URL for hosted_page mode.",
    )
    cancel_url: Optional[str] = Field(
        default=None,
        description="Cancel redirect URL for hosted_page mode.",
    )
    metadata: Optional[dict[str, str]] = None

    @field_validator("currency")
    @classmethod
    def normalize_currency(cls, value: str) -> str:
        return value.strip().upper()


class StripeCheckoutSessionCreateResponse(BaseModel):
    """Response returned to the frontend when starting a Stripe Checkout Session."""

    payment: PaymentResponse
    session_id: str
    ui_mode: StripeUIMode
    client_secret: Optional[str] = Field(
        default=None,
        description="Checkout Session client_secret for embedded_page, form, and elements modes.",
    )
    checkout_url: Optional[str] = Field(
        default=None,
        description="Hosted Stripe Checkout URL (hosted_page mode only).",
    )
    publishable_key: str


class StripeConfigPublicResponse(BaseModel):
    """Public Stripe configuration only (never exposes STRIPE_SECRET_KEY or STRIPE_WEBHOOK_SECRET)."""

    configured: bool
    publishable_key: str
    default_currency: str
    supported_ui_modes: list[str]


class StripeSessionStatusResponse(BaseModel):
    """
    Payment verification status read strictly from PostgreSQL (updated by verified Stripe webhooks).

    NOTE: Returning to the return_url/success_url never marks a payment as paid;
    only a verified Stripe webhook transitions payment.status to PAID.
    """

    session_id: str
    payment: PaymentResponse
    webhook_confirmed: bool
    stripe_session_status: Optional[str] = None
    stripe_payment_status: Optional[str] = None


class StripeWebhookAckResponse(BaseModel):
    """Acknowledgement returned to Stripe after verifying webhook signature and processing the event."""

    received: bool
    event_id: str
    event_type: str
    payment_id: Optional[str] = None
    payment_status: Optional[str] = None
    detail: Optional[str] = None
    extra: Optional[dict[str, Any]] = None

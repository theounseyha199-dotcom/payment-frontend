"""Shared Payment Pydantic schemas."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any, Optional

from pydantic import BaseModel, ConfigDict

from app.models.payment import PaymentMethod, PaymentStatus


class PaymentResponse(BaseModel):
    """Serialized PostgreSQL Payment record."""

    id: uuid.UUID
    order_id: str
    amount: Decimal
    currency: str
    method: PaymentMethod
    status: PaymentStatus
    transaction_ref: Optional[str] = None
    description: Optional[str] = None

    # Bakong KHQR fields
    receiver_account: Optional[str] = None
    bill_number: Optional[str] = None
    khqr_string: Optional[str] = None
    khqr_md5: Optional[str] = None
    bakong_hash: Optional[str] = None
    bakong_short_hash: Optional[str] = None
    bakong_from_account: Optional[str] = None
    bakong_to_account: Optional[str] = None
    bakong_instruction_ref: Optional[str] = None
    bakong_external_ref: Optional[str] = None
    deeplink: Optional[str] = None
    last_checked_at: Optional[datetime] = None

    # Stripe fields
    stripe_payment_intent_id: Optional[str] = None
    stripe_checkout_session_id: Optional[str] = None

    metadata_json: Optional[dict[str, Any]] = None
    expires_at: Optional[datetime] = None
    paid_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class PaymentListResponse(BaseModel):
    total: int
    items: list[PaymentResponse]


class ErrorResponse(BaseModel):
    detail: str
    error_code: Optional[str] = None
    provider_payload: Optional[Any] = None

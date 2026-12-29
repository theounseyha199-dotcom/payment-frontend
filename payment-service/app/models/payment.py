"""PostgreSQL Payment ORM model storing order, amount, currency, method, status, and transaction reference."""

import enum
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any, Optional

from sqlalchemy import DateTime, Enum, Index, JSON, Numeric, String, Text, Uuid, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base

JSONType = JSON().with_variant(JSONB(), "postgresql")


class PaymentMethod(str, enum.Enum):
    BAKONG_KHQR = "bakong_khqr"
    STRIPE = "stripe"


class PaymentStatus(str, enum.Enum):
    PENDING = "pending"
    PROCESSING = "processing"
    PAID = "paid"
    FAILED = "failed"
    EXPIRED = "expired"
    REFUNDED = "refunded"
    CANCELLED = "cancelled"


class Payment(Base):
    """Unified payment ledger for Bakong KHQR and Stripe transactions."""

    __tablename__ = "payments"
    __table_args__ = (
        Index("ix_payments_method_status", "method", "status"),
        Index("ix_payments_order_method", "order_id", "method"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    order_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    currency: Mapped[str] = mapped_column(String(10), nullable=False)
    method: Mapped[PaymentMethod] = mapped_column(
        Enum(PaymentMethod, name="payment_method", native_enum=False),
        index=True,
        nullable=False,
    )
    status: Mapped[PaymentStatus] = mapped_column(
        Enum(PaymentStatus, name="payment_status", native_enum=False),
        default=PaymentStatus.PENDING,
        index=True,
        nullable=False,
    )
    transaction_ref: Mapped[Optional[str]] = mapped_column(
        String(128),
        index=True,
        nullable=True,
        comment="Provider transaction reference (e.g. Bakong hash or Stripe PaymentIntent ID)",
    )
    description: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)

    # Bakong KHQR fields
    receiver_account: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    bill_number: Mapped[Optional[str]] = mapped_column(String(64), index=True, nullable=True)
    khqr_string: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    khqr_md5: Mapped[Optional[str]] = mapped_column(
        String(32),
        unique=True,
        index=True,
        nullable=True,
    )
    bakong_hash: Mapped[Optional[str]] = mapped_column(String(128), index=True, nullable=True)
    bakong_short_hash: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    bakong_from_account: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    bakong_to_account: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    bakong_instruction_ref: Mapped[Optional[str]] = mapped_column(
        String(128),
        index=True,
        nullable=True,
    )
    bakong_external_ref: Mapped[Optional[str]] = mapped_column(
        String(128),
        index=True,
        nullable=True,
    )
    deeplink: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    last_checked_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    # Stripe fields (ready for Part 2)
    stripe_payment_intent_id: Mapped[Optional[str]] = mapped_column(
        String(128),
        unique=True,
        index=True,
        nullable=True,
    )
    stripe_checkout_session_id: Mapped[Optional[str]] = mapped_column(
        String(128),
        unique=True,
        index=True,
        nullable=True,
    )

    # Audit & provider payload
    metadata_json: Mapped[Optional[dict[str, Any]]] = mapped_column(
        "metadata",
        JSONType,
        nullable=True,
    )
    raw_response: Mapped[Optional[dict[str, Any]]] = mapped_column(
        JSONType,
        nullable=True,
    )
    expires_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    paid_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    def __repr__(self) -> str:
        return (
            f"<Payment id={self.id} order_id={self.order_id} method={self.method.value} "
            f"status={self.status.value} amount={self.amount} {self.currency}>"
        )

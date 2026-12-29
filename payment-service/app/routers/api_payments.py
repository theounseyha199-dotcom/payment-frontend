"""Checkout Payment API (/api/payments/*) with IAM JWT verification & Order Service integration."""

import uuid
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import AuthenticatedUser, require_jwt
from app.clients.order_client import order_client
from app.config import settings
from app.database import get_db
from app.models.payment import Payment, PaymentMethod, PaymentStatus
from app.schemas.bakong import BakongCurrency, BakongPaymentCreateRequest
from app.schemas.stripe import (
    StripeCheckoutSessionCreateRequest,
    StripeLineItemInput,
    StripeWebhookAckResponse,
)
from app.schemas.unified import (
    UnifiedPaymentCreateRequest,
    UnifiedPaymentMethod,
    UnifiedPaymentResponse,
    UnifiedPaymentStatus,
)
from app.services.khqr_builder import generate_qr_image_bytes
from app.services.payment_service import payment_service
from app.services.stripe_service import stripe_payment_service

router = APIRouter(prefix="/api/payments")


def _ensure_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _to_unified_method(method: PaymentMethod) -> UnifiedPaymentMethod:
    return (
        UnifiedPaymentMethod.BAKONG
        if method == PaymentMethod.BAKONG_KHQR
        else UnifiedPaymentMethod.STRIPE
    )


def _to_unified_status(payment_status: PaymentStatus) -> UnifiedPaymentStatus:
    mapping = {
        PaymentStatus.PENDING: UnifiedPaymentStatus.PENDING,
        PaymentStatus.PROCESSING: UnifiedPaymentStatus.PENDING,
        PaymentStatus.PAID: UnifiedPaymentStatus.PAID,
        PaymentStatus.FAILED: UnifiedPaymentStatus.FAILED,
        PaymentStatus.EXPIRED: UnifiedPaymentStatus.EXPIRED,
        PaymentStatus.CANCELLED: UnifiedPaymentStatus.CANCELLED,
        PaymentStatus.REFUNDED: UnifiedPaymentStatus.CANCELLED,
    }
    return mapping.get(payment_status, UnifiedPaymentStatus.PENDING)


def _build_unified_response(
    payment: Payment,
    *,
    qr_image_base64: Optional[str] = None,
    client_secret: Optional[str] = None,
    checkout_url: Optional[str] = None,
    publishable_key: Optional[str] = None,
    verification=None,
    cached: Optional[bool] = None,
    daily_requests_used: Optional[int] = None,
    daily_request_limit: Optional[int] = None,
    stripe_session_status: Optional[str] = None,
    stripe_payment_status: Optional[str] = None,
) -> UnifiedPaymentResponse:
    meta = payment.metadata_json or {}
    is_bakong = payment.method == PaymentMethod.BAKONG_KHQR
    order_total_raw = meta.get("order_total_usd")
    order_total_usd = Decimal(str(order_total_raw)) if order_total_raw is not None else None

    return UnifiedPaymentResponse(
        id=payment.id,
        order_id=payment.order_id,
        method=_to_unified_method(payment.method),
        status=_to_unified_status(payment.status),
        amount=payment.amount,
        currency=payment.currency,
        order_total_usd=order_total_usd,
        transaction_ref=payment.transaction_ref,
        order_synced=bool(meta.get("order_synced")),
        receiver_account=payment.receiver_account,
        bill_number=payment.bill_number,
        khqr_string=payment.khqr_string,
        khqr_md5=payment.khqr_md5,
        qr_url=f"/api/payments/{payment.id}/qr" if is_bakong else None,
        qr_image_base64=qr_image_base64,
        recommended_poll_interval_seconds=(
            settings.bakong_min_check_interval_seconds if is_bakong else None
        ),
        verification=verification,
        cached=cached,
        daily_requests_used=daily_requests_used,
        daily_request_limit=daily_request_limit,
        ui_mode=meta.get("ui_mode"),
        session_id=payment.stripe_checkout_session_id,
        client_secret=client_secret,
        checkout_url=checkout_url,
        publishable_key=publishable_key,
        webhook_confirmed=(payment.method == PaymentMethod.STRIPE and payment.status == PaymentStatus.PAID),
        stripe_session_status=stripe_session_status,
        stripe_payment_status=stripe_payment_status,
        expires_at=payment.expires_at,
        paid_at=payment.paid_at,
        created_at=payment.created_at,
        updated_at=payment.updated_at,
    )


async def _find_paid_payment_for_order(db: AsyncSession, order_id: str) -> Optional[Payment]:
    stmt = (
        select(Payment)
        .where(
            Payment.order_id == order_id,
            Payment.status == PaymentStatus.PAID,
        )
        .limit(1)
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def _expire_stale_pending_payments(db: AsyncSession, order_id: str) -> None:
    now = datetime.now(timezone.utc)
    stmt = select(Payment).where(
        Payment.order_id == order_id,
        Payment.status == PaymentStatus.PENDING,
    )
    rows = list((await db.execute(stmt)).scalars().all())
    changed = False
    for row in rows:
        exp = _ensure_utc(row.expires_at)
        if exp is not None and now > exp:
            row.status = PaymentStatus.EXPIRED
            changed = True
    if changed:
        await db.commit()


# ==============================================================================
# Section C: 1. POST /api/payments
# ==============================================================================


@router.post(
    "",
    response_model=UnifiedPaymentResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["Checkout Payments"],
    summary="Start a payment (Bakong KHQR or Stripe)",
)
async def create_unified_payment(
    payload: UnifiedPaymentCreateRequest,
    user: AuthenticatedUser = Depends(require_jwt),
    db: AsyncSession = Depends(get_db),
) -> UnifiedPaymentResponse:
    """
    1. Verifies the IAM Bearer JWT.
    2. Reads the authoritative order total and status from Spring Boot Order Service (never from the website).
    3. Blocks duplicate payments if the order is already PAID (409 Conflict).
    4. Creates either a Bakong Dynamic KHQR or a Stripe Checkout Session and saves it in PostgreSQL.
    """
    # Step 1: Read authoritative order from Spring Boot Order Service
    order = await order_client.get_order(payload.order_id, user.token)

    # Step 2: Double-payment protection (check Order Service AND PostgreSQL)
    if order.status == "PAID":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Order '{order.order_id}' is already PAID and cannot be paid again.",
        )
    if order.status in ("CANCELLED", "CANCELLING"):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Order '{order.order_id}' is {order.status} and cannot be paid.",
        )

    existing_paid = await _find_paid_payment_for_order(db, order.order_id)
    if existing_paid is not None:
        # Ensure Order Service is synced as PAID too
        await order_client.mark_order_paid(
            order.order_id,
            payment_id=str(existing_paid.id),
            transaction_ref=existing_paid.transaction_ref or str(existing_paid.id),
            bearer_token=user.token,
        )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Order '{order.order_id}' has already been paid (payment {existing_paid.id}).",
        )

    await _expire_stale_pending_payments(db, order.order_id)

    order_total_usd = order.total.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if order_total_usd <= Decimal("0.00"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Order total from Order Service must be greater than 0.",
        )

    # Step 3A: BAKONG KHQR
    if payload.method == UnifiedPaymentMethod.BAKONG:
        if payload.currency == BakongCurrency.KHR:
            khr_amount = max(
                Decimal("100"),
                (order_total_usd * Decimal(settings.usd_to_khr_rate)).quantize(
                    Decimal("1"), rounding=ROUND_HALF_UP
                ),
            )
            payable_amount = khr_amount
        else:
            payable_amount = order_total_usd

        try:
            created = await payment_service.create_bakong_payment(
                db,
                BakongPaymentCreateRequest(
                    order_id=order.order_id,
                    amount=payable_amount,
                    currency=payload.currency,
                    bill_number=order.order_id.replace("-", "")[:25],
                    expires_in_minutes=payload.expires_in_minutes,
                    include_qr_image=payload.include_qr_image,
                    description=payload.description or f"Order {order.order_id}",
                    metadata={
                        "order_total_usd": str(order_total_usd),
                        "customer_id": order.customer_id,
                        "user_sub": user.subject,
                        "order_synced": False,
                    },
                ),
            )
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

        payment_row = await payment_service.get_payment_by_id(db, created.payment.id)
        assert payment_row is not None
        return _build_unified_response(
            payment_row,
            qr_image_base64=created.qr_image_base64,
        )

    # Step 3B: STRIPE Checkout Session (authoritative amount from Order Service)
    stripe_items: list[StripeLineItemInput] = []
    if order.items:
        items_sum = sum(
            (item.unit_price * item.quantity).quantize(Decimal("0.01"))
            for item in order.items
        )
        if items_sum == order_total_usd:
            stripe_items = [
                StripeLineItemInput(
                    name=f"Product {item.product_id[:8]}",
                    unit_amount=item.unit_price,
                    quantity=item.quantity,
                )
                for item in order.items
            ]

    try:
        created_stripe = await stripe_payment_service.create_checkout_session(
            db,
            StripeCheckoutSessionCreateRequest(
                order_id=order.order_id,
                ui_mode=payload.ui_mode,
                currency="USD",
                amount=None if stripe_items else order_total_usd,
                line_items=stripe_items or None,
                customer_email=payload.customer_email,
                description=payload.description or f"Order {order.order_id}",
                return_url=payload.return_url,
                success_url=payload.success_url,
                cancel_url=payload.cancel_url,
                metadata={
                    "order_total_usd": str(order_total_usd),
                    "customer_id": order.customer_id or "",
                    "user_sub": user.subject,
                },
            ),
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    payment_row = await payment_service.get_payment_by_id(db, created_stripe.payment.id)
    assert payment_row is not None
    return _build_unified_response(
        payment_row,
        client_secret=created_stripe.client_secret,
        checkout_url=created_stripe.checkout_url,
        publishable_key=created_stripe.publishable_key,
    )


# ==============================================================================
# Section C: 2. GET /api/payments/{id}
# ==============================================================================


@router.get(
    "/{payment_id}",
    response_model=UnifiedPaymentResponse,
    tags=["Checkout Payments"],
    summary="Check payment status",
)
async def get_unified_payment_status(
    payment_id: uuid.UUID,
    refresh: bool = Query(
        default=True,
        description="For pending Bakong payments, check Bakong API (respecting cooldown & daily quota).",
    ),
    force: bool = Query(
        default=False,
        description="Bypass Bakong poll cooldown for an immediate manual check.",
    ),
    include_stripe_snapshot: bool = Query(
        default=True,
        description="For Stripe payments, include read-only live Stripe snapshot (never marks DB paid).",
    ),
    user: AuthenticatedUser = Depends(require_jwt),
    db: AsyncSession = Depends(get_db),
) -> UnifiedPaymentResponse:
    payment = await payment_service.get_payment_by_id(db, payment_id)
    if payment is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Payment '{payment_id}' not found.",
        )

    now = datetime.now(timezone.utc)

    # BAKONG flow
    if payment.method == PaymentMethod.BAKONG_KHQR:
        verification = None
        cached = None
        daily_used = None
        daily_limit = None

        if payment.status == PaymentStatus.PENDING and payment.khqr_md5 and refresh:
            # Guard against double payment if another attempt already paid this order
            other_paid = await _find_paid_payment_for_order(db, payment.order_id)
            if other_paid is not None and other_paid.id != payment.id:
                payment.status = PaymentStatus.CANCELLED
                await db.commit()
                await db.refresh(payment)
            else:
                sync_res = await payment_service.check_bakong_payment_by_md5(
                    db,
                    payment.khqr_md5,
                    force=force,
                )
                verification = sync_res.verification
                cached = sync_res.cached
                daily_used = sync_res.daily_requests_used
                daily_limit = sync_res.daily_request_limit
                payment = await payment_service.get_payment_by_id(db, payment_id)
                assert payment is not None

        # Mark expired if past expiry and still pending
        exp = _ensure_utc(payment.expires_at)
        if payment.status == PaymentStatus.PENDING and exp is not None and now > exp:
            payment.status = PaymentStatus.EXPIRED
            await db.commit()
            await db.refresh(payment)

        # When PAID, update Order Service to PAID (idempotent)
        if payment.status == PaymentStatus.PAID and not (payment.metadata_json or {}).get("order_synced"):
            synced = await order_client.mark_order_paid(
                payment.order_id,
                payment_id=str(payment.id),
                transaction_ref=payment.bakong_hash or payment.transaction_ref or str(payment.id),
                bearer_token=user.token,
            )
            if synced:
                payment.metadata_json = {**(payment.metadata_json or {}), "order_synced": True}
                await db.commit()
                await db.refresh(payment)

        return _build_unified_response(
            payment,
            verification=verification,
            cached=cached,
            daily_requests_used=daily_used,
            daily_request_limit=daily_limit,
        )

    # STRIPE flow (webhook is sole source of truth for PAID)
    stripe_session_status: Optional[str] = None
    stripe_payment_status: Optional[str] = None
    if payment.stripe_checkout_session_id:
        status_res = await stripe_payment_service.get_session_status(
            db,
            payment.stripe_checkout_session_id,
            include_stripe_snapshot=include_stripe_snapshot,
        )
        if status_res is not None:
            stripe_session_status = status_res.stripe_session_status
            stripe_payment_status = status_res.stripe_payment_status

    exp = _ensure_utc(payment.expires_at)
    if payment.status == PaymentStatus.PENDING and exp is not None and now > exp:
        payment.status = PaymentStatus.EXPIRED
        await db.commit()
        await db.refresh(payment)

    # If webhook marked PAID but service-token sync failed earlier, retry sync using user's JWT
    if payment.status == PaymentStatus.PAID and not (payment.metadata_json or {}).get("order_synced"):
        synced = await order_client.mark_order_paid(
            payment.order_id,
            payment_id=str(payment.id),
            transaction_ref=payment.stripe_payment_intent_id or payment.transaction_ref or str(payment.id),
            bearer_token=user.token,
        )
        if synced:
            payment.metadata_json = {**(payment.metadata_json or {}), "order_synced": True}
            await db.commit()
            await db.refresh(payment)

    return _build_unified_response(
        payment,
        publishable_key=settings.stripe_publishable_key,
        stripe_session_status=stripe_session_status,
        stripe_payment_status=stripe_payment_status,
    )


# ==============================================================================
# Section C: 3. GET /api/payments/{id}/qr
# ==============================================================================


@router.get(
    "/{payment_id}/qr",
    tags=["Checkout Payments"],
    summary="Download Bakong KHQR image (PNG)",
    responses={200: {"content": {"image/png": {}}}},
)
async def get_unified_payment_qr(
    payment_id: uuid.UUID,
    _user: AuthenticatedUser = Depends(require_jwt),
    db: AsyncSession = Depends(get_db),
) -> Response:
    payment = await payment_service.get_payment_by_id(db, payment_id)
    if payment is None or payment.method != PaymentMethod.BAKONG_KHQR or not payment.khqr_string:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Bakong KHQR payment '{payment_id}' not found.",
        )
    png_bytes = generate_qr_image_bytes(payment.khqr_string)
    return Response(content=png_bytes, media_type="image/png")


# ==============================================================================
# Cancel a PENDING payment attempt (supports clean retry on cancel)
# ==============================================================================


@router.post(
    "/{payment_id}/cancel",
    response_model=UnifiedPaymentResponse,
    tags=["Checkout Payments"],
    summary="Cancel a pending payment",
)
async def cancel_unified_payment(
    payment_id: uuid.UUID,
    _user: AuthenticatedUser = Depends(require_jwt),
    db: AsyncSession = Depends(get_db),
) -> UnifiedPaymentResponse:
    payment = await payment_service.get_payment_by_id(db, payment_id)
    if payment is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Payment '{payment_id}' not found.",
        )
    if payment.status == PaymentStatus.PAID:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot cancel a payment that is already PAID.",
        )
    if payment.status in (PaymentStatus.PENDING, PaymentStatus.PROCESSING):
        payment.status = PaymentStatus.CANCELLED
        await db.commit()
        await db.refresh(payment)
    return _build_unified_response(payment)


# ==============================================================================
# Section C: 4. POST /api/payments/webhooks/stripe (signature check, NO JWT)
# ==============================================================================


@router.post(
    "/webhooks/stripe",
    response_model=StripeWebhookAckResponse,
    tags=["Webhooks (Server Only)"],
    summary="Stripe webhook receiver (server-to-server)",
)
async def stripe_webhook_section_c(
    request: Request,
    stripe_signature: Optional[str] = Header(default=None, alias="Stripe-Signature"),
    db: AsyncSession = Depends(get_db),
) -> StripeWebhookAckResponse:
    """Verify Stripe-Signature over raw body, update payment status, and mark Order Service PAID."""
    raw_body = await request.body()
    return await stripe_payment_service.handle_webhook(db, raw_body, stripe_signature)

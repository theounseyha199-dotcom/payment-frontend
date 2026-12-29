"""Stripe payment service: Checkout Session creation across all 4 UI modes & webhook-only payment confirmation."""

import logging
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients.order_client import OrderServiceClient, order_client
from app.clients.stripe_client import StripeClient, stripe_client, to_stripe_minor_units
from app.config import settings
from app.models.payment import Payment, PaymentMethod, PaymentStatus
from app.schemas.payment import PaymentResponse
from app.schemas.stripe import (
    StripeCheckoutSessionCreateRequest,
    StripeCheckoutSessionCreateResponse,
    StripeSessionStatusResponse,
    StripeWebhookAckResponse,
)

logger = logging.getLogger(__name__)

HANDLED_WEBHOOK_EVENTS = {
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
    "payment_intent.succeeded",
    "payment_intent.payment_failed",
    "payment_intent.canceled",
}


class StripePaymentService:
    """Handles Stripe Checkout Sessions and strictly webhook-confirmed payment state transitions."""

    def __init__(
        self,
        client: Optional[StripeClient] = None,
        orders: Optional[OrderServiceClient] = None,
    ) -> None:
        self.stripe = client or stripe_client
        self.orders = orders or order_client

    async def create_checkout_session(
        self,
        db: AsyncSession,
        payload: StripeCheckoutSessionCreateRequest,
    ) -> StripeCheckoutSessionCreateResponse:
        """Create a Stripe Checkout Session (elements, form, embedded_page, or hosted_page) and persist PENDING payment."""
        curr = payload.currency.upper()
        stripe_line_items: list[dict[str, Any]] = []
        total_amount = Decimal("0.00")

        if payload.line_items:
            for item in payload.line_items:
                unit_minor = to_stripe_minor_units(item.unit_amount, curr)
                if unit_minor <= 0:
                    raise ValueError(f"Line item '{item.name}' must have a positive amount.")
                product_data: dict[str, Any] = {"name": item.name}
                if item.description:
                    product_data["description"] = item.description
                if item.image_url and item.image_url.startswith(("http://", "https://")):
                    product_data["images"] = [item.image_url]
                stripe_line_items.append(
                    {
                        "price_data": {
                            "currency": curr.lower(),
                            "unit_amount": unit_minor,
                            "product_data": product_data,
                        },
                        "quantity": item.quantity,
                    }
                )
                total_amount += (item.unit_amount * item.quantity).quantize(Decimal("0.01"))
        elif payload.amount is not None:
            total_amount = payload.amount.quantize(Decimal("0.01"))
            unit_minor = to_stripe_minor_units(total_amount, curr)
            stripe_line_items.append(
                {
                    "price_data": {
                        "currency": curr.lower(),
                        "unit_amount": unit_minor,
                        "product_data": {
                            "name": payload.description or f"Order {payload.order_id}",
                        },
                    },
                    "quantity": 1,
                }
            )
        else:
            raise ValueError("Provide either 'line_items' or 'amount' to create a Stripe Checkout Session.")

        session = await self.stripe.create_checkout_session(
            order_id=payload.order_id,
            ui_mode=payload.ui_mode.value,
            currency=curr,
            line_items=stripe_line_items,
            customer_email=payload.customer_email,
            return_url=payload.return_url,
            success_url=payload.success_url,
            cancel_url=payload.cancel_url,
            metadata=payload.metadata,
        )

        session_id = str(session["id"])
        payment_intent_id = (
            str(session["payment_intent"])
            if session.get("payment_intent")
            else None
        )
        expires_epoch = session.get("expires_at")
        expires_at = (
            datetime.fromtimestamp(int(expires_epoch), tz=timezone.utc)
            if expires_epoch
            else None
        )

        payment = Payment(
            order_id=payload.order_id,
            amount=total_amount,
            currency=curr,
            method=PaymentMethod.STRIPE,
            status=PaymentStatus.PENDING,
            transaction_ref=payment_intent_id or session_id,
            description=payload.description or f"Stripe ({payload.ui_mode.value}) for {payload.order_id}",
            stripe_checkout_session_id=session_id,
            stripe_payment_intent_id=payment_intent_id,
            metadata_json={
                "ui_mode": payload.ui_mode.value,
                "customer_email": payload.customer_email,
                **(payload.metadata or {}),
            },
            raw_response={
                "id": session_id,
                "ui_mode": payload.ui_mode.value,
                "status": session.get("status"),
                "payment_status": session.get("payment_status"),
            },
            expires_at=expires_at,
        )
        db.add(payment)
        await db.commit()
        await db.refresh(payment)

        return StripeCheckoutSessionCreateResponse(
            payment=PaymentResponse.model_validate(payment),
            session_id=session_id,
            ui_mode=payload.ui_mode,
            client_secret=session.get("client_secret"),
            checkout_url=session.get("url"),
            publishable_key=settings.stripe_publishable_key,
        )

    async def get_session_status(
        self,
        db: AsyncSession,
        session_id: str,
        *,
        include_stripe_snapshot: bool = False,
    ) -> Optional[StripeSessionStatusResponse]:
        """
        Return the database payment status for a Stripe Checkout Session.

        IMPORTANT: Even when include_stripe_snapshot=True, this endpoint NEVER marks
        a payment as PAID — only the signature-verified Stripe webhook is allowed to
        mark a Stripe payment PAID in PostgreSQL.
        """
        stmt = select(Payment).where(Payment.stripe_checkout_session_id == session_id)
        payment = (await db.execute(stmt)).scalar_one_or_none()
        if payment is None:
            return None

        stripe_status: Optional[str] = None
        stripe_payment_status: Optional[str] = None
        if include_stripe_snapshot and self.stripe.is_configured:
            try:
                session = await self.stripe.retrieve_checkout_session(session_id)
                stripe_status = session.get("status")
                stripe_payment_status = session.get("payment_status")
            except Exception:
                pass

        return StripeSessionStatusResponse(
            session_id=session_id,
            payment=PaymentResponse.model_validate(payment),
            webhook_confirmed=payment.status == PaymentStatus.PAID,
            stripe_session_status=stripe_status,
            stripe_payment_status=stripe_payment_status,
        )

    async def handle_webhook(
        self,
        db: AsyncSession,
        raw_payload: bytes,
        sig_header: Optional[str],
    ) -> StripeWebhookAckResponse:
        """
        Verify Stripe webhook signature and update the PostgreSQL payment record accordingly.

        Supported events:
        - checkout.session.completed (payment_status == 'paid')
        - checkout.session.async_payment_succeeded
        - checkout.session.async_payment_failed
        - checkout.session.expired
        - payment_intent.succeeded
        - payment_intent.payment_failed
        - payment_intent.canceled
        """
        event = self.stripe.construct_webhook_event(raw_payload, sig_header)
        event_id = str(event.get("id") or "")
        event_type = str(event.get("type") or "")
        data_object: dict[str, Any] = dict((event.get("data") or {}).get("object") or {})
        logger.info("Stripe webhook verified: type=%s id=%s object_id=%s", event_type, event_id, data_object.get("id"))

        if event_type not in HANDLED_WEBHOOK_EVENTS:
            return StripeWebhookAckResponse(
                received=True,
                event_id=event_id,
                event_type=event_type,
                detail=f"Ignored unhandled Stripe event type '{event_type}'.",
            )

        payment = await self._find_payment_for_event(db, event_type, data_object)
        if payment is None:
            logger.info("Stripe webhook %s (%s): no matching local payment found", event_type, event_id)
            return StripeWebhookAckResponse(
                received=True,
                event_id=event_id,
                event_type=event_type,
                detail="No matching local payment record found for this event.",
            )

        now = datetime.now(timezone.utc)
        payment.last_checked_at = now
        payment.raw_response = {
            "webhook_event_id": event_id,
            "webhook_event_type": event_type,
            "object_id": data_object.get("id"),
            "status": data_object.get("status"),
            "payment_status": data_object.get("payment_status"),
        }

        became_paid = False

        if event_type in ("checkout.session.completed", "checkout.session.async_payment_succeeded"):
            pi_id = data_object.get("payment_intent")
            if pi_id:
                pi_id_str = str(pi_id)
                await self._release_conflicting_payment_intent(db, pi_id_str, payment.id)
                payment.stripe_payment_intent_id = pi_id_str
                payment.transaction_ref = pi_id_str
            payment_status = str(data_object.get("payment_status") or "").lower()
            if event_type == "checkout.session.async_payment_succeeded" or payment_status == "paid":
                if await self._has_other_paid_payment(db, payment.order_id, payment.id):
                    return StripeWebhookAckResponse(
                        received=True,
                        event_id=event_id,
                        event_type=event_type,
                        payment_id=str(payment.id),
                        payment_status=payment.status.value,
                        detail="Order has already been paid by another payment record; duplicate payment blocked.",
                    )
                if self._verify_stripe_amount_and_currency(payment, data_object):
                    payment.status = PaymentStatus.PAID
                    payment.paid_at = payment.paid_at or now
                    became_paid = True
                else:
                    return StripeWebhookAckResponse(
                        received=True,
                        event_id=event_id,
                        event_type=event_type,
                        payment_id=str(payment.id),
                        payment_status=payment.status.value,
                        detail="Amount or currency mismatch between Stripe webhook and stored payment.",
                    )
            else:
                payment.status = PaymentStatus.PROCESSING

        elif event_type == "checkout.session.async_payment_failed":
            if payment.status != PaymentStatus.PAID:
                payment.status = PaymentStatus.FAILED

        elif event_type == "checkout.session.expired":
            if payment.status == PaymentStatus.PENDING:
                payment.status = PaymentStatus.EXPIRED

        elif event_type == "payment_intent.succeeded":
            pi_id = data_object.get("id")
            if pi_id:
                payment.stripe_payment_intent_id = str(pi_id)
                payment.transaction_ref = str(pi_id)
            if await self._has_other_paid_payment(db, payment.order_id, payment.id):
                return StripeWebhookAckResponse(
                    received=True,
                    event_id=event_id,
                    event_type=event_type,
                    payment_id=str(payment.id),
                    payment_status=payment.status.value,
                    detail="Order has already been paid by another payment record; duplicate payment blocked.",
                )
            if self._verify_stripe_amount_and_currency(payment, data_object):
                payment.status = PaymentStatus.PAID
                payment.paid_at = payment.paid_at or now
                became_paid = True

        elif event_type == "payment_intent.payment_failed":
            pi_id = data_object.get("id")
            if pi_id:
                payment.stripe_payment_intent_id = str(pi_id)
            if payment.status != PaymentStatus.PAID:
                payment.status = PaymentStatus.FAILED

        elif event_type == "payment_intent.canceled":
            if payment.status != PaymentStatus.PAID:
                payment.status = PaymentStatus.CANCELLED

        order_synced = bool((payment.metadata_json or {}).get("order_synced"))
        if became_paid and not order_synced:
            synced = await self.orders.mark_order_paid(
                payment.order_id,
                payment_id=str(payment.id),
                transaction_ref=payment.transaction_ref or str(payment.id),
            )
            if synced:
                payment.metadata_json = {**(payment.metadata_json or {}), "order_synced": True}

        await db.commit()
        await db.refresh(payment)

        return StripeWebhookAckResponse(
            received=True,
            event_id=event_id,
            event_type=event_type,
            payment_id=str(payment.id),
            payment_status=payment.status.value,
            detail="Webhook verified and payment updated.",
        )

    @staticmethod
    def _verify_stripe_amount_and_currency(payment: Payment, data_object: dict[str, Any]) -> bool:
        """Verify Stripe webhook currency & amount match our stored Payment record."""
        event_currency = str(data_object.get("currency") or "").strip().upper()
        if event_currency and event_currency != payment.currency.strip().upper():
            return False

        # Checkout Session uses amount_total; PaymentIntent uses amount_received or amount
        amount_minor = data_object.get("amount_total")
        if amount_minor is None:
            amount_minor = data_object.get("amount_received") or data_object.get("amount")
        if amount_minor is None:
            return True

        expected_minor = to_stripe_minor_units(Decimal(str(payment.amount)), payment.currency)
        return int(amount_minor) == expected_minor

    @staticmethod
    async def _find_payment_for_event(
        db: AsyncSession,
        event_type: str,
        data_object: dict[str, Any],
    ) -> Optional[Payment]:
        obj_id = data_object.get("id")
        metadata = data_object.get("metadata") or {}
        order_id = metadata.get("order_id") or data_object.get("client_reference_id")

        if event_type.startswith("checkout.session.") and obj_id:
            stmt = select(Payment).where(Payment.stripe_checkout_session_id == str(obj_id))
            found = (await db.execute(stmt)).scalar_one_or_none()
            if found is not None:
                return found

        pi_id = (
            str(obj_id)
            if event_type.startswith("payment_intent.") and obj_id
            else (str(data_object["payment_intent"]) if data_object.get("payment_intent") else None)
        )
        if pi_id:
            stmt = select(Payment).where(Payment.stripe_payment_intent_id == pi_id)
            found = (await db.execute(stmt)).scalar_one_or_none()
            if found is not None:
                return found

        if order_id:
            stmt = (
                select(Payment)
                .where(
                    Payment.order_id == str(order_id),
                    Payment.method == PaymentMethod.STRIPE,
                )
                .order_by(Payment.created_at.desc())
                .limit(2)
            )
            matches = list((await db.execute(stmt)).scalars().all())
            # For payment_intent.* events, if multiple Checkout Sessions exist for the
            # same order_id (e.g. React Strict Mode / retries), let checkout.session.*
            # match the exact session_id instead of guessing the wrong row.
            if event_type.startswith("payment_intent.") and len(matches) > 1:
                return None
            return matches[0] if matches else None

        return None

    @staticmethod
    async def _has_other_paid_payment(
        db: AsyncSession,
        order_id: str,
        current_payment_id: Any,
    ) -> bool:
        """Prevent an order from ever being marked PAID twice across methods or retries."""
        stmt = select(Payment.id).where(
            Payment.order_id == order_id,
            Payment.status == PaymentStatus.PAID,
            Payment.id != current_payment_id,
        ).limit(1)
        return (await db.execute(stmt)).scalar_one_or_none() is not None

    @staticmethod
    async def _release_conflicting_payment_intent(
        db: AsyncSession,
        pi_id: str,
        target_payment_id: Any,
    ) -> None:
        """Clear a duplicate stripe_payment_intent_id if another session row grabbed it first."""
        stmt = select(Payment).where(
            Payment.stripe_payment_intent_id == pi_id,
            Payment.id != target_payment_id,
        )
        other = (await db.execute(stmt)).scalar_one_or_none()
        if other is not None:
            other.stripe_payment_intent_id = None
            await db.flush()


stripe_payment_service = StripePaymentService()

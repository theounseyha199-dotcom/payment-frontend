"""Tests for Stripe Checkout UI modes (embedded_page, form, elements, hosted_page) and verified webhooks."""

import hashlib
import hmac
import json
import time
from typing import Any

import httpx
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.clients.stripe_client import StripeClient
from app.database import Base, get_db
from app.main import app
from app.models.payment import PaymentMethod, PaymentStatus
from app.routers import api_payments as api_payments_router_module
from app.routers import stripe as stripe_router_module
from app.services.stripe_service import StripePaymentService


class _AsyncSessionAdapter:
    def __init__(self, session: Session) -> None:
        self._session = session

    def add(self, instance: Any) -> None:
        self._session.add(instance)

    async def execute(self, statement: Any):
        return self._session.execute(statement)

    async def commit(self) -> None:
        self._session.commit()

    async def flush(self) -> None:
        self._session.flush()

    async def refresh(self, instance: Any) -> None:
        self._session.refresh(instance)

    async def rollback(self) -> None:
        self._session.rollback()


@pytest.fixture
def async_db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    session = factory()
    try:
        yield _AsyncSessionAdapter(session)
    finally:
        session.close()
        engine.dispose()


def _sign_stripe_payload(payload_bytes: bytes, secret: str) -> str:
    ts = int(time.time())
    signed_payload = f"{ts}.".encode("utf-8") + payload_bytes
    sig = hmac.new(secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()
    return f"t={ts},v1={sig}"


class _FakeStripeClient(StripeClient):
    """Test double that records Checkout Session calls while using real Stripe HMAC webhook verification."""

    def __init__(self, webhook_secret: str = "whsec_test_secret") -> None:
        super().__init__(secret_key="sk_test_fake", webhook_secret=webhook_secret)
        self.created_sessions: list[dict[str, Any]] = []

    async def create_checkout_session(self, **kwargs: Any) -> dict[str, Any]:
        idx = len(self.created_sessions) + 1
        session_id = f"cs_test_{kwargs['ui_mode']}_{idx}"
        self.created_sessions.append(kwargs)
        result: dict[str, Any] = {
            "id": session_id,
            "ui_mode": kwargs["ui_mode"],
            "status": "open",
            "payment_status": "unpaid",
            "payment_intent": f"pi_test_{idx}",
            "expires_at": int(time.time()) + 1800,
        }
        if kwargs["ui_mode"] == "hosted_page":
            result["url"] = f"https://checkout.stripe.com/c/pay/{session_id}"
        else:
            result["client_secret"] = f"{session_id}_secret_abc123"
        return result

    async def retrieve_checkout_session(self, session_id: str) -> dict[str, Any]:
        return {
            "id": session_id,
            "status": "complete",
            "payment_status": "paid",
        }


@pytest.mark.asyncio
@pytest.mark.parametrize("ui_mode", ["elements", "form", "embedded_page", "hosted_page"])
async def test_create_checkout_session_all_4_ui_modes(async_db, monkeypatch, ui_mode):
    fake_client = _FakeStripeClient()
    fake_service = StripePaymentService(client=fake_client)
    monkeypatch.setattr(stripe_router_module, "stripe_client", fake_client)
    monkeypatch.setattr(stripe_router_module, "stripe_payment_service", fake_service)
    monkeypatch.setattr(api_payments_router_module, "stripe_payment_service", fake_service)

    async def override_get_db():
        yield async_db

    app.dependency_overrides[get_db] = override_get_db
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
            res = await http.post(
                "/api/stripe/checkout-sessions",
                json={
                    "order_id": f"ORD-{ui_mode}",
                    "ui_mode": ui_mode,
                    "currency": "USD",
                    "customer_email": "buyer@example.com",
                    "line_items": [
                        {"name": "Mechanical Keyboard", "unit_amount": "49.50", "quantity": 2}
                    ],
                },
            )
            assert res.status_code == 201
            data = res.json()
            assert data["ui_mode"] == ui_mode
            assert data["payment"]["method"] == PaymentMethod.STRIPE.value
            assert data["payment"]["status"] == PaymentStatus.PENDING.value
            assert data["payment"]["amount"] == "99.00"
            assert data["payment"]["currency"] == "USD"
            if ui_mode == "hosted_page":
                assert data["checkout_url"].startswith("https://checkout.stripe.com/")
                assert data["client_secret"] is None
            else:
                assert data["client_secret"].endswith("_secret_abc123")
                assert data["checkout_url"] is None
            assert fake_client.created_sessions[0]["ui_mode"] == ui_mode
            assert fake_client.created_sessions[0]["line_items"][0]["price_data"]["unit_amount"] == 4950
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_webhook_signature_verification_and_status_transitions(async_db, monkeypatch):
    webhook_secret = "whsec_test_1234567890"
    fake_client = _FakeStripeClient(webhook_secret=webhook_secret)
    fake_service = StripePaymentService(client=fake_client)
    monkeypatch.setattr(stripe_router_module, "stripe_client", fake_client)
    monkeypatch.setattr(stripe_router_module, "stripe_payment_service", fake_service)
    monkeypatch.setattr(api_payments_router_module, "stripe_payment_service", fake_service)

    async def override_get_db():
        yield async_db

    app.dependency_overrides[get_db] = override_get_db
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
            # 1. Create Stripe Checkout Session in elements mode
            create_res = await http.post(
                "/api/stripe/checkout-sessions",
                json={
                    "order_id": "ORD-WEBHOOK-1",
                    "ui_mode": "elements",
                    "amount": "25.00",
                    "currency": "USD",
                },
            )
            assert create_res.status_code == 201
            session_id = create_res.json()["session_id"]

            # 2. Reading session status BEFORE webhook MUST stay PENDING (even with include_stripe_snapshot=true)
            pre_status = await http.get(
                f"/api/stripe/sessions/{session_id}/status?include_stripe_snapshot=true"
            )
            assert pre_status.status_code == 200
            assert pre_status.json()["webhook_confirmed"] is False
            assert pre_status.json()["payment"]["status"] == "pending"

            # 3. Webhook with missing or bad signature MUST be rejected with 400
            event_payload = {
                "id": "evt_test_1",
                "object": "event",
                "type": "checkout.session.completed",
                "data": {
                    "object": {
                        "id": session_id,
                        "object": "checkout.session",
                        "payment_intent": "pi_test_confirmed_1",
                        "payment_status": "paid",
                        "currency": "usd",
                        "amount_total": 2500,
                        "client_reference_id": "ORD-WEBHOOK-1",
                        "metadata": {"order_id": "ORD-WEBHOOK-1"},
                    }
                },
            }
            raw_bytes = json.dumps(event_payload).encode("utf-8")

            bad_sig = await http.post(
                "/api/payments/webhooks/stripe",
                content=raw_bytes,
                headers={"Stripe-Signature": "t=12345,v1=invalid_signature"},
            )
            assert bad_sig.status_code == 400

            # 4. Valid HMAC signature confirms payment and marks it PAID in DB
            valid_sig = _sign_stripe_payload(raw_bytes, webhook_secret)
            ok_res = await http.post(
                "/api/payments/webhooks/stripe",
                content=raw_bytes,
                headers={"Stripe-Signature": valid_sig},
            )
            assert ok_res.status_code == 200
            assert ok_res.json()["payment_status"] == "paid"

            # 5. Session status now confirms PAID via webhook
            post_status = await http.get(f"/api/stripe/sessions/{session_id}/status")
            assert post_status.status_code == 200
            assert post_status.json()["webhook_confirmed"] is True
            assert post_status.json()["payment"]["status"] == "paid"
            assert post_status.json()["payment"]["transaction_ref"] == "pi_test_confirmed_1"

            # 6. Declined card -> payment_intent.payment_failed marks payment FAILED
            create_fail = await http.post(
                "/api/stripe/checkout-sessions",
                json={
                    "order_id": "ORD-DECLINED-1",
                    "ui_mode": "elements",
                    "amount": "15.00",
                    "currency": "USD",
                },
            )
            assert create_fail.status_code == 201
            fail_pi = create_fail.json()["payment"]["stripe_payment_intent_id"]

            fail_event = {
                "id": "evt_test_fail_1",
                "object": "event",
                "type": "payment_intent.payment_failed",
                "data": {
                    "object": {
                        "id": fail_pi,
                        "object": "payment_intent",
                        "currency": "usd",
                        "amount": 1500,
                        "metadata": {"order_id": "ORD-DECLINED-1"},
                    }
                },
            }
            fail_bytes = json.dumps(fail_event).encode("utf-8")
            fail_res = await http.post(
                "/api/payments/webhooks/stripe",
                content=fail_bytes,
                headers={"Stripe-Signature": _sign_stripe_payload(fail_bytes, webhook_secret)},
            )
            assert fail_res.status_code == 200
            assert fail_res.json()["payment_status"] == "failed"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_webhook_handles_duplicate_sessions_for_same_order(async_db, monkeypatch):
    """Ensure payment_intent.succeeded arriving before checkout.session.completed never breaks duplicate sessions."""
    webhook_secret = "whsec_test_dup_sessions"
    fake_client = _FakeStripeClient(webhook_secret=webhook_secret)
    # Simulate real Checkout Session creation where payment_intent is initially None
    orig_create = fake_client.create_checkout_session

    async def create_without_pi(**kwargs: Any) -> dict[str, Any]:
        res = await orig_create(**kwargs)
        res["payment_intent"] = None
        return res

    fake_client.create_checkout_session = create_without_pi  # type: ignore[method-assign]
    fake_service = StripePaymentService(client=fake_client)
    monkeypatch.setattr(stripe_router_module, "stripe_client", fake_client)
    monkeypatch.setattr(stripe_router_module, "stripe_payment_service", fake_service)
    monkeypatch.setattr(api_payments_router_module, "stripe_payment_service", fake_service)

    async def override_get_db():
        yield async_db

    app.dependency_overrides[get_db] = override_get_db
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
            r1 = await http.post(
                "/api/stripe/checkout-sessions",
                json={"order_id": "ORD-DUP-1", "ui_mode": "elements", "amount": "20.00", "currency": "USD"},
            )
            r2 = await http.post(
                "/api/stripe/checkout-sessions",
                json={"order_id": "ORD-DUP-1", "ui_mode": "elements", "amount": "20.00", "currency": "USD"},
            )
            assert r1.status_code == 201 and r2.status_code == 201
            session_1 = r1.json()["session_id"]

            # payment_intent.succeeded arrives before checkout.session.completed
            pi_event = json.dumps({
                "id": "evt_pi_dup",
                "object": "event",
                "type": "payment_intent.succeeded",
                "data": {
                    "object": {
                        "id": "pi_dup_999",
                        "object": "payment_intent",
                        "currency": "usd",
                        "amount_received": 2000,
                        "metadata": {"order_id": "ORD-DUP-1"},
                    }
                },
            }).encode("utf-8")
            pi_res = await http.post(
                "/api/payments/webhooks/stripe",
                content=pi_event,
                headers={"Stripe-Signature": _sign_stripe_payload(pi_event, webhook_secret)},
            )
            assert pi_res.status_code == 200

            # checkout.session.completed arrives for session_1 -> must mark session_1 PAID without unique conflict
            cs_event = json.dumps({
                "id": "evt_cs_dup",
                "object": "event",
                "type": "checkout.session.completed",
                "data": {
                    "object": {
                        "id": session_1,
                        "object": "checkout.session",
                        "payment_intent": "pi_dup_999",
                        "payment_status": "paid",
                        "currency": "usd",
                        "amount_total": 2000,
                        "metadata": {"order_id": "ORD-DUP-1"},
                    }
                },
            }).encode("utf-8")
            cs_res = await http.post(
                "/api/payments/webhooks/stripe",
                content=cs_event,
                headers={"Stripe-Signature": _sign_stripe_payload(cs_event, webhook_secret)},
            )
            assert cs_res.status_code == 200
            assert cs_res.json()["payment_status"] == "paid"

            st = await http.get(f"/api/stripe/sessions/{session_1}/status")
            assert st.status_code == 200
            assert st.json()["webhook_confirmed"] is True
            assert st.json()["payment"]["status"] == "paid"
    finally:
        app.dependency_overrides.clear()

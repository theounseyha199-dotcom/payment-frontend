"""Tests for Part 3 & Section C unified Payment API (/api/payments/*): JWT verification, Order Service total, double-pay prevention, retries & webhooks."""

import hashlib
import hmac
import json
import time
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Optional

import jwt as pyjwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import jwt_verifier
from app.clients.order_client import OrderItemSnapshot, OrderSnapshot
from app.database import Base, get_db
from app.main import app
from app.models.payment import Payment, PaymentStatus
from app.routers import api_payments
from app.services.payment_service import payment_service
from app.services.stripe_service import stripe_payment_service


class _AsyncSessionAdapter:
    def __init__(self, session: Session) -> None:
        self._session = session

    def add(self, instance) -> None:
        self._session.add(instance)

    async def execute(self, statement):
        return self._session.execute(statement)

    async def get(self, model, pk):
        return self._session.get(model, pk)

    async def commit(self) -> None:
        self._session.commit()

    async def flush(self) -> None:
        self._session.flush()

    async def refresh(self, instance) -> None:
        self._session.refresh(instance)

    async def rollback(self) -> None:
        self._session.rollback()


def _generate_rsa_keypair():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_key = private_key.public_key()
    return private_key, public_key


def _sign_jwt(
    private_key,
    *,
    sub: str = "user-uuid-1",
    iss: str = "http://localhost:9000",
    aud: Optional[list[str]] = None,
    scope: Optional[str] = "openid profile api.read api.write",
    exp_offset: int = 3600,
    extra: Optional[dict] = None,
    kid: str = "test-kid-1",
) -> str:
    now = int(time.time())
    payload = {
        "sub": sub,
        "iss": iss,
        "iat": now,
        "exp": now + exp_offset,
    }
    if aud is not None:
        payload["aud"] = aud
    if scope is not None:
        payload["scope"] = scope
    if extra:
        payload.update(extra)
    return pyjwt.encode(payload, private_key, algorithm="RS256", headers={"kid": kid})


def _sign_stripe_webhook(payload: bytes, secret: str) -> str:
    ts = int(time.time())
    signed = f"{ts}.".encode("utf-8") + payload
    sig = hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()
    return f"t={ts},v1={sig}"


class FakeOrderClient:
    def __init__(self) -> None:
        self.orders: dict[str, OrderSnapshot] = {}
        self.marked_paid: list[tuple[str, str, Optional[str]]] = []

    def put_order(
        self,
        order_id: str,
        *,
        total: Decimal = Decimal("25.50"),
        status: str = "PENDING",
    ) -> None:
        self.orders[order_id] = OrderSnapshot(
            order_id=order_id,
            customer_id=str(uuid.uuid4()),
            business_id=str(uuid.uuid4()),
            delivery_address="Phnom Penh",
            total=total,
            status=status,
            payment_id=None,
            items=(
                OrderItemSnapshot(
                    product_id=str(uuid.uuid4()),
                    quantity=1,
                    unit_price=total,
                    subtotal=total,
                ),
            ),
        )

    async def get_order(self, order_id: str, bearer_token: str) -> OrderSnapshot:
        assert bearer_token
        return self.orders[order_id]

    async def mark_order_paid(
        self,
        order_id: str,
        *,
        payment_id: str,
        transaction_ref: Optional[str] = None,
        bearer_token: Optional[str] = None,
    ) -> bool:
        self.marked_paid.append((order_id, payment_id, transaction_ref))
        if order_id in self.orders:
            o = self.orders[order_id]
            self.orders[order_id] = OrderSnapshot(
                order_id=o.order_id,
                customer_id=o.customer_id,
                business_id=o.business_id,
                delivery_address=o.delivery_address,
                total=o.total,
                status="PAID",
                payment_id=payment_id,
                items=o.items,
            )
        return True


class FakeBakongClient:
    def __init__(self) -> None:
        self.paid_md5s: dict[str, dict] = {}
        self.calls = 0

    def get_quota_status(self) -> dict:
        return {
            "date": "2026-12-27",
            "requests_used": self.calls,
            "daily_limit": 100,
            "requests_remaining": max(0, 100 - self.calls),
            "min_check_interval_seconds": 10,
        }

    async def check_transaction_by_md5(self, md5: str) -> dict:
        self.calls += 1
        if md5 in self.paid_md5s:
            return {"responseCode": 0, "responseMessage": "Success", "data": self.paid_md5s[md5]}
        return {"responseCode": 1, "responseMessage": "Transaction not found", "data": None}


class FakeStripeClient:
    def __init__(self, webhook_secret: str = "whsec_test_part3") -> None:
        self.webhook_secret = webhook_secret
        self.created_sessions: list[dict] = []
        self._counter = 0

    @property
    def is_configured(self) -> bool:
        return True

    async def create_checkout_session(self, **kwargs) -> dict:
        self._counter += 1
        sid = f"cs_test_part3_{self._counter}"
        self.created_sessions.append(kwargs)
        return {
            "id": sid,
            "ui_mode": kwargs["ui_mode"],
            "status": "open",
            "payment_status": "unpaid",
            "client_secret": f"{sid}_secret",
            "url": f"https://checkout.stripe.com/c/pay/{sid}" if kwargs["ui_mode"] == "hosted_page" else None,
            "payment_intent": f"pi_test_part3_{self._counter}",
            "expires_at": int(time.time()) + 1800,
        }

    async def retrieve_checkout_session(self, session_id: str) -> dict:
        return {"id": session_id, "status": "open", "payment_status": "unpaid"}

    def construct_webhook_event(self, payload: bytes, sig_header: Optional[str]) -> dict:
        from app.clients.stripe_client import StripeClient

        real = StripeClient(secret_key="sk_test_dummy", webhook_secret=self.webhook_secret)
        return real.construct_webhook_event(payload, sig_header)


@pytest.mark.asyncio
async def test_section_c_jwt_verification_order_total_double_pay_and_retries(monkeypatch):
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    SessionMaker = sessionmaker(bind=engine, expire_on_commit=False)

    async def override_get_db():
        with SessionMaker() as session:
            yield _AsyncSessionAdapter(session)

    priv, pub = _generate_rsa_keypair()
    jwt_verifier._keys_by_kid = {"test-kid-1": pub}
    jwt_verifier._all_keys = [pub]
    jwt_verifier._fetched_at = time.monotonic() + 3600

    fake_orders = FakeOrderClient()
    fake_bakong = FakeBakongClient()
    fake_stripe = FakeStripeClient()

    monkeypatch.setattr(api_payments, "order_client", fake_orders)
    monkeypatch.setattr(payment_service, "bakong", fake_bakong)
    monkeypatch.setattr(stripe_payment_service, "stripe", fake_stripe)
    monkeypatch.setattr(stripe_payment_service, "orders", fake_orders)
    monkeypatch.setattr("app.services.payment_service.settings.bakong_default_account_id", "merchant@aclb")

    app.dependency_overrides[get_db] = override_get_db
    try:
        order_id = str(uuid.uuid4())
        fake_orders.put_order(order_id, total=Decimal("18.50"), status="PENDING")

        valid_token = _sign_jwt(priv, aud=["order-service", "payment-service"])
        expired_token = _sign_jwt(priv, aud=["payment-service"], exp_offset=-10)
        id_token = _sign_jwt(priv, aud=["payment-service"], scope=None, extra={"nonce": "abc"})
        wrong_aud_token = _sign_jwt(priv, aud=["customer-service"])

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            # 1. JWT enforcement
            r = await client.post("/api/payments", json={"order_id": order_id, "method": "BAKONG"})
            assert r.status_code == 401

            r = await client.post(
                "/api/payments",
                headers={"Authorization": f"Bearer {expired_token}"},
                json={"order_id": order_id, "method": "BAKONG"},
            )
            assert r.status_code == 401

            r = await client.post(
                "/api/payments",
                headers={"Authorization": f"Bearer {id_token}"},
                json={"order_id": order_id, "method": "BAKONG"},
            )
            assert r.status_code == 401

            r = await client.post(
                "/api/payments",
                headers={"Authorization": f"Bearer {wrong_aud_token}"},
                json={"order_id": order_id, "method": "BAKONG"},
            )
            assert r.status_code == 403

            # 2. Create BAKONG payment — total comes from Order Service (18.50), ignores any client amount
            r = await client.post(
                "/api/payments",
                headers={"Authorization": f"Bearer {valid_token}"},
                json={"order_id": order_id, "method": "BAKONG", "currency": "USD", "amount": "0.01"},
            )
            assert r.status_code == 201
            p1 = r.json()
            assert p1["status"] == "PENDING"
            assert p1["method"] == "BAKONG"
            assert Decimal(p1["amount"]) == Decimal("18.50")
            assert p1["qr_url"] == f"/api/payments/{p1['id']}/qr"

            # 3. GET /api/payments/{id}/qr returns PNG
            qr_resp = await client.get(
                f"/api/payments/{p1['id']}/qr",
                headers={"Authorization": f"Bearer {valid_token}"},
            )
            assert qr_resp.status_code == 200
            assert qr_resp.headers["content-type"] == "image/png"
            assert qr_resp.content[:4] == b"\x89PNG"

            # 4. Cancel first attempt & retry with STRIPE
            cancel_resp = await client.post(
                f"/api/payments/{p1['id']}/cancel",
                headers={"Authorization": f"Bearer {valid_token}"},
            )
            assert cancel_resp.status_code == 200
            assert cancel_resp.json()["status"] == "CANCELLED"

            r_stripe = await client.post(
                "/api/payments",
                headers={"Authorization": f"Bearer {valid_token}"},
                json={"order_id": order_id, "method": "STRIPE", "ui_mode": "elements"},
            )
            assert r_stripe.status_code == 201
            p2 = r_stripe.json()
            assert p2["method"] == "STRIPE"
            assert Decimal(p2["amount"]) == Decimal("18.50")
            assert p2["client_secret"] is not None

            # 5. Stripe webhook (NO JWT!) confirms payment & marks Order Service PAID
            evt_body = json.dumps(
                {
                    "id": "evt_part3_paid",
                    "type": "checkout.session.completed",
                    "data": {
                        "object": {
                            "id": p2["session_id"],
                            "payment_status": "paid",
                            "currency": "usd",
                            "amount_total": 1850,
                            "payment_intent": "pi_test_part3_1",
                            "metadata": {"order_id": order_id},
                        }
                    },
                }
            ).encode("utf-8")
            sig = _sign_stripe_webhook(evt_body, fake_stripe.webhook_secret)
            wh_resp = await client.post(
                "/api/payments/webhooks/stripe",
                content=evt_body,
                headers={"Stripe-Signature": sig, "Content-Type": "application/json"},
            )
            assert wh_resp.status_code == 200
            assert wh_resp.json()["payment_status"] == "paid"
            assert fake_orders.orders[order_id].status == "PAID"

            # 6. GET /api/payments/{id} reflects PAID + order_synced
            status_resp = await client.get(
                f"/api/payments/{p2['id']}",
                headers={"Authorization": f"Bearer {valid_token}"},
            )
            assert status_resp.status_code == 200
            assert status_resp.json()["status"] == "PAID"
            assert status_resp.json()["order_synced"] is True

            # 7. Double-payment prevention: trying to pay same order again returns 409 Conflict
            dup_resp = await client.post(
                "/api/payments",
                headers={"Authorization": f"Bearer {valid_token}"},
                json={"order_id": order_id, "method": "BAKONG"},
            )
            assert dup_resp.status_code == 409

            # 8. Bakong PAID also syncs Order Service
            order_id_2 = str(uuid.uuid4())
            fake_orders.put_order(order_id_2, total=Decimal("0.01"), status="PENDING")
            r_bk = await client.post(
                "/api/payments",
                headers={"Authorization": f"Bearer {valid_token}"},
                json={"order_id": order_id_2, "method": "BAKONG", "currency": "USD"},
            )
            assert r_bk.status_code == 201
            p_bk = r_bk.json()
            fake_bakong.paid_md5s[p_bk["khqr_md5"]] = {
                "hash": "abc1234567890def",
                "fromAccountId": "buyer@aba",
                "toAccountId": "merchant@aclb",
                "currency": "USD",
                "amount": 0.01,
                "acknowledgedDateMs": int(time.time() * 1000),
            }
            check_bk = await client.get(
                f"/api/payments/{p_bk['id']}?refresh=true&force=true",
                headers={"Authorization": f"Bearer {valid_token}"},
            )
            assert check_bk.status_code == 200
            assert check_bk.json()["status"] == "PAID"
            assert check_bk.json()["order_synced"] is True
            assert fake_orders.orders[order_id_2].status == "PAID"

            # 9. Expired payment status check
            order_id_3 = str(uuid.uuid4())
            fake_orders.put_order(order_id_3, total=Decimal("5.00"), status="PENDING")
            r_exp = await client.post(
                "/api/payments",
                headers={"Authorization": f"Bearer {valid_token}"},
                json={"order_id": order_id_3, "method": "BAKONG", "currency": "USD"},
            )
            p_exp_id = uuid.UUID(r_exp.json()["id"])
            with SessionMaker() as session:
                row = session.get(Payment, p_exp_id)
                row.expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
                session.commit()

            exp_check = await client.get(
                f"/api/payments/{p_exp_id}?refresh=false",
                headers={"Authorization": f"Bearer {valid_token}"},
            )
            assert exp_check.status_code == 200
            assert exp_check.json()["status"] == "EXPIRED"
    finally:
        app.dependency_overrides.clear()
        engine.dispose()

"""Integration tests for PaymentService verification, quota cooldown, MD5-list batching, and FastAPI routes."""

from decimal import Decimal
from typing import Any

import httpx
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.clients.bakong_client import BakongClient
from app.database import Base, get_db
from app.main import app
from app.models.payment import PaymentStatus
from app.routers import bakong as bakong_router_module
from app.schemas.bakong import BakongCurrency, BakongPaymentCreateRequest
from app.services import payment_service as payment_service_module
from app.services.payment_service import PaymentService


class _AsyncSessionAdapter:
    """Lightweight async wrapper over an in-memory SQLAlchemy Session for fast isolated tests."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def add(self, instance: Any) -> None:
        self._session.add(instance)

    async def execute(self, statement: Any):
        return self._session.execute(statement)

    async def commit(self) -> None:
        self._session.commit()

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


def _mock_bakong(handler, *, daily_limit: int = 100) -> BakongClient:
    client = BakongClient(
        base_url="https://api-bakong.nbc.gov.kh",
        token="test-token",
        email="dev@example.com",
        daily_limit=daily_limit,
    )
    client._client = httpx.AsyncClient(
        base_url="https://api-bakong.nbc.gov.kh",
        transport=httpx.MockTransport(handler),
    )
    return client


@pytest.mark.asyncio
async def test_md5_check_verifies_account_currency_and_amount_before_paid(async_db):
    responses = [
        # 1. Wrong receiver account -> must stay PENDING
        {
            "responseCode": 0,
            "data": {
                "hash": "hash_wrong_account",
                "fromAccountId": "buyer@aba",
                "toAccountId": "attacker@aba",
                "currency": "USD",
                "amount": 0.01,
            },
        },
        # 2. Wrong currency -> must stay PENDING
        {
            "responseCode": 0,
            "data": {
                "hash": "hash_wrong_currency",
                "fromAccountId": "buyer@aba",
                "toAccountId": "merchant@aclb",
                "currency": "KHR",
                "amount": 0.01,
            },
        },
        # 3. Wrong amount (even subtle 0.014 vs 0.01) -> must stay PENDING
        {
            "responseCode": 0,
            "data": {
                "hash": "hash_wrong_amount",
                "fromAccountId": "buyer@aba",
                "toAccountId": "merchant@aclb",
                "currency": "USD",
                "amount": 0.014,
            },
        },
        # 4. Exact match -> becomes PAID
        {
            "responseCode": 0,
            "data": {
                "hash": "abcdef1234567890abcdef1234567890",
                "fromAccountId": "buyer@aba",
                "toAccountId": "merchant@aclb",
                "currency": "USD",
                "amount": 0.01,
                "acknowledgedDateMs": 1766700000000,
            },
        },
    ]
    call_idx = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal call_idx
        payload = responses[call_idx]
        call_idx += 1
        return httpx.Response(200, json=payload)

    bakong = _mock_bakong(handler)
    service = PaymentService(bakong=bakong)
    try:
        created = await service.create_bakong_payment(
            async_db,
            BakongPaymentCreateRequest(
                order_id="ORD-100",
                bakong_account_id="merchant@aclb",
                merchant_name="Test Shop",
                amount=Decimal("0.01"),
                currency=BakongCurrency.USD,
                bill_number="INV-100",
            ),
        )
        assert created.payment.status == PaymentStatus.PENDING

        # 1. Wrong account
        r1 = await service.check_bakong_payment_by_md5(async_db, created.khqr_md5, force=True)
        assert r1.verification is not None
        assert r1.verification.verified is False
        assert r1.verification.account_matched is False
        assert r1.payment is not None and r1.payment.status == PaymentStatus.PENDING

        # Cooldown check: without force=True, immediate re-poll returns cached without calling Bakong
        cached = await service.check_bakong_payment_by_md5(async_db, created.khqr_md5, force=False)
        assert cached.cached is True
        assert call_idx == 1

        # 2. Wrong currency
        r2 = await service.check_bakong_payment_by_md5(async_db, created.khqr_md5, force=True)
        assert r2.verification is not None and r2.verification.currency_matched is False
        assert r2.payment is not None and r2.payment.status == PaymentStatus.PENDING

        # 3. Wrong amount
        r3 = await service.check_bakong_payment_by_md5(async_db, created.khqr_md5, force=True)
        assert r3.verification is not None and r3.verification.amount_matched is False
        assert r3.payment is not None and r3.payment.status == PaymentStatus.PENDING

        # 4. Exact match -> PAID
        r4 = await service.check_bakong_payment_by_md5(async_db, created.khqr_md5, force=True)
        assert r4.verification is not None and r4.verification.verified is True
        assert r4.payment is not None
        assert r4.payment.status == PaymentStatus.PAID
        assert r4.payment.transaction_ref == "abcdef1234567890abcdef1234567890"
        assert r4.payment.bakong_short_hash == "abcdef12"

        # 5. Once PAID, non-forced check returns cached without spending Bakong quota
        r5 = await service.check_bakong_payment_by_md5(async_db, created.khqr_md5, force=False)
        assert r5.cached is True
        assert call_idx == 4
    finally:
        await bakong.close()


@pytest.mark.asyncio
async def test_batch_sync_pending_uses_single_md5_list_request(async_db):
    api_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal api_calls
        api_calls += 1
        assert request.url.path == "/v1/check_transaction_by_md5_list"
        import json

        md5s = json.loads(request.content.decode("utf-8"))
        assert len(md5s) == 2
        return httpx.Response(
            200,
            json={
                "responseCode": 0,
                "data": [
                    {
                        "md5": md5s[0],
                        "status": "SUCCESS",
                        "data": {
                            "hash": "tx_hash_batch_1",
                            "fromAccountId": "cust@aba",
                            "toAccountId": "merchant@aclb",
                            "currency": "USD",
                            "amount": 1.25,
                        },
                    },
                    {
                        "md5": md5s[1],
                        "status": "NOT_FOUND",
                        "data": None,
                    },
                ],
            },
        )

    bakong = _mock_bakong(handler)
    service = PaymentService(bakong=bakong)
    try:
        p1 = await service.create_bakong_payment(
            async_db,
            BakongPaymentCreateRequest(
                order_id="ORD-BATCH-1",
                bakong_account_id="merchant@aclb",
                merchant_name="Test Shop",
                amount=Decimal("1.25"),
                currency=BakongCurrency.USD,
            ),
        )
        p2 = await service.create_bakong_payment(
            async_db,
            BakongPaymentCreateRequest(
                order_id="ORD-BATCH-2",
                bakong_account_id="merchant@aclb",
                merchant_name="Test Shop",
                amount=Decimal("2.50"),
                currency=BakongCurrency.USD,
            ),
        )

        sync = await service.check_all_pending_bakong_payments(async_db)
        assert api_calls == 1
        assert sync.daily_requests_used == 1
        statuses = {p.khqr_md5: p.status for p in sync.updated_payments}
        assert statuses[p1.khqr_md5] == PaymentStatus.PAID
        assert statuses[p2.khqr_md5] == PaymentStatus.PENDING
    finally:
        await bakong.close()


@pytest.mark.asyncio
async def test_fastapi_endpoints_and_secret_safety(async_db, monkeypatch):
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"responseCode": 0, "data": {"accountId": "merchant@aclb"}})

    mock_client = _mock_bakong(handler)
    mock_service = PaymentService(bakong=mock_client)

    monkeypatch.setattr(bakong_router_module, "bakong_client", mock_client)
    monkeypatch.setattr(bakong_router_module, "payment_service", mock_service)
    monkeypatch.setattr(payment_service_module, "payment_service", mock_service)

    async def override_get_db():
        yield async_db

    app.dependency_overrides[get_db] = override_get_db
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
            # Health check
            health = await http.get("/health")
            assert health.status_code == 200
            assert health.json()["status"] == "ok"

            # Create KHQR payment -> 201 Created
            create_res = await http.post(
                "/api/bakong/khqr",
                json={
                    "order_id": "ORD-API-1",
                    "bakong_account_id": "merchant@aclb",
                    "merchant_name": "FastAPI Shop",
                    "amount": "0.01",
                    "currency": "USD",
                    "bill_number": "INV-API-1",
                    "expires_in_minutes": 15,
                },
            )
            assert create_res.status_code == 201
            body = create_res.json()
            md5 = body["khqr_md5"]
            assert len(md5) == 32
            assert body["qr_image_base64"]

            # QR PNG endpoint
            img_res = await http.get(f"/api/bakong/khqr/{md5}/image")
            assert img_res.status_code == 200
            assert img_res.headers["content-type"] == "image/png"
            assert img_res.content.startswith(b"\x89PNG\r\n\x1a\n")

            # Decode endpoint
            dec_res = await http.post(
                "/api/bakong/khqr/decode",
                json={"qr": body["khqr_string"]},
            )
            assert dec_res.status_code == 200
            assert dec_res.json()["valid_crc"] is True
            assert dec_res.json()["md5"] == md5

            # Validation error (3 decimal places for USD) -> 422
            bad_amount = await http.post(
                "/api/bakong/khqr",
                json={
                    "order_id": "ORD-BAD",
                    "bakong_account_id": "merchant@aclb",
                    "merchant_name": "FastAPI Shop",
                    "amount": "0.005",
                    "currency": "USD",
                },
            )
            assert bad_amount.status_code == 422

            # Stripe public config never exposes secret key
            stripe_cfg = await http.get("/api/stripe/config")
            assert stripe_cfg.status_code == 200
            assert "secret" not in stripe_cfg.text.lower()
    finally:
        app.dependency_overrides.clear()
        await mock_client.close()

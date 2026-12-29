"""FastAPI Payment Service entrypoint."""

from contextlib import asynccontextmanager
from typing import Optional

from fastapi import Depends, FastAPI, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients.bakong_client import (
    BakongAPIError,
    BakongAuthError,
    BakongRateLimitError,
    bakong_client,
)
from app.clients.order_client import OrderServiceError, order_client
from app.clients.stripe_client import StripeClientError
from app.config import settings
from app.database import dispose_engines, get_db, init_db
from app.models.payment import PaymentMethod, PaymentStatus
from app.routers.api_payments import router as api_payments_router
from app.routers.bakong import router as bakong_router
from app.routers.stripe import router as stripe_router
from app.schemas.payment import ErrorResponse, PaymentListResponse, PaymentResponse
from app.services.payment_service import payment_service


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize database schema on startup and cleanly release resources on shutdown."""
    await init_db()
    try:
        yield
    finally:
        await bakong_client.close()
        await order_client.close()
        await dispose_engines()


OPENAPI_TAGS = [
    {
        "name": "Checkout Payments",
        "description": (
            "Start here for storefront checkout. Requires an IAM Bearer JWT (`Authorization: Bearer <token>`). "
            "The backend fetches the real order total from Order Service so the frontend never sends an amount."
        ),
    },
    {
        "name": "Stripe Checkout Helpers",
        "description": (
            "Supporting Stripe endpoints for fetching the publishable key (`pk_test_...`), "
            "checking confirmation on the return page, and previewing all 4 Stripe Checkout UI modes."
        ),
    },
    {
        "name": "Payment History",
        "description": "Read stored payment records from PostgreSQL (filter by `order_id`, `method`, or `status`).",
    },
    {
        "name": "Webhooks (Server Only)",
        "description": (
            "Incoming server-to-server callbacks from Stripe (or `stripe listen` locally). "
            "Uses `Stripe-Signature` verification instead of a user JWT — do not call from the frontend."
        ),
    },
    {
        "name": "Bakong KHQR Tools",
        "description": "Standalone Bakong KHQR generator, PNG renderer, CRC-16 decoder, and daily 100-request quota check.",
    },
    {
        "name": "Bakong Open API (Admin & Debug)",
        "description": (
            "Direct proxy endpoints for all 10 NBC Bakong Open API operations "
            "(token renewal, account verification, banking deeplinks, and transaction lookups)."
        ),
    },
    {
        "name": "System Health",
        "description": "Service liveness check for Docker and local monitoring.",
    },
]

app = FastAPI(
    title="KhmerPay Payment API",
    version="1.0.0",
    description=(
        "Payment API for **Bakong KHQR** and **Stripe Checkout**, connected to Spring Boot IAM & Order Services.\n\n"
        "### Frontend Checkout Quickstart\n"
        "1. Sign in via IAM (`:9000`) to get a Bearer JWT and place an order in Order Service (`:9292`).\n"
        "2. Call **`POST /api/payments`** with `order_id` and `method` (`BAKONG` or `STRIPE`) — never send an amount.\n"
        "3. Poll **`GET /api/payments/{payment_id}`** (or wait on `/payment/return` for Stripe webhook confirmation) until `status` is `PAID`."
    ),
    openapi_tags=OPENAPI_TAGS,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ==============================================================================
# Global Exception Handlers
# ==============================================================================


@app.exception_handler(BakongRateLimitError)
async def bakong_rate_limit_handler(_request: Request, exc: BakongRateLimitError) -> JSONResponse:
    body = ErrorResponse(detail=exc.message, error_code=exc.error_code)
    return JSONResponse(status_code=exc.status_code, content=body.model_dump())


@app.exception_handler(BakongAuthError)
async def bakong_auth_error_handler(_request: Request, exc: BakongAuthError) -> JSONResponse:
    body = ErrorResponse(
        detail=exc.message,
        error_code=exc.error_code,
        provider_payload=exc.payload,
    )
    return JSONResponse(status_code=exc.status_code, content=body.model_dump())


@app.exception_handler(BakongAPIError)
async def bakong_api_error_handler(_request: Request, exc: BakongAPIError) -> JSONResponse:
    body = ErrorResponse(
        detail=exc.message,
        error_code=exc.error_code,
        provider_payload=exc.payload,
    )
    return JSONResponse(status_code=exc.status_code, content=body.model_dump())


@app.exception_handler(StripeClientError)
async def stripe_error_handler(_request: Request, exc: StripeClientError) -> JSONResponse:
    body = ErrorResponse(detail=exc.message, error_code=exc.error_code)
    return JSONResponse(status_code=exc.status_code, content=body.model_dump())


@app.exception_handler(OrderServiceError)
async def order_service_error_handler(_request: Request, exc: OrderServiceError) -> JSONResponse:
    body = ErrorResponse(detail=exc.message, error_code=exc.error_code)
    return JSONResponse(status_code=exc.status_code, content=body.model_dump())


# ==============================================================================
# Routers
# ==============================================================================

app.include_router(api_payments_router)
app.include_router(bakong_router)
app.include_router(stripe_router)


# ==============================================================================
# Health & Unified Payment Lookup Endpoints
# ==============================================================================


class HealthResponse(BaseModel):
    status: str
    service: str
    environment: str


@app.get(
    "/health",
    response_model=HealthResponse,
    tags=["System Health"],
    summary="Health check",
)
async def health_check() -> HealthResponse:
    """Confirm the Payment Service API is up and responding."""
    return HealthResponse(
        status="ok",
        service=settings.app_name,
        environment=settings.app_env,
    )


@app.get(
    "/api/payments",
    response_model=PaymentListResponse,
    tags=["Payment History"],
    summary="List payment history",
)
async def list_all_payments(
    method: Optional[PaymentMethod] = Query(default=None, description="Filter by `bakong_khqr` or `stripe`."),
    payment_status: Optional[PaymentStatus] = Query(default=None, alias="status", description="Filter by payment status."),
    order_id: Optional[str] = Query(default=None, description="Filter by Spring Boot Order ID."),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
) -> PaymentListResponse:
    """Return stored Bakong and Stripe payment transactions from PostgreSQL."""
    total, items = await payment_service.list_payments(
        db,
        method=method,
        status=payment_status,
        order_id=order_id,
        limit=limit,
        offset=offset,
    )
    return PaymentListResponse(
        total=total,
        items=[PaymentResponse.model_validate(item) for item in items],
    )

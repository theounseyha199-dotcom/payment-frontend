"""FastAPI router for Stripe Checkout UI modes (embedded_page, form, elements, hosted_page) and session status."""

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients.stripe_client import stripe_client
from app.config import settings
from app.database import get_db
from app.schemas.stripe import (
    StripeCheckoutSessionCreateRequest,
    StripeCheckoutSessionCreateResponse,
    StripeConfigPublicResponse,
    StripeSessionStatusResponse,
    StripeUIMode,
)
from app.services.stripe_service import stripe_payment_service

router = APIRouter(prefix="/api/stripe", tags=["Stripe Checkout Helpers"])


@router.get(
    "/config",
    response_model=StripeConfigPublicResponse,
    summary="Get Stripe publishable key & supported UI modes",
)
async def get_stripe_public_config() -> StripeConfigPublicResponse:
    """Safe endpoint for frontend checkout; secret keys are never returned."""
    return StripeConfigPublicResponse(
        configured=stripe_client.is_configured,
        publishable_key=settings.stripe_publishable_key,
        default_currency=settings.stripe_default_currency,
        supported_ui_modes=[mode.value for mode in StripeUIMode],
    )


@router.post(
    "/checkout-sessions",
    response_model=StripeCheckoutSessionCreateResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create standalone Stripe demo session",
)
async def create_stripe_checkout_session(
    payload: StripeCheckoutSessionCreateRequest,
    db: AsyncSession = Depends(get_db),
) -> StripeCheckoutSessionCreateResponse:
    """Create a Checkout Session in the requested UI mode and store a PENDING payment in PostgreSQL."""
    try:
        return await stripe_payment_service.create_checkout_session(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.get(
    "/sessions/{session_id}/status",
    response_model=StripeSessionStatusResponse,
    summary="Check Stripe return session status",
)
async def get_stripe_session_status(
    session_id: str,
    include_stripe_snapshot: bool = Query(
        default=False,
        description="Optionally include live Stripe session status (read-only; never marks DB paid).",
    ),
    db: AsyncSession = Depends(get_db),
) -> StripeSessionStatusResponse:
    result = await stripe_payment_service.get_session_status(
        db,
        session_id,
        include_stripe_snapshot=include_stripe_snapshot,
    )
    if result is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Stripe payment for session '{session_id}' not found.",
        )
    return result

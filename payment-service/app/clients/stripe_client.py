"""Isolated Stripe API client (separate from BakongClient) using the official Stripe Python SDK."""

import asyncio
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Optional

import stripe

from app.config import settings

# Currencies where Stripe expects integer major units (no * 100 multiplier)
ZERO_DECIMAL_CURRENCIES = {
    "BIF",
    "CLP",
    "DJF",
    "GNF",
    "JPY",
    "KMF",
    "KRW",
    "MGA",
    "PYG",
    "RWF",
    "UGX",
    "VND",
    "VUV",
    "XAF",
    "XOF",
    "XPF",
}


class StripeClientError(Exception):
    """Raised when a Stripe API or webhook verification operation fails."""

    def __init__(
        self,
        message: str,
        status_code: int = 502,
        error_code: Optional[str] = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.error_code = error_code or "stripe_error"


def _stripe_to_dict(obj: Any) -> dict[str, Any]:
    """Recursively convert Stripe SDK v17 StripeObject instances into plain Python dicts."""
    if hasattr(obj, "to_dict"):
        obj = obj.to_dict()
    if isinstance(obj, dict):
        return {k: _stripe_to_dict(v) if hasattr(v, "to_dict") or isinstance(v, dict) else v for k, v in obj.items()}
    return dict(obj)


def to_stripe_minor_units(amount: Decimal, currency: str) -> int:
    """Convert a major-unit Decimal amount into Stripe integer minor units (e.g. 12.50 USD -> 1250)."""
    curr = currency.strip().upper()
    if curr in ZERO_DECIMAL_CURRENCIES:
        return int(amount.quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    return int((amount * Decimal("100")).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


class StripeClient:
    """
    Dedicated Stripe client decoupled from BakongClient.

    Supports all 4 Stripe Checkout UI modes:
    - hosted_page
    - embedded_page
    - form
    - elements

    Secret keys and webhook secrets stay strictly server-side in environment variables.
    """

    def __init__(
        self,
        secret_key: Optional[str] = None,
        webhook_secret: Optional[str] = None,
    ) -> None:
        self._secret_key = secret_key if secret_key is not None else settings.stripe_secret_key
        self._webhook_secret = (
            webhook_secret if webhook_secret is not None else settings.stripe_webhook_secret
        )

    @property
    def is_configured(self) -> bool:
        return bool(self._secret_key)

    @property
    def webhook_configured(self) -> bool:
        return bool(self._webhook_secret)

    def _get_sdk_client(self) -> stripe.StripeClient:
        if not self._secret_key:
            raise StripeClientError(
                "STRIPE_SECRET_KEY is not configured on the server.",
                status_code=503,
                error_code="stripe_not_configured",
            )
        return stripe.StripeClient(self._secret_key)

    async def create_checkout_session(
        self,
        *,
        order_id: str,
        ui_mode: str,
        currency: str,
        line_items: list[dict[str, Any]],
        customer_email: Optional[str] = None,
        return_url: Optional[str] = None,
        success_url: Optional[str] = None,
        cancel_url: Optional[str] = None,
        metadata: Optional[dict[str, str]] = None,
    ) -> dict[str, Any]:
        """Create a Stripe Checkout Session in the requested UI mode."""
        sdk = self._get_sdk_client()
        curr = currency.strip().lower()
        merged_metadata = {"order_id": order_id, "ui_mode": ui_mode, **(metadata or {})}

        params: dict[str, Any] = {
            "mode": "payment",
            "ui_mode": ui_mode,
            "managed_payments": {"enabled": False},
            "line_items": line_items,
            "client_reference_id": order_id,
            "metadata": merged_metadata,
            "payment_intent_data": {
                "metadata": merged_metadata,
            },
        }
        if customer_email:
            params["customer_email"] = customer_email

        if ui_mode == "hosted_page":
            params["success_url"] = success_url or settings.stripe_success_url
            params["cancel_url"] = cancel_url or settings.stripe_cancel_url
        else:
            # embedded_page, form, and elements all use return_url with {CHECKOUT_SESSION_ID}
            params["return_url"] = return_url or settings.stripe_return_url

        # Keep currency consistent when caller built line_items without explicit currency
        for item in params["line_items"]:
            price_data = item.get("price_data")
            if isinstance(price_data, dict) and not price_data.get("currency"):
                price_data["currency"] = curr

        def _create() -> dict[str, Any]:
            session = sdk.v1.checkout.sessions.create(params=params)  # type: ignore[arg-type]
            return _stripe_to_dict(session)

        try:
            return await asyncio.to_thread(_create)
        except stripe.StripeError as exc:
            status_code = getattr(exc, "http_status", None) or 502
            message = getattr(exc, "user_message", None) or str(exc)
            raise StripeClientError(
                message=f"Stripe Checkout Session creation failed: {message}",
                status_code=status_code if 400 <= status_code < 600 else 502,
                error_code=getattr(exc, "code", None) or "stripe_api_error",
            ) from exc

    async def retrieve_checkout_session(self, session_id: str) -> dict[str, Any]:
        """Retrieve a Checkout Session from Stripe for read-only diagnostics."""
        sdk = self._get_sdk_client()

        def _retrieve() -> dict[str, Any]:
            session = sdk.v1.checkout.sessions.retrieve(session_id)
            return _stripe_to_dict(session)

        try:
            return await asyncio.to_thread(_retrieve)
        except stripe.StripeError as exc:
            status_code = getattr(exc, "http_status", None) or 502
            message = getattr(exc, "user_message", None) or str(exc)
            raise StripeClientError(
                message=f"Stripe Checkout Session lookup failed: {message}",
                status_code=status_code if 400 <= status_code < 600 else 502,
                error_code=getattr(exc, "code", None) or "stripe_api_error",
            ) from exc

    def construct_webhook_event(self, payload: bytes, sig_header: Optional[str]) -> dict[str, Any]:
        """
        Verify Stripe-Signature HMAC header and parse the webhook event.

        Raises StripeClientError(400) when the signature is missing or invalid.
        """
        if not self._webhook_secret:
            raise StripeClientError(
                "STRIPE_WEBHOOK_SECRET is not configured on the server.",
                status_code=503,
                error_code="stripe_webhook_not_configured",
            )
        if not sig_header:
            raise StripeClientError(
                "Missing Stripe-Signature header.",
                status_code=400,
                error_code="missing_stripe_signature",
            )
        try:
            event = stripe.Webhook.construct_event(
                payload=payload,
                sig_header=sig_header,
                secret=self._webhook_secret,
            )
            return _stripe_to_dict(event)
        except ValueError as exc:
            raise StripeClientError(
                message=f"Invalid Stripe webhook payload: {exc}",
                status_code=400,
                error_code="invalid_webhook_payload",
            ) from exc
        except stripe.SignatureVerificationError as exc:
            raise StripeClientError(
                message=f"Invalid Stripe webhook signature: {exc}",
                status_code=400,
                error_code="invalid_webhook_signature",
            ) from exc


stripe_client = StripeClient()

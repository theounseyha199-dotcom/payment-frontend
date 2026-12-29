"""Async HTTP client for Spring Boot Order Service (authoritative totals & paid-order updates)."""

import asyncio
import logging
import time
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Optional

import httpx

from app.config import settings

logger = logging.getLogger(__name__)


class OrderServiceError(Exception):
    """Raised when calling the Spring Boot Order Service fails."""

    def __init__(
        self,
        message: str,
        status_code: int = 502,
        error_code: str = "order_service_error",
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.error_code = error_code


@dataclass(frozen=True)
class OrderItemSnapshot:
    product_id: str
    quantity: int
    unit_price: Decimal
    subtotal: Decimal


@dataclass(frozen=True)
class OrderSnapshot:
    order_id: str
    customer_id: Optional[str]
    business_id: Optional[str]
    delivery_address: Optional[str]
    total: Decimal
    status: str
    payment_id: Optional[str]
    items: tuple[OrderItemSnapshot, ...]


class OrderServiceClient:
    """
    Communicates with the existing Spring Boot Order Service:
    - Reads authoritative order total & status (GET /api/orders/{orderId})
    - Marks an order as PAID after payment verification (PATCH /api/orders/{orderId}/pay)
    - Obtains an IAM client_credentials token automatically for async webhook callbacks
    """

    def __init__(
        self,
        *,
        base_url: Optional[str] = None,
        timeout: Optional[float] = None,
        token_url: Optional[str] = None,
        client_id: Optional[str] = None,
        client_secret: Optional[str] = None,
        scope: Optional[str] = None,
    ) -> None:
        self.base_url = (base_url or settings.order_service_base_url).rstrip("/")
        self.timeout = timeout or settings.order_service_timeout_seconds
        self.token_url = token_url or settings.iam_token_url
        self.client_id = client_id or settings.iam_service_client_id
        self.client_secret = client_secret or settings.iam_service_client_secret
        self.scope = scope or settings.iam_service_scope

        self._client: Optional[httpx.AsyncClient] = None
        self._service_token: Optional[str] = None
        self._service_token_expires_at: float = 0.0
        self._token_lock = asyncio.Lock()

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                base_url=self.base_url,
                timeout=httpx.Timeout(self.timeout),
                headers={"Accept": "application/json", "Content-Type": "application/json"},
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
            self._client = None

    async def _get_service_token(self, *, force_refresh: bool = False) -> str:
        now = time.monotonic()
        if not force_refresh and self._service_token and now < self._service_token_expires_at:
            return self._service_token

        async with self._token_lock:
            now = time.monotonic()
            if not force_refresh and self._service_token and now < self._service_token_expires_at:
                return self._service_token

            if not self.client_id or not self.client_secret:
                raise OrderServiceError(
                    "IAM_SERVICE_CLIENT_ID and IAM_SERVICE_CLIENT_SECRET must be set for webhook-to-order updates.",
                    status_code=503,
                    error_code="iam_service_credentials_missing",
                )

            try:
                async with httpx.AsyncClient(timeout=httpx.Timeout(self.timeout)) as token_client:
                    resp = await token_client.post(
                        self.token_url,
                        auth=(self.client_id, self.client_secret),
                        data={
                            "grant_type": "client_credentials",
                            "scope": self.scope,
                        },
                        headers={"Content-Type": "application/x-www-form-urlencoded"},
                    )
            except httpx.HTTPError as exc:
                raise OrderServiceError(
                    f"Failed to obtain service access token from IAM ({self.token_url}): {exc}",
                    status_code=503,
                    error_code="iam_token_error",
                ) from exc

            if resp.status_code != 200:
                raise OrderServiceError(
                    f"IAM token endpoint rejected service credentials (HTTP {resp.status_code}).",
                    status_code=503,
                    error_code="iam_token_rejected",
                )

            body = resp.json()
            access_token = body.get("access_token")
            expires_in = int(body.get("expires_in") or 300)
            if not access_token:
                raise OrderServiceError(
                    "IAM token endpoint did not return an access_token.",
                    status_code=503,
                    error_code="iam_token_empty",
                )
            self._service_token = str(access_token)
            self._service_token_expires_at = time.monotonic() + max(30, expires_in - 30)
            return self._service_token

    async def get_order(self, order_id: str, bearer_token: str) -> OrderSnapshot:
        """Fetch authoritative order details & total from Spring Boot Order Service."""
        client = await self._get_client()
        try:
            resp = await client.get(
                f"/api/orders/{order_id}",
                headers={"Authorization": f"Bearer {bearer_token}"},
            )
        except httpx.TimeoutException as exc:
            raise OrderServiceError(
                f"Order Service timed out fetching order '{order_id}'.",
                status_code=504,
                error_code="order_service_timeout",
            ) from exc
        except httpx.HTTPError as exc:
            raise OrderServiceError(
                f"Could not reach Order Service at {self.base_url}: {exc}",
                status_code=503,
                error_code="order_service_unavailable",
            ) from exc

        if resp.status_code == 404:
            raise OrderServiceError(
                f"Order '{order_id}' not found in Order Service.",
                status_code=404,
                error_code="order_not_found",
            )
        if resp.status_code in (401, 403):
            raise OrderServiceError(
                f"Order Service rejected authorization for order '{order_id}' (HTTP {resp.status_code}).",
                status_code=resp.status_code,
                error_code="order_service_unauthorized",
            )
        if resp.status_code >= 400:
            raise OrderServiceError(
                f"Order Service returned HTTP {resp.status_code} for order '{order_id}'.",
                status_code=resp.status_code if 400 <= resp.status_code < 500 else 502,
                error_code="order_service_error",
            )

        data: dict[str, Any] = resp.json()
        raw_items = data.get("items") or []
        items: list[OrderItemSnapshot] = []
        for item in raw_items:
            if not isinstance(item, dict):
                continue
            qty = int(item.get("quantity") or 1)
            unit_price = Decimal(str(item.get("unitPrice") or "0.00"))
            subtotal = Decimal(str(item.get("subtotal") or (unit_price * qty)))
            items.append(
                OrderItemSnapshot(
                    product_id=str(item.get("productId") or ""),
                    quantity=qty,
                    unit_price=unit_price,
                    subtotal=subtotal,
                )
            )

        return OrderSnapshot(
            order_id=str(data.get("orderId") or order_id),
            customer_id=str(data["customerId"]) if data.get("customerId") else None,
            business_id=str(data["businessId"]) if data.get("businessId") else None,
            delivery_address=data.get("deliveryAddress"),
            total=Decimal(str(data["total"])),
            status=str(data.get("status") or "PENDING").upper(),
            payment_id=data.get("paymentId"),
            items=tuple(items),
        )

    async def mark_order_paid(
        self,
        order_id: str,
        *,
        payment_id: str,
        transaction_ref: Optional[str] = None,
        bearer_token: Optional[str] = None,
    ) -> bool:
        """
        Notify Spring Boot Order Service that the order is PAID.

        Uses the caller's Bearer token when available, otherwise fetches an IAM
        client_credentials service token (needed for asynchronous Stripe webhooks).
        Returns True if the order is now PAID, False if the order was not found or unreachable.
        """
        token = bearer_token
        used_service_token = False
        if not token:
            try:
                token = await self._get_service_token()
                used_service_token = True
            except OrderServiceError as exc:
                logger.warning("Could not obtain IAM service token to mark order %s paid: %s", order_id, exc.message)
                return False

        client = await self._get_client()
        payload = {
            "paymentId": payment_id,
            "transactionRef": transaction_ref or payment_id,
        }

        async def _send(active_token: str) -> httpx.Response:
            return await client.patch(
                f"/api/orders/{order_id}/pay",
                json=payload,
                headers={"Authorization": f"Bearer {active_token}"},
            )

        try:
            resp = await _send(token)
            if resp.status_code == 401 and used_service_token:
                fresh = await self._get_service_token(force_refresh=True)
                resp = await _send(fresh)
        except httpx.HTTPError as exc:
            logger.warning("Failed to update Order Service for order %s: %s", order_id, exc)
            return False

        if resp.status_code in (200, 204):
            logger.info("Marked order %s as PAID in Order Service (payment %s)", order_id, payment_id)
            return True

        if resp.status_code == 409:
            logger.info("Order %s already marked PAID in Order Service (409)", order_id)
            return True

        logger.warning(
            "Order Service returned HTTP %s when marking order %s PAID: %s",
            resp.status_code,
            order_id,
            resp.text[:300],
        )
        return False


order_client = OrderServiceClient()

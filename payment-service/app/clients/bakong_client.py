"""Async httpx client for all 10 NBC Bakong Open APIs with 401 auto-renewal and 100 req/day quota tracking."""

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import httpx

from app.config import settings

logger = logging.getLogger(__name__)

CAMBODIA_TZ = timezone(timedelta(hours=7))


class BakongAPIError(Exception):
    """Raised when the Bakong Open API returns an HTTP or network error."""

    def __init__(
        self,
        message: str,
        status_code: int = 502,
        error_code: Optional[str] = None,
        payload: Optional[Any] = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.error_code = error_code
        self.payload = payload


class BakongAuthError(BakongAPIError):
    """Raised when Bakong Bearer authentication or token renewal fails."""

    def __init__(self, message: str, payload: Optional[Any] = None) -> None:
        super().__init__(
            message=message,
            status_code=401,
            error_code="bakong_unauthorized",
            payload=payload,
        )


class BakongRateLimitError(BakongAPIError):
    """Raised when the local Bakong daily request budget (100 req/day) is exhausted."""

    def __init__(self, message: str) -> None:
        super().__init__(
            message=message,
            status_code=429,
            error_code="bakong_daily_limit_reached",
        )


class BakongClient:
    """
    Async httpx client implementing all 10 Bakong Open API v1 endpoints:

    1.  POST /v1/renew_token
    2.  POST /v1/check_bakong_account
    3.  POST /v1/generate_deeplink_by_qr
    4.  POST /v1/check_transaction_by_md5
    5.  POST /v1/check_transaction_by_md5_list
    6.  POST /v1/check_transaction_by_hash
    7.  POST /v1/check_transaction_by_hash_list
    8.  POST /v1/check_transaction_by_short_hash
    9.  POST /v1/check_transaction_by_instruction_ref
    10. POST /v1/check_transaction_by_external_ref

    Features:
    - Async httpx connection pooling with configurable timeout
    - Automatic Bearer token header injection
    - Automatic 401 token renewal via /v1/renew_token with single retry (concurrency-safe)
    - Daily request counter aligned to Cambodia time (UTC+7) to guard Bakong's 100 req/day quota
    """

    def __init__(
        self,
        base_url: Optional[str] = None,
        token: Optional[str] = None,
        email: Optional[str] = None,
        timeout: Optional[float] = None,
        daily_limit: Optional[int] = None,
    ) -> None:
        self.base_url = (base_url or settings.bakong_base_url).rstrip("/")
        self._token: str = token if token is not None else settings.bakong_token
        self.email: str = email if email is not None else settings.bakong_email
        self.timeout = timeout if timeout is not None else settings.bakong_timeout_seconds
        self.daily_limit = (
            daily_limit if daily_limit is not None else settings.bakong_daily_request_limit
        )
        self._client: Optional[httpx.AsyncClient] = None
        self._refresh_lock = asyncio.Lock()

        # Daily quota tracking (Cambodia UTC+7 calendar day)
        self._quota_date: str = self._today_cambodia()
        self._daily_requests_used: int = 0

    @staticmethod
    def _today_cambodia() -> str:
        return datetime.now(CAMBODIA_TZ).strftime("%Y-%m-%d")

    def _sync_quota_day(self) -> None:
        today = self._today_cambodia()
        if today != self._quota_date:
            self._quota_date = today
            self._daily_requests_used = 0

    def get_quota_status(self) -> dict[str, Any]:
        """Return current daily Bakong API request usage and remaining quota."""
        self._sync_quota_day()
        return {
            "date": self._quota_date,
            "requests_used": self._daily_requests_used,
            "daily_limit": self.daily_limit,
            "requests_remaining": max(0, self.daily_limit - self._daily_requests_used),
            "min_check_interval_seconds": settings.bakong_min_check_interval_seconds,
        }

    def _consume_quota(
        self,
        *,
        count_towards_limit: bool = True,
        enforce_limit: bool = True,
    ) -> None:
        self._sync_quota_day()
        if count_towards_limit and enforce_limit and self._daily_requests_used >= self.daily_limit:
            raise BakongRateLimitError(
                f"Bakong daily request limit ({self.daily_limit} req/day) reached for {self._quota_date}. "
                "Use /transactions/md5-list for batch checks or wait until tomorrow."
            )
        if count_towards_limit:
            self._daily_requests_used += 1

    @property
    def token(self) -> str:
        return self._token

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                base_url=self.base_url,
                timeout=httpx.Timeout(self.timeout),
                headers={
                    "Accept": "application/json",
                    "Content-Type": "application/json",
                },
            )
        return self._client

    async def close(self) -> None:
        """Close the underlying httpx AsyncClient."""
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
            self._client = None

    def _auth_headers(self, token: Optional[str] = None) -> dict[str, str]:
        active = token if token is not None else self._token
        return {"Authorization": f"Bearer {active}"} if active else {}

    @staticmethod
    def _parse_json(response: httpx.Response) -> dict[str, Any]:
        try:
            data = response.json()
            if isinstance(data, dict):
                return data
            return {"data": data}
        except ValueError:
            return {"raw": response.text}

    @staticmethod
    def _is_token_expired_response(status_code: int, payload: dict[str, Any]) -> bool:
        """Check whether Bakong signaled an expired or unauthorized Bearer token."""
        if status_code == 401:
            return True
        error_code = payload.get("errorCode")
        response_code = payload.get("responseCode")
        message = str(payload.get("responseMessage") or "").lower()
        return response_code == 1 and (
            error_code == 6
            or "unauthorized" in message
            or ("token" in message and "expired" in message)
        )

    async def _renew_token_locked(self, failed_token: str) -> str:
        """Renew Bearer token safely under lock so concurrent 401s trigger only one renewal."""
        async with self._refresh_lock:
            # Double-check if another coroutine already refreshed the token
            if self._token and self._token != failed_token:
                return self._token

            if not self.email:
                raise BakongAuthError(
                    "Bakong returned 401 Unauthorized and BAKONG_EMAIL is not configured to renew the token."
                )

            logger.info("Bakong token unauthorized/expired; renewing via /v1/renew_token")
            renewed = await self.renew_token(email=self.email)
            new_token = (renewed.get("data") or {}).get("token")
            if not new_token:
                raise BakongAuthError(
                    "Bakong /v1/renew_token did not return a new token.",
                    payload=renewed,
                )
            return new_token

    async def _post(
        self,
        path: str,
        payload: Any,
        *,
        authenticated: bool = True,
        retry_on_401: bool = True,
        count_towards_limit: bool = True,
    ) -> dict[str, Any]:
        """POST JSON to Bakong Open API with automatic 401 token renewal and single retry."""
        client = await self._get_client()

        if authenticated and not self._token and self.email and retry_on_401:
            await self._renew_token_locked(failed_token="")

        self._consume_quota(count_towards_limit=count_towards_limit)
        used_token = self._token
        headers = self._auth_headers(used_token) if authenticated else {}

        try:
            response = await client.post(path, json=payload, headers=headers)
        except httpx.TimeoutException as exc:
            raise BakongAPIError(
                f"Bakong API timeout on {path} after {self.timeout}s",
                status_code=504,
                error_code="bakong_timeout",
            ) from exc
        except httpx.HTTPError as exc:
            raise BakongAPIError(
                f"Network error calling Bakong API {path}: {exc}",
                status_code=502,
                error_code="bakong_network_error",
            ) from exc

        body = self._parse_json(response)

        # If 401 (or Bakong expired-token response), renew once and retry once
        if (
            authenticated
            and retry_on_401
            and self._is_token_expired_response(response.status_code, body)
        ):
            new_token = await self._renew_token_locked(failed_token=used_token)
            self._consume_quota(count_towards_limit=count_towards_limit, enforce_limit=False)
            try:
                response = await client.post(
                    path,
                    json=payload,
                    headers=self._auth_headers(new_token),
                )
            except httpx.TimeoutException as exc:
                raise BakongAPIError(
                    f"Bakong API timeout retrying {path} after {self.timeout}s",
                    status_code=504,
                    error_code="bakong_timeout",
                ) from exc
            except httpx.HTTPError as exc:
                raise BakongAPIError(
                    f"Network error retrying Bakong API {path}: {exc}",
                    status_code=502,
                    error_code="bakong_network_error",
                ) from exc
            body = self._parse_json(response)

        if response.status_code == 401:
            raise BakongAuthError(
                f"Bakong API returned 401 Unauthorized on {path} after token renewal retry.",
                payload=body,
            )

        if response.status_code == 429:
            raise BakongRateLimitError("Bakong Open API rate limit exceeded (HTTP 429).")

        if response.status_code >= 400:
            raise BakongAPIError(
                f"Bakong API {path} returned HTTP {response.status_code}",
                status_code=response.status_code,
                error_code="bakong_http_error",
                payload=body,
            )

        return body

    # ==========================================================================
    # All 10 Bakong Open API v1 Methods
    # ==========================================================================

    async def renew_token(self, email: Optional[str] = None) -> dict[str, Any]:
        """1. POST /v1/renew_token - Renew Bearer JWT token for registered developer email."""
        target_email = (email or self.email).strip()
        if not target_email:
            raise BakongAuthError("Registered email is required to call /v1/renew_token.")

        result = await self._post(
            "/v1/renew_token",
            {"email": target_email},
            authenticated=False,
            retry_on_401=False,
            count_towards_limit=False,
        )
        new_token = (result.get("data") or {}).get("token")
        if new_token:
            self._token = new_token
        return result

    async def check_bakong_account(self, account_id: str) -> dict[str, Any]:
        """2. POST /v1/check_bakong_account - Verify if a Bakong account ID exists."""
        return await self._post(
            "/v1/check_bakong_account",
            {"accountId": account_id},
        )

    async def generate_deeplink_by_qr(
        self,
        qr: str,
        source_info: Optional[dict[str, str]] = None,
    ) -> dict[str, Any]:
        """3. POST /v1/generate_deeplink_by_qr - Generate Bakong mobile app deeplink from KHQR."""
        body: dict[str, Any] = {"qr": qr}
        if source_info:
            body["sourceInfo"] = source_info
        return await self._post(
            "/v1/generate_deeplink_by_qr",
            body,
            authenticated=bool(self._token or self.email),
        )

    async def check_transaction_by_md5(self, md5: str) -> dict[str, Any]:
        """4. POST /v1/check_transaction_by_md5 - Query transaction status using 32-char KHQR MD5."""
        return await self._post(
            "/v1/check_transaction_by_md5",
            {"md5": md5},
        )

    async def check_transaction_by_md5_list(self, md5_list: list[str]) -> dict[str, Any]:
        """5. POST /v1/check_transaction_by_md5_list - Batch check up to 50 KHQR MD5 hashes in 1 request."""
        if not md5_list or len(md5_list) > 50:
            raise ValueError("md5_list must contain between 1 and 50 MD5 hashes.")
        return await self._post(
            "/v1/check_transaction_by_md5_list",
            md5_list,
        )

    async def check_transaction_by_hash(self, tx_hash: str) -> dict[str, Any]:
        """6. POST /v1/check_transaction_by_hash - Query transaction status using full transaction hash."""
        return await self._post(
            "/v1/check_transaction_by_hash",
            {"hash": tx_hash},
        )

    async def check_transaction_by_hash_list(self, hash_list: list[str]) -> dict[str, Any]:
        """7. POST /v1/check_transaction_by_hash_list - Batch check up to 50 full transaction hashes."""
        if not hash_list or len(hash_list) > 50:
            raise ValueError("hash_list must contain between 1 and 50 transaction hashes.")
        return await self._post(
            "/v1/check_transaction_by_hash_list",
            hash_list,
        )

    async def check_transaction_by_short_hash(
        self,
        short_hash: str,
        amount: int | float,
        currency: str,
    ) -> dict[str, Any]:
        """8. POST /v1/check_transaction_by_short_hash - Query transaction by 8-char short hash, amount, and currency."""
        curr = currency.upper()
        formatted_amount: int | float = int(amount) if curr == "KHR" else float(amount)
        return await self._post(
            "/v1/check_transaction_by_short_hash",
            {
                "hash": short_hash,
                "amount": formatted_amount,
                "currency": curr,
            },
        )

    async def check_transaction_by_instruction_ref(self, instruction_ref: str) -> dict[str, Any]:
        """9. POST /v1/check_transaction_by_instruction_ref - Query transaction by Bakong instructionRef."""
        return await self._post(
            "/v1/check_transaction_by_instruction_ref",
            {"instructionRef": instruction_ref},
        )

    async def check_transaction_by_external_ref(self, external_ref: str) -> dict[str, Any]:
        """10. POST /v1/check_transaction_by_external_ref - Query transaction by externalRef."""
        return await self._post(
            "/v1/check_transaction_by_external_ref",
            {"externalRef": external_ref},
        )


bakong_client = BakongClient()

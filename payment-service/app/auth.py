"""IAM Service RS256 JWT verification using OIDC JWKS."""

import asyncio
import time
from dataclasses import dataclass
from typing import Any, Optional

import httpx
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import InvalidTokenError, PyJWK

from app.config import settings

bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthenticatedUser:
    """Verified IAM access token principal."""

    subject: str
    token: str
    scopes: tuple[str, ...]
    roles: tuple[str, ...]
    claims: dict[str, Any]


class IAMJwtVerifier:
    """Fetches and caches IAM JWKS keys and verifies Bearer access tokens."""

    def __init__(
        self,
        *,
        issuer: Optional[str] = None,
        jwks_url: Optional[str] = None,
        required_audience: Optional[str] = None,
        cache_seconds: Optional[int] = None,
    ) -> None:
        self.issuer = (issuer or settings.iam_issuer).rstrip("/")
        self.jwks_url = jwks_url or settings.iam_jwks_url
        self.required_audience = (
            required_audience if required_audience is not None else settings.iam_required_audience
        )
        self.cache_seconds = cache_seconds or settings.iam_jwks_cache_seconds
        self._keys_by_kid: dict[str, Any] = {}
        self._all_keys: list[Any] = []
        self._fetched_at: float = 0.0
        self._lock = asyncio.Lock()

    def clear_cache(self) -> None:
        self._keys_by_kid.clear()
        self._all_keys.clear()
        self._fetched_at = 0.0

    async def _load_jwks(self, *, force_refresh: bool = False) -> None:
        now = time.monotonic()
        if (
            not force_refresh
            and self._all_keys
            and (now - self._fetched_at) < self.cache_seconds
        ):
            return

        async with self._lock:
            now = time.monotonic()
            if (
                not force_refresh
                and self._all_keys
                and (now - self._fetched_at) < self.cache_seconds
            ):
                return

            try:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    response = await client.get(self.jwks_url)
                    response.raise_for_status()
                    jwks_payload = response.json()
            except httpx.HTTPError as exc:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=f"Unable to fetch IAM JWKS from {self.jwks_url}: {exc}",
                ) from exc

            keys_raw = jwks_payload.get("keys") if isinstance(jwks_payload, dict) else None
            if not isinstance(keys_raw, list) or not keys_raw:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="IAM JWKS endpoint returned no signing keys.",
                )

            by_kid: dict[str, Any] = {}
            all_keys: list[Any] = []
            for jwk_dict in keys_raw:
                if not isinstance(jwk_dict, dict):
                    continue
                key_obj = PyJWK.from_dict(jwk_dict).key
                all_keys.append(key_obj)
                kid = jwk_dict.get("kid")
                if kid:
                    by_kid[str(kid)] = key_obj

            self._keys_by_kid = by_kid
            self._all_keys = all_keys
            self._fetched_at = time.monotonic()

    async def _resolve_key(self, kid: Optional[str]) -> Any:
        await self._load_jwks(force_refresh=False)
        if kid and kid in self._keys_by_kid:
            return self._keys_by_kid[kid]
        # Key rotation fallback: refresh JWKS once
        await self._load_jwks(force_refresh=True)
        if kid and kid in self._keys_by_kid:
            return self._keys_by_kid[kid]
        if len(self._all_keys) == 1:
            return self._all_keys[0]
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unknown JWT signing key ID (kid).",
            headers={"WWW-Authenticate": "Bearer"},
        )

    @staticmethod
    def _extract_scopes(claims: dict[str, Any]) -> tuple[str, ...]:
        raw = claims.get("scope") or claims.get("scp")
        if isinstance(raw, str):
            return tuple(s for s in raw.split() if s)
        if isinstance(raw, list):
            return tuple(str(s) for s in raw if s)
        return ()

    @staticmethod
    def _extract_roles(claims: dict[str, Any]) -> tuple[str, ...]:
        raw = claims.get("roles")
        if isinstance(raw, list):
            return tuple(str(r) for r in raw if r)
        return ()

    async def verify_token(self, token: str) -> AuthenticatedUser:
        """Verify RS256 JWT signature, issuer, expiration, audience, and access-token shape."""
        try:
            header = jwt.get_unverified_header(token)
        except InvalidTokenError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"Malformed JWT header: {exc}",
                headers={"WWW-Authenticate": "Bearer"},
            ) from exc

        alg = str(header.get("alg") or "")
        if not alg.startswith("RS"):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"Unsupported JWT algorithm '{alg}'. Expected RS256.",
                headers={"WWW-Authenticate": "Bearer"},
            )

        key = await self._resolve_key(header.get("kid"))

        try:
            claims = jwt.decode(
                token,
                key=key,
                algorithms=["RS256", "RS384", "RS512"],
                issuer=self.issuer,
                options={
                    "verify_signature": True,
                    "verify_exp": True,
                    "verify_iss": True,
                    "verify_aud": False,
                    "require": ["exp", "sub"],
                },
            )
        except InvalidTokenError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"Invalid or expired IAM access token: {exc}",
                headers={"WWW-Authenticate": "Bearer"},
            ) from exc

        # Reject OIDC ID tokens — only OAuth2 access tokens are accepted
        if "nonce" in claims or ("scope" not in claims and "scp" not in claims):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="An IAM OAuth2 access token is required (ID tokens are not accepted).",
                headers={"WWW-Authenticate": "Bearer"},
            )

        # Validate audience when aud claim is present and required_audience is configured
        if self.required_audience and "aud" in claims:
            aud_claim = claims["aud"]
            audiences = [aud_claim] if isinstance(aud_claim, str) else list(aud_claim or [])
            if self.required_audience not in audiences:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=f"Token audience does not include '{self.required_audience}'.",
                )

        return AuthenticatedUser(
            subject=str(claims["sub"]),
            token=token,
            scopes=self._extract_scopes(claims),
            roles=self._extract_roles(claims),
            claims=claims,
        )


jwt_verifier = IAMJwtVerifier()


async def require_jwt(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
) -> AuthenticatedUser:
    """FastAPI dependency enforcing a valid IAM Bearer JWT."""
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Authorization Bearer token.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return await jwt_verifier.verify_token(credentials.credentials)

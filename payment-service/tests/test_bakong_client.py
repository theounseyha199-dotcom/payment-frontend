"""Tests for BakongClient covering all 10 Open APIs, 401 token auto-renewal + single retry, and daily quota."""

import asyncio
import json

import httpx
import pytest

from app.clients.bakong_client import (
    BakongAuthError,
    BakongClient,
    BakongRateLimitError,
)


def _make_client(handler, *, token="initial-token", email="dev@example.com", daily_limit=100):
    client = BakongClient(
        base_url="https://api-bakong.nbc.gov.kh",
        token=token,
        email=email,
        timeout=10.0,
        daily_limit=daily_limit,
    )
    client._client = httpx.AsyncClient(
        base_url="https://api-bakong.nbc.gov.kh",
        transport=httpx.MockTransport(handler),
        headers={"Accept": "application/json", "Content-Type": "application/json"},
    )
    return client


@pytest.mark.asyncio
async def test_all_10_bakong_open_apis():
    recorded = []

    def handler(request: httpx.Request) -> httpx.Response:
        recorded.append(
            (
                request.method,
                request.url.path,
                request.headers.get("Authorization"),
                json.loads(request.content.decode("utf-8")),
            )
        )
        if request.url.path == "/v1/renew_token":
            return httpx.Response(
                200,
                json={"responseCode": 0, "data": {"token": "renewed-jwt"}},
            )
        return httpx.Response(200, json={"responseCode": 0, "data": {"ok": True}})

    client = _make_client(handler)
    try:
        # 1. renew_token
        await client.renew_token("dev@example.com")
        assert client.token == "renewed-jwt"
        # 2. check_bakong_account
        await client.check_bakong_account("user@aclb")
        # 3. generate_deeplink_by_qr
        await client.generate_deeplink_by_qr("000201...", {"appName": "Shop"})
        # 4. check_transaction_by_md5
        await client.check_transaction_by_md5("a" * 32)
        # 5. check_transaction_by_md5_list
        await client.check_transaction_by_md5_list(["a" * 32, "b" * 32])
        # 6. check_transaction_by_hash
        await client.check_transaction_by_hash("h" * 64)
        # 7. check_transaction_by_hash_list
        await client.check_transaction_by_hash_list(["h" * 64])
        # 8. check_transaction_by_short_hash
        await client.check_transaction_by_short_hash("12345678", 100, "KHR")
        # 9. check_transaction_by_instruction_ref
        await client.check_transaction_by_instruction_ref("INS-123")
        # 10. check_transaction_by_external_ref
        await client.check_transaction_by_external_ref("EXT-123")
    finally:
        await client.close()

    paths = [item[1] for item in recorded]
    assert paths == [
        "/v1/renew_token",
        "/v1/check_bakong_account",
        "/v1/generate_deeplink_by_qr",
        "/v1/check_transaction_by_md5",
        "/v1/check_transaction_by_md5_list",
        "/v1/check_transaction_by_hash",
        "/v1/check_transaction_by_hash_list",
        "/v1/check_transaction_by_short_hash",
        "/v1/check_transaction_by_instruction_ref",
        "/v1/check_transaction_by_external_ref",
    ]
    # Verify renew_token sends no Bearer header; all authenticated calls send the renewed Bearer token
    assert recorded[0][2] is None
    for entry in recorded[1:]:
        assert entry[2] == "Bearer renewed-jwt"
    # Verify KHR short hash sends integer amount
    assert recorded[7][3] == {"hash": "12345678", "amount": 100, "currency": "KHR"}
    # renew_token does not consume daily quota -> 9 API calls counted
    assert client.get_quota_status()["requests_used"] == 9


@pytest.mark.asyncio
async def test_401_renews_token_and_retries_once():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        auth = request.headers.get("Authorization")
        calls.append((request.url.path, auth))
        if request.url.path == "/v1/renew_token":
            return httpx.Response(200, json={"responseCode": 0, "data": {"token": "fresh-token"}})
        if auth == "Bearer expired-token":
            return httpx.Response(401, json={"responseCode": 1, "responseMessage": "Unauthorized"})
        return httpx.Response(200, json={"responseCode": 0, "data": {"hash": "tx-ok"}})

    client = _make_client(handler, token="expired-token")
    try:
        res = await client.check_transaction_by_md5("a" * 32)
        assert res["data"]["hash"] == "tx-ok"
        assert client.token == "fresh-token"
        assert calls == [
            ("/v1/check_transaction_by_md5", "Bearer expired-token"),
            ("/v1/renew_token", None),
            ("/v1/check_transaction_by_md5", "Bearer fresh-token"),
        ]
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_401_retries_only_once_then_raises_auth_error():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if request.url.path == "/v1/renew_token":
            return httpx.Response(200, json={"responseCode": 0, "data": {"token": "still-bad"}})
        return httpx.Response(401, json={"responseCode": 1, "responseMessage": "Unauthorized"})

    client = _make_client(handler, token="old-token")
    try:
        with pytest.raises(BakongAuthError):
            await client.check_bakong_account("user@aclb")
        assert calls == [
            "/v1/check_bakong_account",
            "/v1/renew_token",
            "/v1/check_bakong_account",
        ]
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_concurrent_401s_trigger_only_one_token_renewal():
    renew_count = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal renew_count
        if request.url.path == "/v1/renew_token":
            renew_count += 1
            return httpx.Response(200, json={"responseCode": 0, "data": {"token": "shared-new"}})
        if request.headers.get("Authorization") == "Bearer stale-token":
            return httpx.Response(401, json={"responseCode": 1, "responseMessage": "Unauthorized"})
        return httpx.Response(200, json={"responseCode": 0, "data": {"ok": True}})

    client = _make_client(handler, token="stale-token")
    try:
        results = await asyncio.gather(
            client.check_bakong_account("a@aclb"),
            client.check_bakong_account("b@aclb"),
            client.check_bakong_account("c@aclb"),
        )
        assert len(results) == 3
        assert renew_count == 1
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_daily_quota_limit_blocks_excess_requests():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"responseCode": 0, "data": {}})

    client = _make_client(handler, daily_limit=2)
    try:
        await client.check_bakong_account("a@aclb")
        await client.check_bakong_account("b@aclb")
        with pytest.raises(BakongRateLimitError):
            await client.check_bakong_account("c@aclb")
    finally:
        await client.close()

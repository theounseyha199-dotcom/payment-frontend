"""Unit tests for the from-scratch EMVCo / NBC Bakong KHQR builder (TLV, CRC-16, MD5, QR image)."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest

from app.services.khqr_builder import (
    build_khqr,
    compute_crc16,
    compute_md5,
    decode_khqr,
    encode_tlv,
    format_khqr_amount,
    generate_qr_base64,
    generate_qr_image_bytes,
    parse_tlv,
    verify_khqr_crc,
)


def test_crc16_ccitt_false_standard_vector():
    """Verify CRC-16/CCITT-FALSE against the official '123456789' -> '29B1' check value."""
    assert compute_crc16("123456789") == "29B1"


def test_encode_and_parse_tlv_roundtrip():
    raw = encode_tlv("00", "01") + encode_tlv("58", "KH") + encode_tlv("59", "Demo Shop")
    assert raw == "0002015802KH5909Demo Shop"
    assert parse_tlv(raw) == {"00": "01", "58": "KH", "59": "Demo Shop"}


def test_encode_tlv_validation():
    with pytest.raises(ValueError):
        encode_tlv("1", "abc")
    with pytest.raises(ValueError):
        encode_tlv("AB", "abc")
    with pytest.raises(ValueError):
        encode_tlv("00", "x" * 100)


def test_format_khqr_amount():
    assert format_khqr_amount(Decimal("0.01"), "USD") == "0.01"
    assert format_khqr_amount(Decimal("1.50"), "USD") == "1.5"
    assert format_khqr_amount(Decimal("10.00"), "USD") == "10"
    assert format_khqr_amount(Decimal("4100"), "KHR") == "4100"

    with pytest.raises(ValueError):
        format_khqr_amount(Decimal("0.001"), "USD")
    with pytest.raises(ValueError):
        format_khqr_amount(Decimal("1.005"), "USD")
    with pytest.raises(ValueError):
        format_khqr_amount(Decimal("100.50"), "KHR")
    with pytest.raises(ValueError):
        format_khqr_amount(Decimal("0"), "USD")


def test_build_dynamic_individual_khqr_usd():
    created_at = datetime(2026, 12, 26, 12, 0, 0, tzinfo=timezone.utc)
    result = build_khqr(
        bakong_account_id="shop_owner@aclb",
        merchant_name="Test E-Commerce",
        merchant_city="Phnom Penh",
        currency="USD",
        amount=Decimal("0.01"),
        bill_number="INV-2026-0001",
        expires_in_minutes=15,
        created_at=created_at,
    )

    assert verify_khqr_crc(result.khqr_string) is True
    assert result.md5 == compute_md5(result.khqr_string)
    assert len(result.md5) == 32
    assert result.expires_at == created_at + timedelta(minutes=15)

    decoded = decode_khqr(result.khqr_string)
    summary = decoded["summary"]
    assert summary["type"] == "individual"
    assert summary["mode"] == "dynamic"
    assert summary["bakong_account_id"] == "shop_owner@aclb"
    assert summary["currency"] == "USD"
    assert summary["amount"] == "0.01"
    assert summary["country_code"] == "KH"
    assert summary["merchant_name"] == "Test E-Commerce"
    assert summary["merchant_city"] == "Phnom Penh"
    assert summary["bill_number"] == "INV-2026-0001"
    assert summary["created_at_ms"] == str(int(created_at.timestamp() * 1000))
    assert summary["expires_at_ms"] == str(int((created_at + timedelta(minutes=15)).timestamp() * 1000))


def test_build_dynamic_merchant_khqr_khr():
    result = build_khqr(
        bakong_account_id="merchant@aba",
        merchant_name="Cambodia Store",
        merchant_city="Siem Reap",
        currency="KHR",
        amount=Decimal("500"),
        khqr_type="merchant",
        merchant_id="MCH-001",
        acquiring_bank="ABA Bank",
        bill_number="ORD-99",
        expires_in_minutes=10,
    )

    assert verify_khqr_crc(result.khqr_string) is True
    decoded = decode_khqr(result.khqr_string)
    assert decoded["summary"]["type"] == "merchant"
    assert decoded["summary"]["currency"] == "KHR"
    assert decoded["summary"]["amount"] == "500"
    assert decoded["tags"]["30"] == {
        "00": "merchant@aba",
        "01": "MCH-001",
        "02": "ABA Bank",
    }


def test_verify_crc_detects_tampering():
    result = build_khqr(
        bakong_account_id="shop_owner@aclb",
        merchant_name="Test Shop",
        currency="USD",
        amount=Decimal("1.00"),
        bill_number="B-1",
    )
    tampered = result.khqr_string.replace("54011", "54019")
    assert verify_khqr_crc(tampered) is False


def test_qr_image_generation():
    result = build_khqr(
        bakong_account_id="shop_owner@aclb",
        merchant_name="Test Shop",
        currency="USD",
        amount=Decimal("0.01"),
    )
    png_bytes = generate_qr_image_bytes(result.khqr_string)
    assert png_bytes.startswith(b"\x89PNG\r\n\x1a\n")
    b64 = generate_qr_base64(result.khqr_string)
    assert isinstance(b64, str) and len(b64) > 100

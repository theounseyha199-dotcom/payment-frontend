"""From-scratch EMVCo / NBC Bakong KHQR builder: TLV encoding, CRC-16/CCITT-FALSE, MD5, decoder & QR image."""

import base64
import hashlib
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from io import BytesIO
from typing import Any, Optional

import qrcode

# ISO 4217 numeric currency codes accepted by KHQR
CURRENCY_CODES: dict[str, str] = {
    "KHR": "116",
    "USD": "840",
}

CURRENCY_NAMES: dict[str, str] = {v: k for k, v in CURRENCY_CODES.items()}

# EMVCo / KHQR root tags
TAG_PAYLOAD_FORMAT = "00"
TAG_POINT_OF_INITIATION = "01"
TAG_INDIVIDUAL_ACCOUNT = "29"
TAG_MERCHANT_ACCOUNT = "30"
TAG_MERCHANT_CATEGORY_CODE = "52"
TAG_TRANSACTION_CURRENCY = "53"
TAG_TRANSACTION_AMOUNT = "54"
TAG_COUNTRY_CODE = "58"
TAG_MERCHANT_NAME = "59"
TAG_MERCHANT_CITY = "60"
TAG_ADDITIONAL_DATA = "62"
TAG_CRC = "63"
TAG_TIMESTAMP = "99"

# Point of Initiation Method values
POI_STATIC = "11"
POI_DYNAMIC = "12"

# Nested template tags whose values are themselves TLV-encoded
NESTED_TLV_TAGS = {
    TAG_INDIVIDUAL_ACCOUNT,
    TAG_MERCHANT_ACCOUNT,
    TAG_ADDITIONAL_DATA,
    TAG_TIMESTAMP,
}


@dataclass(frozen=True)
class KHQRResult:
    """Output of KHQR generation."""

    khqr_string: str
    md5: str
    crc: str
    created_at: datetime
    expires_at: Optional[datetime]


def encode_tlv(tag: str, value: str) -> str:
    """
    Encode a single EMVCo Tag-Length-Value (TLV) field.

    Format: <2-digit tag><2-digit zero-padded length><value>
    """
    if len(tag) != 2 or not tag.isdigit():
        raise ValueError(f"TLV tag must be a 2-digit numeric string, got {tag!r}")
    if value is None:
        raise ValueError(f"TLV value for tag {tag} cannot be None")
    length = len(value)
    if length > 99:
        raise ValueError(
            f"TLV value for tag {tag} exceeds maximum EMVCo length of 99 characters (got {length})"
        )
    return f"{tag}{length:02d}{value}"


def compute_crc16(data: str) -> str:
    """
    Compute CRC-16/CCITT-FALSE (ISO/IEC 13239) checksum from scratch.

    Parameters:
    - Polynomial: 0x1021
    - Initial value: 0xFFFF
    - Input/Output reflection: False
    - Final XOR: 0x0000
    Returns a 4-character uppercase hex string (e.g. '29B1').
    """
    crc = 0xFFFF
    for byte in data.encode("utf-8"):
        crc ^= byte << 8
        for _ in range(8):
            if crc & 0x8000:
                crc = ((crc << 1) ^ 0x1021) & 0xFFFF
            else:
                crc = (crc << 1) & 0xFFFF
    return f"{crc:04X}"


def compute_md5(khqr_string: str) -> str:
    """Compute the 32-character lowercase MD5 hash used by Bakong's check_transaction_by_md5 API."""
    return hashlib.md5(khqr_string.encode("utf-8")).hexdigest()


def format_khqr_amount(amount: Decimal, currency: str) -> str:
    """Format Tag 54 amount string according to NBC KHQR currency rules."""
    curr = currency.upper()
    if amount <= 0:
        raise ValueError("Dynamic KHQR amount must be greater than 0.")
    if curr == "KHR":
        if amount != int(amount):
            raise ValueError("KHR amount must be a whole integer without decimals.")
        formatted = str(int(amount))
    elif curr == "USD":
        quantized = amount.quantize(Decimal("0.01"))
        if amount != quantized:
            raise ValueError("USD amount must have at most 2 decimal places.")
        if quantized <= 0:
            raise ValueError("USD amount must be at least 0.01.")
        # Strip trailing decimal zeros (e.g. 10.00 -> '10', 1.50 -> '1.5', 0.01 -> '0.01')
        formatted = f"{quantized:.2f}".rstrip("0").rstrip(".")
    else:
        raise ValueError(f"Unsupported KHQR currency: {currency!r}. Expected 'USD' or 'KHR'.")

    if len(formatted) > 13:
        raise ValueError(f"Formatted amount '{formatted}' exceeds EMVCo Tag 54 max length (13).")
    return formatted


def parse_tlv(payload: str) -> dict[str, str]:
    """Parse a flat TLV string into an ordered dict of {tag: value}."""
    result: dict[str, str] = {}
    idx = 0
    total_len = len(payload)
    while idx < total_len:
        if idx + 4 > total_len:
            raise ValueError(f"Truncated TLV header at index {idx}")
        tag = payload[idx : idx + 2]
        length_str = payload[idx + 2 : idx + 4]
        if not tag.isdigit() or not length_str.isdigit():
            raise ValueError(f"Invalid TLV header '{payload[idx : idx + 4]}' at index {idx}")
        length = int(length_str)
        start = idx + 4
        end = start + length
        if end > total_len:
            raise ValueError(
                f"TLV tag {tag} declares length {length}, exceeding payload length {total_len}"
            )
        result[tag] = payload[start:end]
        idx = end
    return result


def verify_khqr_crc(khqr_string: str) -> bool:
    """Validate that a KHQR string ends with Tag 63 and has a valid CRC-16/CCITT-FALSE checksum."""
    if not khqr_string or len(khqr_string) < 12:
        return False
    if khqr_string[-8:-4] != f"{TAG_CRC}04":
        return False
    payload_without_crc = khqr_string[:-4]
    provided_crc = khqr_string[-4:].upper()
    expected_crc = compute_crc16(payload_without_crc)
    return provided_crc == expected_crc


def decode_khqr(khqr_string: str) -> dict[str, Any]:
    """Decode a KHQR string into structured top-level and nested TLV fields."""
    top_level = parse_tlv(khqr_string)
    decoded: dict[str, Any] = {}
    for tag, value in top_level.items():
        if tag in NESTED_TLV_TAGS:
            try:
                decoded[tag] = parse_tlv(value)
            except ValueError:
                decoded[tag] = value
        else:
            decoded[tag] = value

    # Attach human-readable summary fields
    account_block = decoded.get(TAG_INDIVIDUAL_ACCOUNT) or decoded.get(TAG_MERCHANT_ACCOUNT)
    additional_block = decoded.get(TAG_ADDITIONAL_DATA)
    timestamp_block = decoded.get(TAG_TIMESTAMP)

    summary: dict[str, Any] = {
        "type": "merchant" if TAG_MERCHANT_ACCOUNT in decoded else "individual",
        "mode": "dynamic" if decoded.get(TAG_POINT_OF_INITIATION) == POI_DYNAMIC else "static",
        "bakong_account_id": account_block.get("00") if isinstance(account_block, dict) else None,
        "currency": CURRENCY_NAMES.get(str(decoded.get(TAG_TRANSACTION_CURRENCY, "")), decoded.get(TAG_TRANSACTION_CURRENCY)),
        "amount": decoded.get(TAG_TRANSACTION_AMOUNT),
        "country_code": decoded.get(TAG_COUNTRY_CODE),
        "merchant_name": decoded.get(TAG_MERCHANT_NAME),
        "merchant_city": decoded.get(TAG_MERCHANT_CITY),
        "bill_number": additional_block.get("01") if isinstance(additional_block, dict) else None,
        "created_at_ms": timestamp_block.get("00") if isinstance(timestamp_block, dict) else None,
        "expires_at_ms": timestamp_block.get("01") if isinstance(timestamp_block, dict) else None,
        "crc": decoded.get(TAG_CRC),
    }

    return {
        "summary": summary,
        "tags": decoded,
    }


def build_khqr(
    *,
    bakong_account_id: str,
    merchant_name: str,
    merchant_city: str = "Phnom Penh",
    currency: str = "USD",
    amount: Optional[Decimal] = None,
    static: bool = False,
    khqr_type: str = "individual",
    merchant_id: Optional[str] = None,
    acquiring_bank: Optional[str] = None,
    account_information: Optional[str] = None,
    merchant_category_code: str = "5999",
    bill_number: Optional[str] = None,
    mobile_number: Optional[str] = None,
    store_label: Optional[str] = None,
    terminal_label: Optional[str] = None,
    purpose_of_transaction: Optional[str] = None,
    expires_in_minutes: Optional[int] = 15,
    created_at: Optional[datetime] = None,
) -> KHQRResult:
    """
    Build a payable NBC Bakong KHQR payload string from scratch (EMVCo MPM + Bakong extensions).

    - Tag 00: Payload Format Indicator ('01')
    - Tag 01: Point of Initiation Method ('11' static / '12' dynamic)
    - Tag 29 (Individual) or Tag 30 (Merchant): Bakong account & routing sub-tags
    - Tag 52: Merchant Category Code (default '5999')
    - Tag 53: Transaction Currency ('840' USD / '116' KHR)
    - Tag 54: Transaction Amount (Dynamic KHQR)
    - Tag 58: Country Code ('KH')
    - Tag 59: Merchant Name (<= 25 chars)
    - Tag 60: Merchant City (<= 15 chars)
    - Tag 62: Additional Data Field Template (bill number, mobile, store, terminal, purpose)
    - Tag 99: Timestamp Template (00 = creation ms, 01 = expiration ms for Dynamic KHQR)
    - Tag 63: CRC-16/CCITT-FALSE checksum
    """
    if not bakong_account_id or not bakong_account_id.strip():
        raise ValueError("bakong_account_id is required to build a KHQR.")
    if not merchant_name or not merchant_name.strip():
        raise ValueError("merchant_name is required to build a KHQR.")

    curr = currency.upper()
    if curr not in CURRENCY_CODES:
        raise ValueError(f"Unsupported currency {currency!r}. Must be 'USD' or 'KHR'.")

    is_dynamic = not static
    if is_dynamic and (amount is None or amount <= 0):
        raise ValueError("Dynamic KHQR requires a positive amount.")

    now = created_at or datetime.now(timezone.utc)
    expires_at: Optional[datetime] = None
    if is_dynamic and expires_in_minutes is not None:
        expires_at = now + timedelta(minutes=expires_in_minutes)

    parts: list[str] = []

    # Tag 00: Payload Format Indicator
    parts.append(encode_tlv(TAG_PAYLOAD_FORMAT, "01"))

    # Tag 01: Point of Initiation Method ('12' dynamic, '11' static)
    parts.append(encode_tlv(TAG_POINT_OF_INITIATION, POI_DYNAMIC if is_dynamic else POI_STATIC))

    # Tag 29 (Individual) or Tag 30 (Merchant)
    account_subtags: list[str] = [encode_tlv("00", bakong_account_id.strip())]
    if khqr_type == "merchant":
        if not merchant_id:
            raise ValueError("merchant_id is required for merchant KHQR (Tag 30).")
        account_subtags.append(encode_tlv("01", merchant_id.strip()))
        if acquiring_bank:
            account_subtags.append(encode_tlv("02", acquiring_bank.strip()))
        parts.append(encode_tlv(TAG_MERCHANT_ACCOUNT, "".join(account_subtags)))
    else:
        if account_information:
            account_subtags.append(encode_tlv("01", account_information.strip()))
        if acquiring_bank:
            account_subtags.append(encode_tlv("02", acquiring_bank.strip()))
        parts.append(encode_tlv(TAG_INDIVIDUAL_ACCOUNT, "".join(account_subtags)))

    # Tag 52: Merchant Category Code
    parts.append(encode_tlv(TAG_MERCHANT_CATEGORY_CODE, merchant_category_code.strip()))

    # Tag 53: Transaction Currency
    parts.append(encode_tlv(TAG_TRANSACTION_CURRENCY, CURRENCY_CODES[curr]))

    # Tag 54: Transaction Amount (dynamic KHQR only)
    if is_dynamic and amount is not None:
        parts.append(encode_tlv(TAG_TRANSACTION_AMOUNT, format_khqr_amount(amount, curr)))

    # Tag 58: Country Code
    parts.append(encode_tlv(TAG_COUNTRY_CODE, "KH"))

    # Tag 59: Merchant Name (EMVCo max 25 chars)
    parts.append(encode_tlv(TAG_MERCHANT_NAME, merchant_name.strip()[:25]))

    # Tag 60: Merchant City (EMVCo max 15 chars)
    parts.append(encode_tlv(TAG_MERCHANT_CITY, (merchant_city or "Phnom Penh").strip()[:15]))

    # Tag 62: Additional Data Field Template
    additional_subtags: list[str] = []
    if bill_number:
        additional_subtags.append(encode_tlv("01", bill_number.strip()[:25]))
    if mobile_number:
        additional_subtags.append(encode_tlv("02", mobile_number.strip()[:25]))
    if store_label:
        additional_subtags.append(encode_tlv("03", store_label.strip()[:25]))
    if terminal_label:
        additional_subtags.append(encode_tlv("07", terminal_label.strip()[:25]))
    if purpose_of_transaction:
        additional_subtags.append(encode_tlv("08", purpose_of_transaction.strip()[:25]))
    if additional_subtags:
        parts.append(encode_tlv(TAG_ADDITIONAL_DATA, "".join(additional_subtags)))

    # Tag 99: Creation & Expiration Timestamps (required for Dynamic KHQR with expiry)
    if is_dynamic:
        ts_subtags = [encode_tlv("00", str(int(now.timestamp() * 1000)))]
        if expires_at is not None:
            ts_subtags.append(encode_tlv("01", str(int(expires_at.timestamp() * 1000))))
        parts.append(encode_tlv(TAG_TIMESTAMP, "".join(ts_subtags)))

    # Tag 63: CRC-16/CCITT-FALSE over full payload + '6304'
    payload_for_crc = "".join(parts) + f"{TAG_CRC}04"
    crc = compute_crc16(payload_for_crc)
    khqr_string = payload_for_crc + crc
    md5 = compute_md5(khqr_string)

    return KHQRResult(
        khqr_string=khqr_string,
        md5=md5,
        crc=crc,
        created_at=now,
        expires_at=expires_at,
    )


def generate_qr_image_bytes(
    khqr_string: str,
    *,
    box_size: int = 10,
    border: int = 4,
) -> bytes:
    """Render a KHQR string as a PNG image in memory."""
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=box_size,
        border=border,
    )
    qr.add_data(khqr_string)
    qr.make(fit=True)
    img = qr.make_image(fill_color="black", back_color="white")
    buffer = BytesIO()
    img.save(buffer, format="PNG")
    return buffer.getvalue()


def generate_qr_base64(
    khqr_string: str,
    *,
    box_size: int = 10,
    border: int = 4,
) -> str:
    """Render a KHQR string as a base64-encoded PNG data string."""
    png_bytes = generate_qr_image_bytes(khqr_string, box_size=box_size, border=border)
    return base64.b64encode(png_bytes).decode("ascii")

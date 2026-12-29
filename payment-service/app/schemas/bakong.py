"""Pydantic v2 request and response schemas for Bakong KHQR and all 10 Bakong Open APIs."""

import enum
from decimal import Decimal
from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.payment import PaymentResponse


class BakongCurrency(str, enum.Enum):
    USD = "USD"
    KHR = "KHR"


class KHQRType(str, enum.Enum):
    INDIVIDUAL = "individual"
    MERCHANT = "merchant"


class DeeplinkSourceInfo(BaseModel):
    """Optional app metadata sent to Bakong /v1/generate_deeplink_by_qr."""

    app_icon_url: str = Field(..., alias="appIconUrl")
    app_name: str = Field(..., alias="appName")
    app_deep_link_callback: str = Field(..., alias="appDeepLinkCallback")

    model_config = ConfigDict(populate_by_name=True)


class BakongPaymentCreateRequest(BaseModel):
    """Create a Dynamic (or Static) KHQR payment and persist it in PostgreSQL."""

    order_id: str = Field(..., min_length=1, max_length=128, description="E-commerce order ID")
    khqr_type: KHQRType = Field(default=KHQRType.INDIVIDUAL)
    bakong_account_id: Optional[str] = Field(
        default=None,
        max_length=32,
        description="Bakong receiver account (e.g. merchant@aclb). Defaults to BAKONG_DEFAULT_ACCOUNT_ID.",
    )
    merchant_name: Optional[str] = Field(default=None, max_length=25)
    merchant_city: Optional[str] = Field(default=None, max_length=15)
    amount: Decimal = Field(
        ...,
        gt=Decimal("0"),
        description="Payable amount (e.g. 0.01 USD or 100 KHR for dynamic KHQR).",
    )
    currency: BakongCurrency = Field(default=BakongCurrency.USD)
    static: bool = Field(
        default=False,
        description="Set true only if generating a static QR (no amount/expiry).",
    )

    # Tag 29 / Tag 30 sub-tags
    merchant_id: Optional[str] = Field(
        default=None,
        max_length=32,
        description="Required when khqr_type='merchant' (Tag 30 sub-tag 01).",
    )
    acquiring_bank: Optional[str] = Field(
        default=None,
        max_length=32,
        description="Acquiring bank name (Tag 29/30 sub-tag 02).",
    )
    account_information: Optional[str] = Field(
        default=None,
        max_length=32,
        description="Optional account information for individual KHQR (Tag 29 sub-tag 01).",
    )
    merchant_category_code: str = Field(default="5999", min_length=4, max_length=4)

    # Tag 62 - Additional Data Field Template
    bill_number: Optional[str] = Field(
        default=None,
        max_length=25,
        description="Bill/invoice number (Tag 62 sub-tag 01). Defaults to order_id (trimmed to 25 chars).",
    )
    mobile_number: Optional[str] = Field(default=None, max_length=25)
    store_label: Optional[str] = Field(default=None, max_length=25)
    terminal_label: Optional[str] = Field(default=None, max_length=25)
    purpose_of_transaction: Optional[str] = Field(default=None, max_length=25)

    # Tag 99 - Dynamic KHQR Expiry
    expires_in_minutes: int = Field(
        default=15,
        ge=1,
        le=1440,
        description="Dynamic KHQR expiry duration in minutes (encoded in Tag 99 sub-tag 01).",
    )

    # Output options
    include_qr_image: bool = Field(
        default=True,
        description="Return a base64-encoded PNG image of the KHQR code.",
    )
    generate_deeplink: bool = Field(
        default=False,
        description="Call Bakong /v1/generate_deeplink_by_qr (uses 1 daily Bakong API request).",
    )
    source_info: Optional[DeeplinkSourceInfo] = None
    description: Optional[str] = Field(default=None, max_length=255)
    metadata: Optional[dict[str, Any]] = None

    @model_validator(mode="after")
    def validate_khqr_constraints(self) -> "BakongPaymentCreateRequest":
        if self.currency == BakongCurrency.KHR:
            if self.amount != int(self.amount):
                raise ValueError("KHR amount must be a whole integer (no decimals).")
        elif self.currency == BakongCurrency.USD:
            quantized = self.amount.quantize(Decimal("0.01"))
            if self.amount != quantized:
                raise ValueError("USD amount must have at most 2 decimal places.")
            if quantized < Decimal("0.01"):
                raise ValueError("USD amount must be at least 0.01.")
        if self.khqr_type == KHQRType.MERCHANT and not self.merchant_id:
            raise ValueError("'merchant_id' is required when khqr_type is 'merchant'.")
        return self


class BakongPaymentCreateResponse(BaseModel):
    payment: PaymentResponse
    khqr_string: str
    khqr_md5: str
    qr_image_base64: Optional[str] = None
    deeplink: Optional[str] = None
    recommended_poll_interval_seconds: int


class KHQRDecodeRequest(BaseModel):
    qr: str = Field(..., min_length=12)


class KHQRDecodeResponse(BaseModel):
    valid_crc: bool
    md5: str
    parsed: dict[str, Any]


# ==============================================================================
# Bakong Open API 10-Endpoint Request & Response Models
# ==============================================================================


class BakongApiResponse(BaseModel):
    """Standard Bakong Open API response envelope."""

    response_code: Optional[int] = Field(default=None, alias="responseCode")
    response_message: Optional[str] = Field(default=None, alias="responseMessage")
    error_code: Optional[int] = Field(default=None, alias="errorCode")
    data: Optional[Any] = None

    model_config = ConfigDict(populate_by_name=True, extra="allow")


class PaymentVerificationResult(BaseModel):
    """Explicit verification breakdown before marking a Bakong payment as PAID."""

    verified: bool
    account_matched: Optional[bool] = None
    currency_matched: Optional[bool] = None
    amount_matched: Optional[bool] = None
    mismatch_reason: Optional[str] = None


class BakongTransactionSyncResponse(BaseModel):
    """Response combining Bakong Open API output, verification result, and DB payment state."""

    bakong_response: Optional[dict[str, Any]] = None
    cached: bool = Field(
        default=False,
        description="True if returned from DB cooldown cache to protect Bakong's 100 req/day quota.",
    )
    verification: Optional[PaymentVerificationResult] = None
    payment: Optional[PaymentResponse] = None
    updated_payments: list[PaymentResponse] = Field(default_factory=list)
    daily_requests_used: int
    daily_request_limit: int


class BakongQuotaResponse(BaseModel):
    date: str
    requests_used: int
    daily_limit: int
    requests_remaining: int
    min_check_interval_seconds: int


# 1. Renew Token
class RenewTokenRequest(BaseModel):
    email: Optional[str] = Field(
        default=None,
        max_length=64,
        description="Registered Bakong developer email. Defaults to BAKONG_EMAIL.",
    )


# 2. Check Bakong Account
class CheckBakongAccountRequest(BaseModel):
    account_id: str = Field(..., alias="accountId", min_length=3, max_length=64)

    model_config = ConfigDict(populate_by_name=True)


# 3. Generate Deeplink by QR
class GenerateDeeplinkRequest(BaseModel):
    qr: str = Field(..., min_length=12)
    source_info: Optional[DeeplinkSourceInfo] = Field(default=None, alias="sourceInfo")

    model_config = ConfigDict(populate_by_name=True)


# 4. Check Transaction by MD5
class CheckTransactionByMd5Request(BaseModel):
    md5: str = Field(..., min_length=32, max_length=32)
    force: bool = Field(
        default=False,
        description="Bypass the per-payment poll cooldown interval if true.",
    )

    @field_validator("md5")
    @classmethod
    def normalize_md5(cls, value: str) -> str:
        return value.strip().lower()


# 5. Check Transaction by MD5 List
class CheckTransactionByMd5ListRequest(BaseModel):
    md5_list: list[str] = Field(..., min_length=1, max_length=50)

    @field_validator("md5_list")
    @classmethod
    def validate_md5_items(cls, values: list[str]) -> list[str]:
        cleaned: list[str] = []
        for item in values:
            s = item.strip().lower()
            if len(s) != 32:
                raise ValueError(f"Invalid MD5 '{item}': must be exactly 32 hex characters.")
            cleaned.append(s)
        return cleaned


# 6. Check Transaction by Full Hash
class CheckTransactionByHashRequest(BaseModel):
    hash: str = Field(..., min_length=16, max_length=128)


# 7. Check Transaction by Full Hash List
class CheckTransactionByHashListRequest(BaseModel):
    hash_list: list[str] = Field(..., min_length=1, max_length=50)


# 8. Check Transaction by Short Hash
class CheckTransactionByShortHashRequest(BaseModel):
    hash: str = Field(..., min_length=8, max_length=8, description="8-character short hash")
    amount: Decimal = Field(..., gt=Decimal("0"))
    currency: BakongCurrency


# 9. Check Transaction by Instruction Ref
class CheckTransactionByInstructionRefRequest(BaseModel):
    instruction_ref: str = Field(..., alias="instructionRef", min_length=1, max_length=128)

    model_config = ConfigDict(populate_by_name=True)


# 10. Check Transaction by External Ref
class CheckTransactionByExternalRefRequest(BaseModel):
    external_ref: str = Field(..., alias="externalRef", min_length=1, max_length=128)

    model_config = ConfigDict(populate_by_name=True)

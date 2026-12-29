"""FastAPI router for Bakong KHQR generation, verification, and all 10 Bakong Open APIs."""

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients.bakong_client import bakong_client
from app.database import get_db
from app.schemas.bakong import (
    BakongApiResponse,
    BakongPaymentCreateRequest,
    BakongPaymentCreateResponse,
    BakongQuotaResponse,
    BakongTransactionSyncResponse,
    CheckBakongAccountRequest,
    CheckTransactionByExternalRefRequest,
    CheckTransactionByHashListRequest,
    CheckTransactionByHashRequest,
    CheckTransactionByInstructionRefRequest,
    CheckTransactionByMd5ListRequest,
    CheckTransactionByMd5Request,
    CheckTransactionByShortHashRequest,
    GenerateDeeplinkRequest,
    KHQRDecodeRequest,
    KHQRDecodeResponse,
    RenewTokenRequest,
)
from app.services.khqr_builder import (
    compute_md5,
    decode_khqr,
    generate_qr_image_bytes,
    verify_khqr_crc,
)
from app.services.payment_service import payment_service

router = APIRouter(prefix="/api/bakong")


# ==============================================================================
# KHQR Generation, QR Image & Decoder
# ==============================================================================


@router.post(
    "/khqr",
    response_model=BakongPaymentCreateResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["Bakong KHQR Tools"],
    summary="Generate standalone Dynamic KHQR",
)
async def create_bakong_khqr_payment(
    payload: BakongPaymentCreateRequest,
    db: AsyncSession = Depends(get_db),
) -> BakongPaymentCreateResponse:
    """Create a payable Dynamic KHQR from scratch (TLV + CRC-16 + MD5) and persist a PENDING payment."""
    try:
        return await payment_service.create_bakong_payment(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.get(
    "/khqr/{md5}/image",
    tags=["Bakong KHQR Tools"],
    summary="Get KHQR image by MD5 (PNG)",
    responses={200: {"content": {"image/png": {}}}},
)
async def get_bakong_khqr_image(
    md5: str,
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Return a scannable PNG QR image for a stored Bakong payment."""
    payment = await payment_service.get_payment_by_md5(db, md5)
    if payment is None or not payment.khqr_string:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Bakong payment with MD5 '{md5}' not found.",
        )
    png_bytes = generate_qr_image_bytes(payment.khqr_string)
    return Response(content=png_bytes, media_type="image/png")


@router.post(
    "/khqr/decode",
    response_model=KHQRDecodeResponse,
    tags=["Bakong KHQR Tools"],
    summary="Decode & validate a KHQR string",
)
async def decode_khqr_string(payload: KHQRDecodeRequest) -> KHQRDecodeResponse:
    """Parse TLV fields, compute MD5, and validate CRC-16/CCITT-FALSE checksum."""
    try:
        parsed = decode_khqr(payload.qr)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return KHQRDecodeResponse(
        valid_crc=verify_khqr_crc(payload.qr),
        md5=compute_md5(payload.qr),
        parsed=parsed,
    )


@router.get(
    "/quota",
    response_model=BakongQuotaResponse,
    tags=["Bakong KHQR Tools"],
    summary="Check daily Bakong API quota (100/day)",
)
async def get_bakong_quota() -> BakongQuotaResponse:
    return BakongQuotaResponse(**bakong_client.get_quota_status())


# ==============================================================================
# All 10 Bakong Open APIs
# ==============================================================================


@router.post(
    "/token/renew",
    response_model=BakongApiResponse,
    tags=["Bakong Open API (Admin & Debug)"],
    summary="Renew Bakong API access token",
)
async def renew_bakong_token(payload: RenewTokenRequest) -> BakongApiResponse:
    """Request a fresh Bakong Bearer token using the registered developer email."""
    result = await bakong_client.renew_token(email=payload.email)
    return BakongApiResponse.model_validate(result)


@router.post(
    "/account/check",
    response_model=BakongApiResponse,
    tags=["Bakong Open API (Admin & Debug)"],
    summary="Verify Bakong account exists",
)
async def check_bakong_account(payload: CheckBakongAccountRequest) -> BakongApiResponse:
    """Check whether a Bakong account ID (e.g. `merchant@aclb`) is registered."""
    result = await bakong_client.check_bakong_account(account_id=payload.account_id)
    return BakongApiResponse.model_validate(result)


@router.post(
    "/deeplink",
    response_model=BakongApiResponse,
    tags=["Bakong Open API (Admin & Debug)"],
    summary="Create mobile banking deeplink from KHQR",
)
async def generate_bakong_deeplink(payload: GenerateDeeplinkRequest) -> BakongApiResponse:
    """Generate a mobile app deeplink so shoppers on mobile can open their bank app directly."""
    source_info = (
        payload.source_info.model_dump(by_alias=True)
        if payload.source_info is not None
        else None
    )
    result = await bakong_client.generate_deeplink_by_qr(
        qr=payload.qr,
        source_info=source_info,
    )
    return BakongApiResponse.model_validate(result)


@router.post(
    "/transactions/md5",
    response_model=BakongTransactionSyncResponse,
    tags=["Bakong Open API (Admin & Debug)"],
    summary="Verify payment by KHQR MD5",
)
async def check_transaction_by_md5(
    payload: CheckTransactionByMd5Request,
    db: AsyncSession = Depends(get_db),
) -> BakongTransactionSyncResponse:
    """Check Bakong payment by MD5 and verify receiver account, currency, and amount."""
    return await payment_service.check_bakong_payment_by_md5(
        db,
        payload.md5,
        force=payload.force,
    )


@router.post(
    "/transactions/md5-list",
    response_model=BakongTransactionSyncResponse,
    tags=["Bakong Open API (Admin & Debug)"],
    summary="Batch verify payments by MD5 list (up to 50)",
)
async def check_transaction_by_md5_list(
    payload: CheckTransactionByMd5ListRequest,
    db: AsyncSession = Depends(get_db),
) -> BakongTransactionSyncResponse:
    """Check up to 50 KHQR MD5 hashes in a single Bakong API call to save daily quota."""
    return await payment_service.check_bakong_payments_by_md5_list(db, payload.md5_list)


@router.post(
    "/transactions/pending/sync",
    response_model=BakongTransactionSyncResponse,
    tags=["Bakong Open API (Admin & Debug)"],
    summary="Sync all pending Bakong payments in one batch",
)
async def sync_pending_bakong_payments(
    limit: int = Query(default=50, ge=1, le=50),
    db: AsyncSession = Depends(get_db),
) -> BakongTransactionSyncResponse:
    """Checks up to 50 currently PENDING Bakong payments in a single MD5-list API request."""
    return await payment_service.check_all_pending_bakong_payments(db, limit=limit)


@router.post(
    "/transactions/hash",
    response_model=BakongTransactionSyncResponse,
    tags=["Bakong Open API (Admin & Debug)"],
    summary="Verify transaction by full hash",
)
async def check_transaction_by_hash(
    payload: CheckTransactionByHashRequest,
    db: AsyncSession = Depends(get_db),
) -> BakongTransactionSyncResponse:
    """Look up a Bakong transaction using its full transaction hash."""
    return await payment_service.check_bakong_payment_by_hash(db, payload.hash)


@router.post(
    "/transactions/hash-list",
    response_model=BakongTransactionSyncResponse,
    tags=["Bakong Open API (Admin & Debug)"],
    summary="Batch verify transactions by hash list (up to 50)",
)
async def check_transaction_by_hash_list(
    payload: CheckTransactionByHashListRequest,
    db: AsyncSession = Depends(get_db),
) -> BakongTransactionSyncResponse:
    """Look up up to 50 Bakong transactions in a single hash-list request."""
    return await payment_service.check_bakong_payments_by_hash_list(db, payload.hash_list)


@router.post(
    "/transactions/short-hash",
    response_model=BakongTransactionSyncResponse,
    tags=["Bakong Open API (Admin & Debug)"],
    summary="Verify transaction by 8-char short hash",
)
async def check_transaction_by_short_hash(
    payload: CheckTransactionByShortHashRequest,
    db: AsyncSession = Depends(get_db),
) -> BakongTransactionSyncResponse:
    """Look up a Bakong transaction using its 8-character short hash, amount, and currency."""
    return await payment_service.check_bakong_payment_by_short_hash(
        db,
        short_hash=payload.hash,
        amount=payload.amount,
        currency=payload.currency.value,
    )


@router.post(
    "/transactions/instruction-ref",
    response_model=BakongTransactionSyncResponse,
    tags=["Bakong Open API (Admin & Debug)"],
    summary="Verify transaction by instruction reference",
)
async def check_transaction_by_instruction_ref(
    payload: CheckTransactionByInstructionRefRequest,
    db: AsyncSession = Depends(get_db),
) -> BakongTransactionSyncResponse:
    """Look up a Bakong transaction by its NBC instruction reference."""
    return await payment_service.check_bakong_payment_by_instruction_ref(
        db,
        payload.instruction_ref,
    )


@router.post(
    "/transactions/external-ref",
    response_model=BakongTransactionSyncResponse,
    tags=["Bakong Open API (Admin & Debug)"],
    summary="Verify transaction by external reference",
)
async def check_transaction_by_external_ref(
    payload: CheckTransactionByExternalRefRequest,
    db: AsyncSession = Depends(get_db),
) -> BakongTransactionSyncResponse:
    """Look up a Bakong transaction by its merchant external reference."""
    return await payment_service.check_bakong_payment_by_external_ref(
        db,
        payload.external_ref,
    )

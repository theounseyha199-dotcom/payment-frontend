"""Payment business logic, Bakong transaction verification, quota protection, and PostgreSQL persistence."""

import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Optional

from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients.bakong_client import BakongClient, bakong_client
from app.config import settings
from app.models.payment import Payment, PaymentMethod, PaymentStatus
from app.schemas.bakong import (
    BakongPaymentCreateRequest,
    BakongPaymentCreateResponse,
    BakongTransactionSyncResponse,
    PaymentVerificationResult,
)
from app.schemas.payment import PaymentResponse
from app.services.khqr_builder import build_khqr, generate_qr_base64


def _ensure_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _timestamp_ms_to_utc(value: Any) -> datetime:
    if value is not None:
        try:
            ms = int(value)
            return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc)
        except (TypeError, ValueError, OSError):
            pass
    return datetime.now(timezone.utc)


class PaymentService:
    """Coordinates KHQR generation, Bakong Open API verification, and PostgreSQL updates."""

    def __init__(self, bakong: Optional[BakongClient] = None) -> None:
        self.bakong = bakong or bakong_client

    # ==========================================================================
    # Verification Helper (receiver account + currency + amount)
    # ==========================================================================

    @staticmethod
    def verify_bakong_transaction_against_payment(
        payment: Payment,
        tx_data: dict[str, Any],
    ) -> PaymentVerificationResult:
        """
        Compare Bakong transaction details against the stored Payment record before marking PAID:
        1. Receiver account (toAccountId == payment.receiver_account)
        2. Currency (currency == payment.currency)
        3. Amount (Decimal(amount) == payment.amount)
        """
        expected_account = (payment.receiver_account or "").strip().lower()
        actual_account = str(tx_data.get("toAccountId") or "").strip().lower()
        account_matched = bool(expected_account) and actual_account == expected_account

        expected_currency = payment.currency.strip().upper()
        actual_currency = str(tx_data.get("currency") or "").strip().upper()
        currency_matched = actual_currency == expected_currency

        amount_matched = False
        actual_amount_raw = tx_data.get("amount")
        try:
            if actual_amount_raw is not None:
                actual_amount = Decimal(str(actual_amount_raw))
                expected_amount = Decimal(str(payment.amount))
                amount_matched = actual_amount == expected_amount
        except InvalidOperation:
            amount_matched = False

        mismatches: list[str] = []
        if not account_matched:
            mismatches.append(
                f"receiver account mismatch (expected '{payment.receiver_account}', got '{tx_data.get('toAccountId')}')"
            )
        if not currency_matched:
            mismatches.append(
                f"currency mismatch (expected '{expected_currency}', got '{tx_data.get('currency')}')"
            )
        if not amount_matched:
            mismatches.append(
                f"amount mismatch (expected {payment.amount}, got {actual_amount_raw})"
            )

        return PaymentVerificationResult(
            verified=account_matched and currency_matched and amount_matched,
            account_matched=account_matched,
            currency_matched=currency_matched,
            amount_matched=amount_matched,
            mismatch_reason="; ".join(mismatches) if mismatches else None,
        )

    def _apply_bakong_tx_to_payment(
        self,
        payment: Payment,
        tx_data: dict[str, Any],
        raw_response: dict[str, Any],
    ) -> PaymentVerificationResult:
        """Verify tx_data against payment and update DB fields ONLY when all checks pass."""
        verification = self.verify_bakong_transaction_against_payment(payment, tx_data)
        now = datetime.now(timezone.utc)
        payment.last_checked_at = now
        payment.raw_response = raw_response

        if verification.verified:
            tx_hash = tx_data.get("hash")
            payment.status = PaymentStatus.PAID
            payment.bakong_hash = tx_hash
            payment.transaction_ref = tx_hash or payment.transaction_ref
            if tx_hash and len(str(tx_hash)) >= 8:
                payment.bakong_short_hash = str(tx_hash)[:8]
            payment.bakong_from_account = tx_data.get("fromAccountId")
            payment.bakong_to_account = tx_data.get("toAccountId")
            payment.bakong_instruction_ref = (
                tx_data.get("instructionRef") or payment.bakong_instruction_ref
            )
            payment.bakong_external_ref = (
                tx_data.get("externalRef") or payment.bakong_external_ref
            )
            payment.paid_at = _timestamp_ms_to_utc(
                tx_data.get("acknowledgedDateMs") or tx_data.get("createdDateMs")
            )

        return verification

    def _quota_meta(self) -> tuple[int, int]:
        quota = self.bakong.get_quota_status()
        return quota["requests_used"], quota["daily_limit"]

    # ==========================================================================
    # Bakong KHQR Creation
    # ==========================================================================

    async def create_bakong_payment(
        self,
        db: AsyncSession,
        payload: BakongPaymentCreateRequest,
    ) -> BakongPaymentCreateResponse:
        """Generate a dynamic (or static) KHQR from scratch and persist a PENDING payment in PostgreSQL."""
        receiver_account = (
            payload.bakong_account_id or settings.bakong_default_account_id
        ).strip()
        if not receiver_account:
            raise ValueError(
                "bakong_account_id is required (pass it in the request or set BAKONG_DEFAULT_ACCOUNT_ID)."
            )

        merchant_name = (
            payload.merchant_name or settings.bakong_default_merchant_name
        ).strip()
        merchant_city = (
            payload.merchant_city or settings.bakong_default_merchant_city
        ).strip()
        acquiring_bank = payload.acquiring_bank or settings.bakong_default_acquiring_bank or None
        bill_number = (payload.bill_number or payload.order_id).strip()[:25]

        khqr_result = build_khqr(
            bakong_account_id=receiver_account,
            merchant_name=merchant_name,
            merchant_city=merchant_city,
            currency=payload.currency.value,
            amount=payload.amount,
            static=payload.static,
            khqr_type=payload.khqr_type.value,
            merchant_id=payload.merchant_id,
            acquiring_bank=acquiring_bank,
            account_information=payload.account_information,
            merchant_category_code=payload.merchant_category_code,
            bill_number=bill_number,
            mobile_number=payload.mobile_number,
            store_label=payload.store_label,
            terminal_label=payload.terminal_label,
            purpose_of_transaction=payload.purpose_of_transaction,
            expires_in_minutes=None if payload.static else payload.expires_in_minutes,
        )

        deeplink_url: Optional[str] = None
        if payload.generate_deeplink:
            source_info_dict: Optional[dict[str, str]] = None
            if payload.source_info is not None:
                source_info_dict = payload.source_info.model_dump(by_alias=True)
            elif (
                settings.bakong_app_icon_url
                and settings.bakong_app_name
                and settings.bakong_app_deeplink_callback
            ):
                source_info_dict = {
                    "appIconUrl": settings.bakong_app_icon_url,
                    "appName": settings.bakong_app_name,
                    "appDeepLinkCallback": settings.bakong_app_deeplink_callback,
                }
            dl_res = await self.bakong.generate_deeplink_by_qr(
                qr=khqr_result.khqr_string,
                source_info=source_info_dict,
            )
            deeplink_url = (dl_res.get("data") or {}).get("shortLink")

        payment = Payment(
            order_id=payload.order_id,
            amount=payload.amount,
            currency=payload.currency.value,
            method=PaymentMethod.BAKONG_KHQR,
            status=PaymentStatus.PENDING,
            transaction_ref=khqr_result.md5,
            description=payload.description,
            receiver_account=receiver_account,
            bill_number=bill_number,
            khqr_string=khqr_result.khqr_string,
            khqr_md5=khqr_result.md5,
            deeplink=deeplink_url,
            metadata_json=payload.metadata,
            expires_at=khqr_result.expires_at,
        )
        db.add(payment)
        await db.commit()
        await db.refresh(payment)

        qr_b64 = (
            generate_qr_base64(khqr_result.khqr_string)
            if payload.include_qr_image
            else None
        )

        return BakongPaymentCreateResponse(
            payment=PaymentResponse.model_validate(payment),
            khqr_string=khqr_result.khqr_string,
            khqr_md5=khqr_result.md5,
            qr_image_base64=qr_b64,
            deeplink=deeplink_url,
            recommended_poll_interval_seconds=settings.bakong_min_check_interval_seconds,
        )

    # ==========================================================================
    # Bakong Payment Verification & DB Synchronization
    # ==========================================================================

    async def check_bakong_payment_by_md5(
        self,
        db: AsyncSession,
        md5: str,
        *,
        force: bool = False,
    ) -> BakongTransactionSyncResponse:
        """
        Check a payment by MD5 via Bakong Open API, enforce per-payment cooldown to protect
        the 100 req/day quota, and strictly verify receiver account, currency, and amount
        before marking the payment PAID.
        """
        payment = await self.get_payment_by_md5(db, md5)
        now = datetime.now(timezone.utc)

        if payment is not None:
            # Already paid -> return directly from DB without consuming Bakong quota
            if payment.status == PaymentStatus.PAID and not force:
                used, limit = self._quota_meta()
                return BakongTransactionSyncResponse(
                    bakong_response=payment.raw_response,
                    cached=True,
                    verification=PaymentVerificationResult(
                        verified=True,
                        account_matched=True,
                        currency_matched=True,
                        amount_matched=True,
                    ),
                    payment=PaymentResponse.model_validate(payment),
                    daily_requests_used=used,
                    daily_request_limit=limit,
                )

            # Poll cooldown guard to conserve Bakong's 100 req/day limit
            min_interval = settings.bakong_min_check_interval_seconds
            last_checked = _ensure_utc(payment.last_checked_at)
            if (
                not force
                and last_checked is not None
                and (now - last_checked) < timedelta(seconds=min_interval)
            ):
                used, limit = self._quota_meta()
                return BakongTransactionSyncResponse(
                    bakong_response=payment.raw_response,
                    cached=True,
                    payment=PaymentResponse.model_validate(payment),
                    daily_requests_used=used,
                    daily_request_limit=limit,
                )

        bakong_res = await self.bakong.check_transaction_by_md5(md5)
        verification: Optional[PaymentVerificationResult] = None

        if payment is not None:
            payment.last_checked_at = now
            payment.raw_response = bakong_res

            tx_data = bakong_res.get("data")
            if bakong_res.get("responseCode") == 0 and isinstance(tx_data, dict):
                verification = self._apply_bakong_tx_to_payment(payment, tx_data, bakong_res)
            else:
                # If not found on Bakong and past expiry, mark EXPIRED
                expires_at = _ensure_utc(payment.expires_at)
                if (
                    payment.status == PaymentStatus.PENDING
                    and expires_at is not None
                    and now > expires_at
                ):
                    payment.status = PaymentStatus.EXPIRED

            await db.commit()
            await db.refresh(payment)

        used, limit = self._quota_meta()
        return BakongTransactionSyncResponse(
            bakong_response=bakong_res,
            cached=False,
            verification=verification,
            payment=PaymentResponse.model_validate(payment) if payment else None,
            daily_requests_used=used,
            daily_request_limit=limit,
        )

    async def check_bakong_payments_by_md5_list(
        self,
        db: AsyncSession,
        md5_list: list[str],
    ) -> BakongTransactionSyncResponse:
        """
        Batch-check up to 50 payments in a SINGLE Bakong API call (/v1/check_transaction_by_md5_list),
        verifying receiver account, currency, and amount for each matched payment before marking PAID.
        """
        bakong_res = await self.bakong.check_transaction_by_md5_list(md5_list)
        now = datetime.now(timezone.utc)

        stmt = select(Payment).where(Payment.khqr_md5.in_(md5_list))
        result = await db.execute(stmt)
        payments_by_md5 = {p.khqr_md5: p for p in result.scalars().all() if p.khqr_md5}

        updated_payments: list[Payment] = []
        items = bakong_res.get("data")
        if isinstance(items, list):
            for entry in items:
                if not isinstance(entry, dict):
                    continue
                md5 = str(entry.get("md5") or "").strip().lower()
                payment = payments_by_md5.get(md5)
                if payment is None:
                    continue

                payment.last_checked_at = now
                status_str = str(entry.get("status") or "").upper()
                tx_data = entry.get("data") if isinstance(entry.get("data"), dict) else None

                # Support both nested {"md5":..., "status":"SUCCESS", "data":{...}} and flat tx dicts
                if tx_data is None and entry.get("toAccountId") is not None:
                    tx_data = entry

                if tx_data is not None and (not status_str or status_str == "SUCCESS"):
                    self._apply_bakong_tx_to_payment(payment, tx_data, entry)
                else:
                    payment.raw_response = entry
                    expires_at = _ensure_utc(payment.expires_at)
                    if (
                        payment.status == PaymentStatus.PENDING
                        and expires_at is not None
                        and now > expires_at
                    ):
                        payment.status = PaymentStatus.EXPIRED

                updated_payments.append(payment)

        if updated_payments:
            await db.commit()
            for p in updated_payments:
                await db.refresh(p)

        used, limit = self._quota_meta()
        return BakongTransactionSyncResponse(
            bakong_response=bakong_res,
            cached=False,
            updated_payments=[PaymentResponse.model_validate(p) for p in updated_payments],
            daily_requests_used=used,
            daily_request_limit=limit,
        )

    async def check_all_pending_bakong_payments(
        self,
        db: AsyncSession,
        *,
        limit: int = 50,
    ) -> BakongTransactionSyncResponse:
        """
        Check up to 50 currently PENDING Bakong payments in a single MD5-list API request.
        Ideal for saving Bakong's 100 req/day quota when multiple orders are awaiting payment.
        """
        batch_size = max(1, min(limit, 50))
        stmt = (
            select(Payment)
            .where(
                Payment.method == PaymentMethod.BAKONG_KHQR,
                Payment.status == PaymentStatus.PENDING,
                Payment.khqr_md5.is_not(None),
            )
            .order_by(Payment.created_at.asc())
            .limit(batch_size)
        )
        result = await db.execute(stmt)
        pending_payments = list(result.scalars().all())
        md5_list = [p.khqr_md5 for p in pending_payments if p.khqr_md5]

        if not md5_list:
            used, daily_limit = self._quota_meta()
            return BakongTransactionSyncResponse(
                bakong_response={"responseCode": 0, "responseMessage": "No pending Bakong payments to check", "data": []},
                cached=True,
                updated_payments=[],
                daily_requests_used=used,
                daily_request_limit=daily_limit,
            )

        return await self.check_bakong_payments_by_md5_list(db, md5_list)

    async def check_bakong_payment_by_hash(
        self,
        db: AsyncSession,
        tx_hash: str,
    ) -> BakongTransactionSyncResponse:
        """Check transaction by full Bakong hash and synchronize any matching Payment row."""
        bakong_res = await self.bakong.check_transaction_by_hash(tx_hash)
        payment, verification = await self._sync_single_tx_lookup(
            db,
            bakong_res,
            lookup_stmt=select(Payment).where(Payment.bakong_hash == tx_hash),
        )
        used, limit = self._quota_meta()
        return BakongTransactionSyncResponse(
            bakong_response=bakong_res,
            verification=verification,
            payment=PaymentResponse.model_validate(payment) if payment else None,
            daily_requests_used=used,
            daily_request_limit=limit,
        )

    async def check_bakong_payments_by_hash_list(
        self,
        db: AsyncSession,
        hash_list: list[str],
    ) -> BakongTransactionSyncResponse:
        """Batch check up to 50 transactions by full hash list and sync any matching DB records."""
        bakong_res = await self.bakong.check_transaction_by_hash_list(hash_list)
        stmt = select(Payment).where(Payment.bakong_hash.in_(hash_list))
        result = await db.execute(stmt)
        payments_by_hash = {p.bakong_hash: p for p in result.scalars().all() if p.bakong_hash}

        updated: list[Payment] = []
        items = bakong_res.get("data")
        if isinstance(items, list):
            for entry in items:
                if not isinstance(entry, dict):
                    continue
                tx_data = entry.get("data") if isinstance(entry.get("data"), dict) else entry
                h = entry.get("hash") or (tx_data.get("hash") if isinstance(tx_data, dict) else None)
                payment = payments_by_hash.get(h)
                if payment is None and isinstance(tx_data, dict) and tx_data.get("md5"):
                    payment = await self.get_payment_by_md5(db, str(tx_data["md5"]).lower())
                if payment and isinstance(tx_data, dict) and tx_data.get("toAccountId"):
                    self._apply_bakong_tx_to_payment(payment, tx_data, entry)
                    updated.append(payment)

        if updated:
            await db.commit()
            for p in updated:
                await db.refresh(p)

        used, limit = self._quota_meta()
        return BakongTransactionSyncResponse(
            bakong_response=bakong_res,
            updated_payments=[PaymentResponse.model_validate(p) for p in updated],
            daily_requests_used=used,
            daily_request_limit=limit,
        )

    async def check_bakong_payment_by_short_hash(
        self,
        db: AsyncSession,
        short_hash: str,
        amount: Decimal,
        currency: str,
    ) -> BakongTransactionSyncResponse:
        """Check transaction by 8-char short hash, amount, and currency."""
        bakong_res = await self.bakong.check_transaction_by_short_hash(
            short_hash=short_hash,
            amount=int(amount) if currency.upper() == "KHR" else float(amount),
            currency=currency,
        )
        payment, verification = await self._sync_single_tx_lookup(
            db,
            bakong_res,
            lookup_stmt=select(Payment).where(Payment.bakong_short_hash == short_hash),
        )
        used, limit = self._quota_meta()
        return BakongTransactionSyncResponse(
            bakong_response=bakong_res,
            verification=verification,
            payment=PaymentResponse.model_validate(payment) if payment else None,
            daily_requests_used=used,
            daily_request_limit=limit,
        )

    async def check_bakong_payment_by_instruction_ref(
        self,
        db: AsyncSession,
        instruction_ref: str,
    ) -> BakongTransactionSyncResponse:
        """Check transaction by Bakong instruction reference."""
        bakong_res = await self.bakong.check_transaction_by_instruction_ref(instruction_ref)
        payment, verification = await self._sync_single_tx_lookup(
            db,
            bakong_res,
            lookup_stmt=select(Payment).where(Payment.bakong_instruction_ref == instruction_ref),
        )
        used, limit = self._quota_meta()
        return BakongTransactionSyncResponse(
            bakong_response=bakong_res,
            verification=verification,
            payment=PaymentResponse.model_validate(payment) if payment else None,
            daily_requests_used=used,
            daily_request_limit=limit,
        )

    async def check_bakong_payment_by_external_ref(
        self,
        db: AsyncSession,
        external_ref: str,
    ) -> BakongTransactionSyncResponse:
        """Check transaction by Bakong external reference."""
        bakong_res = await self.bakong.check_transaction_by_external_ref(external_ref)
        payment, verification = await self._sync_single_tx_lookup(
            db,
            bakong_res,
            lookup_stmt=select(Payment).where(
                (Payment.bakong_external_ref == external_ref) | (Payment.order_id == external_ref)
            ),
        )
        used, limit = self._quota_meta()
        return BakongTransactionSyncResponse(
            bakong_response=bakong_res,
            verification=verification,
            payment=PaymentResponse.model_validate(payment) if payment else None,
            daily_requests_used=used,
            daily_request_limit=limit,
        )

    async def _sync_single_tx_lookup(
        self,
        db: AsyncSession,
        bakong_res: dict[str, Any],
        *,
        lookup_stmt: Any,
    ) -> tuple[Optional[Payment], Optional[PaymentVerificationResult]]:
        tx_data = bakong_res.get("data")
        payment = (await db.execute(lookup_stmt)).scalar_one_or_none()
        if payment is None and isinstance(tx_data, dict) and tx_data.get("md5"):
            payment = await self.get_payment_by_md5(db, str(tx_data["md5"]).lower())

        verification: Optional[PaymentVerificationResult] = None
        if payment is not None and bakong_res.get("responseCode") == 0 and isinstance(tx_data, dict):
            verification = self._apply_bakong_tx_to_payment(payment, tx_data, bakong_res)
            await db.commit()
            await db.refresh(payment)
        return payment, verification

    # ==========================================================================
    # Query Helpers
    # ==========================================================================

    async def get_payment_by_id(
        self,
        db: AsyncSession,
        payment_id: uuid.UUID,
    ) -> Optional[Payment]:
        result = await db.execute(select(Payment).where(Payment.id == payment_id))
        return result.scalar_one_or_none()

    async def get_payment_by_md5(
        self,
        db: AsyncSession,
        md5: str,
    ) -> Optional[Payment]:
        result = await db.execute(select(Payment).where(Payment.khqr_md5 == md5.lower()))
        return result.scalar_one_or_none()

    async def list_payments(
        self,
        db: AsyncSession,
        *,
        method: Optional[PaymentMethod] = None,
        status: Optional[PaymentStatus] = None,
        order_id: Optional[str] = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[int, list[Payment]]:
        filters = []
        if method is not None:
            filters.append(Payment.method == method)
        if status is not None:
            filters.append(Payment.status == status)
        if order_id is not None:
            filters.append(Payment.order_id == order_id)

        count_stmt = select(func.count(Payment.id)).where(*filters)
        total = int((await db.execute(count_stmt)).scalar_one())

        items_stmt = (
            select(Payment)
            .where(*filters)
            .order_by(desc(Payment.created_at))
            .limit(limit)
            .offset(offset)
        )
        items = list((await db.execute(items_stmt)).scalars().all())
        return total, items


payment_service = PaymentService()

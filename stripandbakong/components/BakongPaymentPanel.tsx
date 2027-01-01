"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  QrCode,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import {
  ApiError,
  cancelUnifiedPayment,
  createUnifiedPayment,
  getUnifiedPaymentStatus,
} from "@/lib/api";
import { formatKHR, formatUSD } from "@/lib/products";
import { useStore } from "@/lib/store";
import { Order, UnifiedPaymentResponse } from "@/lib/types";

interface BakongPaymentPanelProps {
  order: Order;
  onPaid: (details: {
    paymentId: string;
    transactionRef: string;
    khqrMd5: string;
    paidAt: string;
  }) => void;
  onAlreadyPaid?: () => void;
}

const USD_TO_KHR_RATE = 4050;
const EXPIRY_MINUTES = 5;

export function BakongPaymentPanel({
  order,
  onPaid,
  onAlreadyPaid,
}: BakongPaymentPanelProps) {
  const { accessToken } = useStore();
  const [currency, setCurrency] = useState<"USD" | "KHR">("USD");
  const [paymentData, setPaymentData] = useState<UnifiedPaymentResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [quotaInfo, setQuotaInfo] = useState<{ used: number; limit: number } | null>(
    null
  );
  const [paid, setPaid] = useState(order.status === "paid");

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const payableAmount =
    paymentData
      ? Number(paymentData.amount)
      : currency === "KHR"
      ? Math.max(100, Math.round(order.total * USD_TO_KHR_RATE))
      : order.total;

  const generateQr = useCallback(
    async (selectedCurrency: "USD" | "KHR") => {
      if (!accessToken) {
        setError("Please sign in to generate a Bakong KHQR code.");
        return;
      }
      setLoading(true);
      setError(null);
      setStatusMessage(null);
      try {
        // Section C: POST /api/payments — NO amount sent; Payment Service reads total from Order Service!
        const created = await createUnifiedPayment(accessToken, {
          orderId: order.id,
          method: "BAKONG",
          currency: selectedCurrency,
          expiresInMinutes: EXPIRY_MINUTES,
          description: `KhmerPayShop order ${order.id}`,
        });
        setPaymentData(created);
        if (created.expires_at) {
          const diff = Math.max(
            0,
            Math.floor((new Date(created.expires_at).getTime() - Date.now()) / 1000)
          );
          setSecondsLeft(diff);
        } else {
          setSecondsLeft(EXPIRY_MINUTES * 60);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setPaid(true);
          onAlreadyPaid?.();
          return;
        }
        setError(
          err instanceof Error
            ? err.message
            : "We couldn't generate a Bakong KHQR code right now. Please try again."
        );
      } finally {
        setLoading(false);
      }
    },
    [accessToken, onAlreadyPaid, order.id]
  );

  useEffect(() => {
    if (paid) return;
    const timer = setTimeout(() => {
      void generateQr(currency);
    }, 0);
    return () => clearTimeout(timer);
  }, [currency, generateQr, paid]);

  // Countdown timer
  useEffect(() => {
    if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
    if (!paymentData || paid) return;

    countdownTimerRef.current = setInterval(() => {
      setSecondsLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => {
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
    };
  }, [paymentData, paid]);

  const checkStatus = useCallback(
    async (force = false) => {
      if (!paymentData || paid || !accessToken) return;
      setChecking(true);
      setError(null);
      try {
        // Section C: GET /api/payments/{id}?refresh=true
        const res = await getUnifiedPaymentStatus(accessToken, paymentData.id, {
          refresh: true,
          force,
        });
        if (
          res.daily_requests_used !== null &&
          res.daily_request_limit !== null
        ) {
          setQuotaInfo({
            used: res.daily_requests_used,
            limit: res.daily_request_limit,
          });
        }

        if (res.status === "PAID") {
          setPaid(true);
          setStatusMessage("Payment received! Your order is now paid.");
          onPaid({
            paymentId: res.id,
            transactionRef: res.transaction_ref || res.khqr_md5 || res.id,
            khqrMd5: res.khqr_md5 || "",
            paidAt: res.paid_at || new Date().toISOString(),
          });
        } else if (res.status === "EXPIRED") {
          setSecondsLeft(0);
          setStatusMessage("This QR code has expired. Tap below to get a new one.");
        } else if (res.status === "FAILED" || res.status === "CANCELLED") {
          setError("This payment wasn't completed. Generate a new QR code to try again.");
        } else if (res.verification && !res.verification.verified) {
          setError(
            "The transfer amount or account didn't match this order. Please scan the current QR code."
          );
        } else if (res.cached) {
          setStatusMessage("Still waiting for your transfer — we'll check again shortly.");
        } else {
          setStatusMessage(
            "Not received yet — scan the QR code with your banking app to pay."
          );
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "We couldn't check your payment right now. Please try again."
        );
      } finally {
        setChecking(false);
      }
    },
    [accessToken, onPaid, paid, paymentData]
  );

  const isExpired = Boolean(paymentData) && !paid && secondsLeft === 0;

  // Spaced auto-polling respecting Bakong's 100 req/day quota
  useEffect(() => {
    if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    if (!paymentData || paid || isExpired) return;

    const intervalMs =
      Math.max(12, paymentData.recommended_poll_interval_seconds || 10) * 1000;
    pollTimerRef.current = setInterval(() => {
      void checkStatus(false);
    }, intervalMs);

    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, [paymentData, paid, isExpired, checkStatus]);

  const mins = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const secs = String(secondsLeft % 60).padStart(2, "0");

  if (paid) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6 text-center"
      >
        <CheckCircle2
          className="mx-auto h-12 w-12 text-emerald-600"
          aria-hidden="true"
        />
        <h3 className="mt-3 text-lg font-bold text-emerald-950">
          Payment Confirmed
        </h3>
        <p className="mt-1 text-sm text-emerald-800">
          {statusMessage || "Your Bakong KHQR payment has been received."}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Currency Switcher */}
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-slate-800">
          Choose Currency
        </legend>
        <div className="grid grid-cols-2 gap-3">
          {(["USD", "KHR"] as const).map((curr) => (
            <label
              key={curr}
              className={`flex min-h-[48px] cursor-pointer items-center justify-between rounded-xl border px-4 py-2.5 text-sm font-medium transition-colors ${
                currency === curr
                  ? "border-rose-600 bg-rose-50 text-rose-900"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <span className="flex items-center gap-2">
                <input
                  type="radio"
                  name="khqr_currency"
                  value={curr}
                  checked={currency === curr}
                  onChange={() => setCurrency(curr)}
                  className="accent-rose-600"
                />
                <span>{curr}</span>
              </span>
              <span className="font-mono text-xs text-slate-600">
                {curr === "USD"
                  ? formatUSD(order.total)
                  : formatKHR(Math.max(100, Math.round(order.total * USD_TO_KHR_RATE)))}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* KHQR Standee Card */}
      <div className="mx-auto max-w-sm overflow-hidden rounded-[1.75rem] border border-stone-200 bg-white shadow-[0_16px_40px_-20px_rgba(225,35,46,0.35)]">
        <div className="relative flex items-center justify-between bg-[#E1232E] px-5 py-4 text-white">
          <div className="flex items-center gap-2">
            <QrCode className="h-5 w-5" aria-hidden="true" />
            <span className="text-base font-extrabold tracking-[0.14em]">KHQR</span>
          </div>
          <div
            className={`tabular-nums inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono text-xs font-bold ${
              isExpired
                ? "bg-black/35 text-rose-100"
                : secondsLeft <= 60
                ? "bg-amber-400 text-slate-950"
                : "bg-black/25 text-white"
            }`}
            aria-label={`Time remaining ${mins} minutes ${secs} seconds`}
          >
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isExpired ? "EXPIRED" : `${mins}:${secs}`}</span>
          </div>
        </div>

        <div className="border-b-2 border-dashed border-stone-200 bg-stone-50/40 px-5 py-4">
          <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">
            {paymentData?.receiver_account || "Bakong Merchant"}
          </p>
          <p className="tabular-nums mt-1 text-3xl font-extrabold tracking-[-0.03em] text-slate-950">
            {currency === "USD" ? formatUSD(payableAmount) : formatKHR(payableAmount)}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-500">
            Bill · {paymentData?.bill_number || order.id}
          </p>
        </div>

        <div className="flex flex-col items-center justify-center p-6">
          {loading ? (
            <div className="flex h-56 w-56 flex-col items-center justify-center gap-2 rounded-xl bg-slate-50 text-sm text-slate-500">
              <RefreshCw
                className="h-6 w-6 animate-spin text-rose-600"
                aria-hidden="true"
              />
              <span>Generating your KHQR code...</span>
            </div>
          ) : isExpired ? (
            <div className="flex h-56 w-56 flex-col items-center justify-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-center">
              <Clock className="h-8 w-8 text-amber-600" aria-hidden="true" />
              <p className="text-sm font-semibold text-amber-950">
                This KHQR code has expired.
              </p>
              <button
                type="button"
                onClick={() => void generateQr(currency)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Generate New KHQR</span>
              </button>
            </div>
          ) : paymentData?.qr_image_base64 ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`data:image/png;base64,${paymentData.qr_image_base64}`}
                alt={`Dynamic Bakong KHQR code for ${
                  currency === "USD"
                    ? formatUSD(payableAmount)
                    : formatKHR(payableAmount)
                }`}
                className="h-56 w-56 rounded-xl border border-slate-100 bg-white p-2"
              />
              <p className="mt-3 text-center text-xs text-slate-500">
                Scan with ABA, ACLEDA, Bakong, Wing, or any KHQR banking app.
              </p>
            </>
          ) : null}
        </div>
      </div>

      {/* Actions & Quota Status */}
      {paymentData && !isExpired && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => void checkStatus(true)}
              disabled={checking}
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-rose-700 disabled:opacity-60"
            >
              <RefreshCw
                className={`h-4 w-4 ${checking ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              <span>{checking ? "Checking payment..." : "I've Paid — Check Status"}</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                if (accessToken && paymentData?.id) {
                  await cancelUnifiedPayment(accessToken, paymentData.id).catch(() => {});
                }
                void generateQr(currency);
              }}
              disabled={loading}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <span>New QR</span>
            </button>
          </div>

          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600"
          >
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              <span>
                {statusMessage ||
                  `Waiting for payment — checking automatically every ${Math.max(
                    12,
                    paymentData.recommended_poll_interval_seconds || 10
                  )} seconds.`}
              </span>
            </span>
            {quotaInfo && (
              <span className="font-mono text-slate-500">
                Checks today: {quotaInfo.used}/{quotaInfo.limit}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

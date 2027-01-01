"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { getStripeSessionStatus, getUnifiedPaymentStatus } from "@/lib/api";
import { formatFriendlyStatus } from "@/lib/friendly-messages";
import { formatUSD } from "@/lib/products";
import { useStore } from "@/lib/store";
import { BackendPaymentRecord, StripeSessionStatusResponse } from "@/lib/types";

function ReturnStatusContent() {
  const searchParams = useSearchParams();
  const sessionId = searchParams.get("session_id") || "";
  const paymentIdParam = searchParams.get("payment_id") || "";
  const orderIdParam = searchParams.get("order_id") || "";
  const { accessToken, updateOrderPayment, refreshOrders } = useStore();

  const [statusData, setStatusData] = useState<StripeSessionStatusResponse | null>(
    null
  );
  const [orderSynced, setOrderSynced] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const pollStatus = useCallback(async () => {
    if (!sessionId && !paymentIdParam) {
      setLoading(false);
      setError("We couldn't find your payment details. Please check your Orders page.");
      return;
    }
    try {
      let res: StripeSessionStatusResponse | null = null;
      let synced = false;

      if (sessionId) {
        // Check Stripe session status (read-only DB + optional Stripe snapshot)
        res = await getStripeSessionStatus(sessionId, true);
      }

      // Also call Section C GET /api/payments/{id} when signed in so Order Service sync runs if needed
      const resolvedPaymentId = paymentIdParam || res?.payment.id || "";
      if (accessToken && resolvedPaymentId) {
        try {
          const unified = await getUnifiedPaymentStatus(
            accessToken,
            resolvedPaymentId,
            { includeStripeSnapshot: true }
          );
          synced = unified.order_synced;
          setOrderSynced(synced);

          if (!res) {
            res = {
              session_id: unified.session_id || "",
              webhook_confirmed: unified.webhook_confirmed ?? unified.status === "PAID",
              stripe_session_status: unified.stripe_session_status,
              stripe_payment_status: unified.stripe_payment_status,
              payment: {
                id: unified.id,
                order_id: unified.order_id,
                amount: unified.amount,
                currency: unified.currency,
                method: unified.method === "BAKONG" ? "bakong_khqr" : "stripe",
                status: unified.status.toLowerCase() as BackendPaymentRecord["status"],
                transaction_ref: unified.transaction_ref,
                receiver_account: unified.receiver_account,
                bill_number: unified.bill_number,
                khqr_md5: unified.khqr_md5,
                bakong_hash: null,
                stripe_checkout_session_id: unified.session_id,
                stripe_payment_intent_id: null,
                expires_at: unified.expires_at,
                paid_at: unified.paid_at,
                created_at: unified.created_at,
                updated_at: unified.updated_at,
              },
            };
          }
        } catch {
          if (!res) {
            throw new Error("We couldn't check your payment status right now. Please try again.");
          }
        }
      }

      if (!res) {
        throw new Error("Please sign in to view your payment status.");
      }

      setStatusData(res);
      setError(null);

      const targetOrderId = orderIdParam || res.payment.order_id;
      if (res.webhook_confirmed && res.payment.status === "paid") {
        updateOrderPayment(targetOrderId, {
          status: "paid",
          paymentMethod: "stripe",
          paymentId: res.payment.id,
          stripeSessionId: res.session_id,
          transactionRef:
            res.payment.stripe_payment_intent_id ||
            res.payment.transaction_ref ||
            res.session_id,
          paidAt: res.payment.paid_at || new Date().toISOString(),
        });
        if (accessToken) {
          void refreshOrders().catch(() => {});
        }
      } else if (
        res.payment.status === "failed" ||
        res.payment.status === "expired" ||
        res.payment.status === "cancelled"
      ) {
        updateOrderPayment(targetOrderId, {
          status: res.payment.status,
          paymentMethod: "stripe",
          stripeSessionId: res.session_id,
        });
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "We couldn't confirm your payment status right now. Please try again."
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, orderIdParam, paymentIdParam, refreshOrders, sessionId, updateOrderPayment]);

  const isConfirmedPaid = Boolean(
    statusData?.webhook_confirmed && statusData.payment.status === "paid"
  );
  const isFailed = statusData?.payment.status === "failed";
  const isExpired = statusData?.payment.status === "expired";
  const isCancelled = statusData?.payment.status === "cancelled";
  const isTerminal = isConfirmedPaid || isFailed || isExpired || isCancelled;

  useEffect(() => {
    if (isTerminal) return;

    const initial = setTimeout(() => {
      void pollStatus();
    }, 0);
    const timer = setInterval(() => {
      void pollStatus();
    }, 3000);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, [pollStatus, isTerminal]);

  const retryOrderId = statusData?.payment.order_id || orderIdParam;

  return (
    <div className="mx-auto max-w-2xl px-4 py-12 sm:px-6 sm:py-16">
      <div className="surface-card rounded-[2rem] p-8 sm:p-10">
        {loading ? (
          <div className="flex flex-col items-center py-8 text-center">
            <RefreshCw
              className="h-10 w-10 animate-spin text-indigo-600"
              aria-hidden="true"
            />
            <h1 className="mt-4 text-xl font-bold text-slate-950">
              Confirming Your Payment...
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Please wait a moment while we verify your payment.
            </p>
          </div>
        ) : error ? (
          <div role="alert" className="space-y-4 text-center">
            <AlertCircle
              className="mx-auto h-12 w-12 text-red-600"
              aria-hidden="true"
            />
            <h1 className="text-xl font-bold text-slate-950">
              Couldn&apos;t Check Payment Status
            </h1>
            <p className="text-sm text-red-700">{error}</p>
            <Link
              href="/orders"
              className="inline-flex min-h-[44px] items-center rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white"
            >
              Go to Orders
            </Link>
          </div>
        ) : isConfirmedPaid && statusData ? (
          <div role="status" aria-live="polite" className="text-center">
            <CheckCircle2
              className="mx-auto h-14 w-14 text-emerald-600"
              aria-hidden="true"
            />
            <h1 className="mt-4 text-2xl font-bold text-slate-950">
              Payment Successful
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">
              {orderSynced
                ? "Thank you! Your payment has been confirmed and your order is now marked "
                : "Thank you! Your payment has been received and your order is now marked "}
              <strong className="text-emerald-700">Paid</strong>.
            </p>

            <dl className="mt-6 grid grid-cols-2 gap-3 rounded-2xl border border-stone-200/80 bg-stone-50/80 p-5 text-left text-sm">
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">
                  Order ID
                </dt>
                <dd className="mt-0.5 truncate font-mono font-semibold text-slate-900">
                  {statusData.payment.order_id}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">
                  Amount
                </dt>
                <dd className="tabular-nums mt-0.5 font-mono font-bold text-slate-950">
                  {formatUSD(Number(statusData.payment.amount))}
                </dd>
              </div>
              <div className="col-span-2 border-t border-stone-200/70 pt-3">
                <dt className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">
                  Transaction Ref
                </dt>
                <dd className="mt-0.5 truncate font-mono text-xs text-slate-800">
                  {statusData.payment.transaction_ref || statusData.session_id}
                </dd>
              </div>
            </dl>

            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Link
                href="/orders"
                className="inline-flex min-h-[48px] items-center rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                See Paid Order
              </Link>
              <Link
                href="/"
                className="inline-flex min-h-[48px] items-center rounded-xl border border-slate-200 px-6 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Back to Shop
              </Link>
            </div>
          </div>
        ) : (isFailed || isExpired || isCancelled) && statusData ? (
          <div role="alert" className="text-center">
            <ShieldAlert
              className="mx-auto h-14 w-14 text-red-600"
              aria-hidden="true"
            />
            <h1 className="mt-4 text-2xl font-bold text-slate-950">
              {isExpired
                ? "Payment Session Expired"
                : isCancelled
                ? "Payment Cancelled"
                : "Payment Failed"}
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">
              Your order{" "}
              <span className="font-mono font-semibold">
                {statusData.payment.order_id}
              </span>{" "}
              is still unpaid. You can try again with Bakong KHQR or Stripe.
            </p>
            <div className="mt-6 flex justify-center gap-3">
              <Link
                href={`/checkout/${encodeURIComponent(retryOrderId)}?${
                  isExpired ? "expired=true" : isCancelled ? "cancelled=true" : "failed=true"
                }`}
                className="inline-flex min-h-[48px] items-center rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                Try Payment Again
              </Link>
              <Link
                href="/orders"
                className="inline-flex min-h-[48px] items-center rounded-xl border border-slate-200 px-6 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                View Orders
              </Link>
            </div>
          </div>
        ) : (
          <div role="status" aria-live="polite" className="space-y-5 text-center">
            <Clock
              className="mx-auto h-14 w-14 text-amber-500"
              aria-hidden="true"
            />
            <div>
              <h1 className="text-2xl font-bold text-slate-950">
                Confirming Your Payment
              </h1>
              <p className="mt-2 text-sm text-slate-600">
                Your payment provider is finalizing this transaction. This page will
                update automatically as soon as confirmation arrives.
              </p>
            </div>

            {statusData && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-left text-xs text-amber-950">
                <p className="font-semibold">
                  Current status:{" "}
                  <span className="font-semibold text-amber-900">
                    {formatFriendlyStatus(statusData.payment.status)}
                  </span>
                </p>
                <details className="mt-2">
                  <summary className="cursor-pointer font-medium text-amber-800 hover:underline">
                    Testing locally? Show developer webhook command
                  </summary>
                  <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-900 p-2.5 font-mono text-[11px] text-slate-100">
                    stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,payment_intent.succeeded,payment_intent.payment_failed,payment_intent.canceled --forward-to http://localhost:8000/api/payments/webhooks/stripe
                  </pre>
                </details>
              </div>
            )}

            <div className="flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => void pollStatus()}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Check Status Again</span>
              </button>
              <Link
                href="/orders"
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>View Orders</span>
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function PaymentReturnPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-2xl px-4 py-12 text-center text-sm text-slate-500">
          Verifying return session...
        </div>
      }
    >
      <ReturnStatusContent />
    </Suspense>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  CheckCircle2,
  CreditCard,
  Package,
  QrCode,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { listBackendPayments } from "@/lib/api";
import {
  formatFriendlyPaymentMethod,
  formatFriendlyStatus,
} from "@/lib/friendly-messages";
import { formatUSD, resolveProductImage } from "@/lib/products";
import { useStore } from "@/lib/store";
import { BackendPaymentRecord } from "@/lib/types";

export default function OrdersPage() {
  const {
    user,
    accessToken,
    products,
    orders,
    refreshOrders,
    updateOrderPayment,
    hydrated,
  } = useStore();
  const [backendPayments, setBackendPayments] = useState<BackendPaymentRecord[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const syncWithBackend = useCallback(async () => {
    setSyncing(true);
    setSyncError(null);
    const errors: string[] = [];

    if (accessToken) {
      try {
        await refreshOrders();
      } catch (err) {
        errors.push(
          err instanceof Error
            ? err.message
            : "We couldn't refresh your orders right now."
        );
      }
    }

    try {
      const res = await listBackendPayments();
      setBackendPayments(res.items);

      for (const payment of res.items) {
        if (payment.status === "paid") {
          updateOrderPayment(payment.order_id, {
            status: "paid",
            paymentMethod: payment.method,
            paymentId: payment.id,
            transactionRef:
              payment.bakong_hash ||
              payment.stripe_payment_intent_id ||
              payment.transaction_ref ||
              undefined,
            paidAt: payment.paid_at || payment.updated_at,
          });
        } else if (
          payment.status === "failed" ||
          payment.status === "expired" ||
          payment.status === "cancelled"
        ) {
          updateOrderPayment(payment.order_id, {
            paymentMethod: payment.method,
            paymentId: payment.id,
          });
        }
      }
    } catch (err) {
      errors.push(
        err instanceof Error
          ? err.message
          : "We couldn't load your payment history right now."
      );
    }

    if (errors.length > 0) {
      setSyncError(errors[0]);
    }
    setSyncing(false);
  }, [accessToken, refreshOrders, updateOrderPayment]);

  useEffect(() => {
    if (!hydrated) return;
    let active = true;
    const timer = setTimeout(() => {
      if (active) {
        void syncWithBackend();
      }
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [hydrated, syncWithBackend]);

  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-8 sm:px-6 sm:py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-indigo-600">
            Order &amp; Payment History
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-[-0.025em] text-slate-950 sm:text-3xl">
            My Orders &amp; Payments
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Track your orders and payment status in real time.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void syncWithBackend()}
          disabled={syncing}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-stone-200 bg-white px-4 py-2 text-sm font-semibold text-slate-800 shadow-xs transition-colors hover:bg-stone-50 disabled:opacity-60"
        >
          <RefreshCw
            className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          <span>{syncing ? "Syncing..." : "Refresh"}</span>
        </button>
      </div>

      {syncError && (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          {syncError}
        </div>
      )}

      {/* Customer Orders from Spring Boot Order Service */}
      <section aria-label="Customer orders" className="space-y-4">
        <h2 className="text-lg font-bold text-slate-950">
          Your Orders
        </h2>
        {!user || !accessToken ? (
          <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
            <p className="text-sm text-slate-600">
              Sign in to view your orders and payment history.
            </p>
            <Link
              href="/login?next=/orders"
              className="mt-5 inline-flex min-h-[44px] items-center rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Sign In
            </Link>
          </div>
        ) : orders.length === 0 ? (
          <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
            <Package
              className="mx-auto h-10 w-10 text-slate-300"
              aria-hidden="true"
            />
            <p className="mt-3 text-sm text-slate-600">
              You haven&apos;t placed any orders yet.
            </p>
            <Link
              href="/"
              className="mt-5 inline-flex min-h-[44px] items-center rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Start Shopping
            </Link>
          </div>
        ) : (
          <ul className="space-y-4">
            {orders.map((order) => (
              <li
                key={order.id}
                className="surface-card rounded-2xl p-6 transition-shadow hover:shadow-md"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 flex-1 items-start gap-3.5">
                    {order.items.length > 0 && (
                      <div className="hidden shrink-0 -space-x-2.5 pt-0.5 sm:flex">
                        {order.items.slice(0, 3).map((item) => {
                          const matched = products.find(
                            (p) => p.id === item.productId
                          );
                          return (
                            <div
                              key={item.productId}
                              className="relative h-11 w-11 overflow-hidden rounded-xl border-2 border-white bg-stone-100 shadow-xs ring-1 ring-stone-200/80"
                            >
                              <Image
                                src={resolveProductImage(
                                  item.productId,
                                  matched?.sku,
                                  matched?.imageUrl
                                )}
                                alt={item.name}
                                fill
                                sizes="44px"
                                className="object-cover object-center"
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="rounded-md bg-stone-100 px-2 py-0.5 font-mono text-xs font-bold text-slate-900">
                        {order.id}
                      </span>
                      {order.status === "paid" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-0.5 text-xs font-bold text-emerald-800">
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Paid</span>
                        </span>
                      ) : order.status === "failed" || order.status === "cancelled" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-3 py-0.5 text-xs font-bold text-red-800">
                          <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{formatFriendlyStatus(order.status)}</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-0.5 text-xs font-bold text-amber-800">
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-600" />
                          <span>Waiting for payment</span>
                        </span>
                      )}
                      {order.paymentMethod && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                          {order.paymentMethod === "bakong_khqr" ? (
                            <QrCode className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                          ) : (
                            <CreditCard className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
                          )}
                          <span>
                            {order.paymentMethod === "bakong_khqr"
                              ? "Bakong KHQR"
                              : "Stripe"}
                          </span>
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {order.items
                        .map((i) => `${i.name} ×${i.quantity}`)
                        .join(", ")}
                    </p>
                    {order.transactionRef && (
                      <p className="mt-1 font-mono text-xs text-slate-600">
                        Ref: {order.transactionRef}
                      </p>
                    )}
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <span className="tabular-nums font-mono text-lg font-bold text-slate-950">
                      {formatUSD(order.total)}
                    </span>
                    {order.status !== "paid" && (
                      <Link
                        href={`/checkout/${encodeURIComponent(order.id)}`}
                        className="inline-flex min-h-[42px] items-center rounded-full bg-indigo-600 px-5 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700"
                      >
                        Pay Now
                      </Link>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* PostgreSQL Payment Records Table */}
      <section className="surface-card overflow-hidden rounded-3xl">
        <div className="border-b border-stone-200/80 bg-stone-50/60 px-6 py-4">
          <h2 className="text-sm font-bold uppercase tracking-[0.08em] text-slate-600">
            Payment Transactions
          </h2>
        </div>
        {backendPayments.length === 0 ? (
          <p className="px-6 py-6 text-sm text-slate-500">
            No payment transactions yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <caption className="sr-only">
                Payments persisted in PostgreSQL across Bakong KHQR and Stripe
              </caption>
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-600">
                <tr>
                  <th scope="col" className="px-5 py-3">Order</th>
                  <th scope="col" className="px-5 py-3">Method</th>
                  <th scope="col" className="px-5 py-3">Amount</th>
                  <th scope="col" className="px-5 py-3">Status</th>
                  <th scope="col" className="px-5 py-3">Transaction Ref</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {backendPayments.map((p) => (
                  <tr key={p.id}>
                    <th scope="row" className="max-w-[200px] truncate px-5 py-3 font-mono font-medium text-slate-900">
                      {p.order_id}
                    </th>
                    <td className="px-5 py-3 text-slate-700">
                      {formatFriendlyPaymentMethod(p.method)}
                    </td>
                    <td className="px-5 py-3 font-mono text-slate-900">
                      {p.amount} {p.currency}
                    </td>
                    <td className="px-5 py-3">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          p.status === "paid"
                            ? "bg-emerald-100 text-emerald-800"
                            : p.status === "failed" || p.status === "cancelled" || p.status === "expired"
                            ? "bg-red-100 text-red-800"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {formatFriendlyStatus(p.status)}
                      </span>
                    </td>
                    <td className="max-w-[220px] truncate px-5 py-3 font-mono text-xs text-slate-600">
                      {p.transaction_ref || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

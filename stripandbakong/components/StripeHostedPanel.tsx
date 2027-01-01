"use client";

import { useState } from "react";
import { AlertCircle, ExternalLink, Loader2, Lock } from "lucide-react";
import {
  ApiError,
  createStripeCheckoutSession,
  createUnifiedPayment,
} from "@/lib/api";
import { formatUSD } from "@/lib/products";
import { useStore } from "@/lib/store";
import { Order } from "@/lib/types";

interface StripeHostedPanelProps {
  order: Order;
  useUnifiedApi?: boolean;
  onSessionCreated?: (details: { paymentId: string; sessionId: string }) => void;
  onAlreadyPaid?: () => void;
}

export function StripeHostedPanel({
  order,
  useUnifiedApi = false,
  onSessionCreated,
  onAlreadyPaid,
}: StripeHostedPanelProps) {
  const { accessToken } = useStore();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRedirect = async () => {
    setLoading(true);
    setError(null);
    try {
      if (useUnifiedApi) {
        if (!accessToken) {
          throw new Error("Please sign in to pay by card.");
        }
        const created = await createUnifiedPayment(accessToken, {
          orderId: order.id,
          method: "STRIPE",
          uiMode: "hosted_page",
          customerEmail: order.customerEmail,
          description: `KhmerPayShop order ${order.id}`,
        });
        if (!created.checkout_url || !created.session_id) {
          throw new Error("We couldn't open Stripe checkout right now. Please try again.");
        }
        onSessionCreated?.({
          paymentId: created.id,
          sessionId: created.session_id,
        });
        window.location.href = created.checkout_url;
      } else {
        const created = await createStripeCheckoutSession({
          orderId: order.id,
          uiMode: "hosted_page",
          currency: order.currency,
          customerEmail: order.customerEmail,
          items: order.items,
        });
        if (!created.checkout_url) {
          throw new Error("We couldn't open Stripe checkout right now. Please try again.");
        }
        onSessionCreated?.({
          paymentId: created.payment.id,
          sessionId: created.session_id,
        });
        window.location.href = created.checkout_url;
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        onAlreadyPaid?.();
        return;
      }
      setError(
        err instanceof Error
          ? err.message
          : "We couldn't open Stripe checkout right now. Please try again."
      );
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5 text-sm text-slate-700">
        <p className="font-semibold text-slate-950">Stripe Hosted Checkout</p>
        <p className="mt-1.5 text-xs leading-5 text-slate-600">
          You will be redirected to Stripe&apos;s secure payment page to pay{" "}
          <strong className="font-mono text-slate-900">{formatUSD(order.total)}</strong>.
          If you cancel, you&apos;ll return here and can try again anytime.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <button
        type="button"
        onClick={() => void handleRedirect()}
        disabled={loading}
        className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-base font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:opacity-60"
      >
        {loading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Redirecting to Stripe...</span>
          </>
        ) : (
          <>
            <Lock className="h-4 w-4" aria-hidden="true" />
            <span>Continue to Stripe Checkout ({formatUSD(order.total)})</span>
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
          </>
        )}
      </button>
    </div>
  );
}

"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckoutElementsProvider,
  PaymentElement,
  useCheckoutElements,
} from "@stripe/react-stripe-js/checkout";
import { AlertCircle, CreditCard, Loader2, Lock, RefreshCw } from "lucide-react";
import {
  ApiError,
  createStripeCheckoutSession,
  createUnifiedPayment,
  fetchStripeConfig,
} from "@/lib/api";
import { formatUSD } from "@/lib/products";
import { useStore } from "@/lib/store";
import { getStripePromise } from "@/lib/stripe";
import { Order } from "@/lib/types";

interface StripeElementsPanelProps {
  order: Order;
  useUnifiedApi?: boolean;
  onSessionCreated?: (details: { paymentId: string; sessionId: string }) => void;
  onAlreadyPaid?: () => void;
}

function ElementsPayForm({
  order,
  onRetrySession,
}: {
  order: Order;
  onRetrySession: () => void;
}) {
  const result = useCheckoutElements();
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (result.type === "loading") {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-600">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-600" aria-hidden="true" />
        <span>Loading card form...</span>
      </div>
    );
  }

  if (result.type === "error") {
    return (
      <div
        role="alert"
        className="space-y-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
      >
        <div className="flex items-start gap-2.5">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>We couldn&apos;t load the card form right now. Please try again.</span>
        </div>
        <button
          type="button"
          onClick={onRetrySession}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Start Fresh Payment Attempt</span>
        </button>
      </div>
    );
  }

  const { checkout } = result;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const confirmRes = await checkout.confirm(
        checkout.email ? undefined : { email: order.customerEmail }
      );
      if (confirmRes.type === "error") {
        setErrorMsg(confirmRes.error.message || "Payment could not be completed.");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Unexpected payment error.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5" aria-label="Stripe Elements payment">
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <PaymentElement options={{ layout: "tabs" }} />
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold">Payment declined or failed — you can try again:</p>
            <p>{errorMsg}</p>
          </div>
        </div>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-base font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:opacity-60"
      >
        {submitting ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Processing payment...</span>
          </>
        ) : (
          <>
            <Lock className="h-4 w-4" aria-hidden="true" />
            <span>Pay {formatUSD(order.total)}</span>
          </>
        )}
      </button>

      <details className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-600">
        <summary className="cursor-pointer font-semibold text-slate-800">
          Stripe Test Mode Cards (Success, Declined, 3DS Authentication)
        </summary>
        <ul className="mt-2 space-y-1.5 font-mono">
          <li>
            <span className="font-sans font-medium text-emerald-700">Success:</span>{" "}
            4242 4242 4242 4242 (any future exp, any 3-digit CVC)
          </li>
          <li>
            <span className="font-sans font-medium text-red-700">Declined:</span>{" "}
            4000 0000 0000 0002
          </li>
          <li>
            <span className="font-sans font-medium text-amber-700">3DS Auth Required:</span>{" "}
            4000 0027 6000 3184
          </li>
        </ul>
      </details>
    </form>
  );
}

export function StripeElementsPanel({
  order,
  useUnifiedApi = false,
  onSessionCreated,
  onAlreadyPaid,
}: StripeElementsPanelProps) {
  const { accessToken } = useStore();
  const [sessionInfo, setSessionInfo] = useState<{
    paymentId: string;
    sessionId: string;
    clientSecret: string;
  } | null>(null);
  const [publishableKey, setPublishableKey] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const itemsRef = useRef(order.items);
  const onSessionCreatedRef = useRef(onSessionCreated);
  const onAlreadyPaidRef = useRef(onAlreadyPaid);

  useEffect(() => {
    itemsRef.current = order.items;
  }, [order.items]);

  useEffect(() => {
    onSessionCreatedRef.current = onSessionCreated;
  }, [onSessionCreated]);

  useEffect(() => {
    onAlreadyPaidRef.current = onAlreadyPaid;
  }, [onAlreadyPaid]);

  useEffect(() => {
    let active = true;
    async function init() {
      setLoading(true);
      setError(null);
      try {
        const cfg = await fetchStripeConfig();
        const pk =
          cfg.publishable_key || process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || "";
        if (!cfg.configured || !pk) {
          throw new Error(
            "Card payment is temporarily unavailable. Please try again or choose Bakong KHQR."
          );
        }

        if (useUnifiedApi) {
          if (!accessToken) {
            throw new Error("Please sign in to pay by card.");
          }
          const created = await createUnifiedPayment(accessToken, {
            orderId: order.id,
            method: "STRIPE",
            uiMode: "elements",
            customerEmail: order.customerEmail,
            description: `KhmerPayShop order ${order.id}`,
          });
          if (!created.client_secret || !created.session_id) {
            throw new Error(
              "We couldn't start your card payment right now. Please try again."
            );
          }
          if (!active) return;
          setPublishableKey(created.publishable_key || pk);
          setSessionInfo({
            paymentId: created.id,
            sessionId: created.session_id,
            clientSecret: created.client_secret,
          });
          onSessionCreatedRef.current?.({
            paymentId: created.id,
            sessionId: created.session_id,
          });
        } else {
          const created = await createStripeCheckoutSession({
            orderId: order.id,
            uiMode: "elements",
            currency: order.currency,
            customerEmail: order.customerEmail,
            items: itemsRef.current,
          });
          if (!created.client_secret) {
            throw new Error(
              "We couldn't start your card payment right now. Please try again."
            );
          }
          if (!active) return;
          setPublishableKey(pk);
          setSessionInfo({
            paymentId: created.payment.id,
            sessionId: created.session_id,
            clientSecret: created.client_secret,
          });
          onSessionCreatedRef.current?.({
            paymentId: created.payment.id,
            sessionId: created.session_id,
          });
        }
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.status === 409) {
          onAlreadyPaidRef.current?.();
          return;
        }
        setError(
          err instanceof Error
            ? err.message
            : "Card payment is currently unavailable. Please try again."
        );
      } finally {
        if (active) setLoading(false);
      }
    }
    const timer = setTimeout(() => {
      if (active) void init();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [accessToken, attempt, order.currency, order.customerEmail, order.id, useUnifiedApi]);

  const stripePromise = useMemo(
    () => (publishableKey ? getStripePromise(publishableKey) : null),
    [publishableKey]
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-600">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-600" aria-hidden="true" />
        <span>Preparing secure card form...</span>
      </div>
    );
  }

  if (error || !sessionInfo?.clientSecret || !stripePromise) {
    return (
      <div
        role="alert"
        className="space-y-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
      >
        <div className="flex items-start gap-2.5">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Card payment unavailable</p>
            <p className="mt-1">
              {error || "Please try again or choose Bakong KHQR."}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Try Again</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between rounded-xl bg-indigo-50/70 px-4 py-2.5 text-xs text-indigo-900">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <CreditCard className="h-4 w-4 text-indigo-600" aria-hidden="true" />
          <span>Card Payment · Stripe Elements</span>
        </span>
        <span className="font-mono text-[11px] text-indigo-700">
          {sessionInfo.sessionId.slice(0, 18)}...
        </span>
      </div>

      <CheckoutElementsProvider
        key={sessionInfo.sessionId}
        stripe={stripePromise}
        options={{
          clientSecret: sessionInfo.clientSecret,
          elementsOptions: {
            appearance: {
              theme: "stripe",
              variables: {
                colorPrimary: "#4f46e5",
                colorBackground: "#ffffff",
                colorText: "#0f172a",
                colorDanger: "#dc2626",
                borderRadius: "10px",
                fontFamily: "system-ui, -apple-system, sans-serif",
              },
            },
          },
        }}
      >
        <ElementsPayForm
          order={order}
          onRetrySession={() => setAttempt((n) => n + 1)}
        />
      </CheckoutElementsProvider>
    </div>
  );
}

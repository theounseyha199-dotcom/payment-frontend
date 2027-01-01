"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  EmbeddedCheckout,
  EmbeddedCheckoutProvider,
} from "@stripe/react-stripe-js";
import { AlertCircle, Loader2, RefreshCw } from "lucide-react";
import {
  ApiError,
  createStripeCheckoutSession,
  createUnifiedPayment,
  fetchStripeConfig,
} from "@/lib/api";
import { useStore } from "@/lib/store";
import { getStripePromise } from "@/lib/stripe";
import { Order } from "@/lib/types";

interface StripeEmbeddedPanelProps {
  order: Order;
  useUnifiedApi?: boolean;
  onSessionCreated?: (details: { paymentId: string; sessionId: string }) => void;
  onAlreadyPaid?: () => void;
}

export function StripeEmbeddedPanel({
  order,
  useUnifiedApi = false,
  onSessionCreated,
  onAlreadyPaid,
}: StripeEmbeddedPanelProps) {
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
            uiMode: "embedded_page",
            customerEmail: order.customerEmail,
            description: `KhmerPayShop order ${order.id}`,
          });
          if (!created.client_secret || !created.session_id) {
            throw new Error(
              "We couldn't start checkout right now. Please try again."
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
            uiMode: "embedded_page",
            currency: order.currency,
            customerEmail: order.customerEmail,
            items: itemsRef.current,
          });
          if (!created.client_secret) {
            throw new Error(
              "We couldn't start checkout right now. Please try again."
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
            : "Embedded checkout is currently unavailable. Please try again."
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
        <span>Loading secure checkout...</span>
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
            <p className="font-semibold">Checkout unavailable</p>
            <p className="mt-1">{error || "Please try again or choose Bakong KHQR."}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setAttempt((a) => a + 1)}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Try Again</span>
        </button>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white p-2">
      <EmbeddedCheckoutProvider
        key={sessionInfo.sessionId}
        stripe={stripePromise}
        options={{ clientSecret: sessionInfo.clientSecret }}
      >
        <EmbeddedCheckout />
      </EmbeddedCheckoutProvider>
    </div>
  );
}

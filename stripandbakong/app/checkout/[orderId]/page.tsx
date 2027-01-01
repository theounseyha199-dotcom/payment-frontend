"use client";

import { Suspense, use, useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  CreditCard,
  Loader2,
  QrCode,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import { BakongPaymentPanel } from "@/components/BakongPaymentPanel";
import { StripeElementsPanel } from "@/components/StripeElementsPanel";
import { StripeEmbeddedPanel } from "@/components/StripeEmbeddedPanel";
import { StripeFormPanel } from "@/components/StripeFormPanel";
import { StripeHostedPanel } from "@/components/StripeHostedPanel";
import { fetchSpringOrderById } from "@/lib/api";
import { formatUSD, resolveProductImage } from "@/lib/products";
import { useStore } from "@/lib/store";
import { Order, StripeUIMode } from "@/lib/types";

type SelectedMethod = "bakong_khqr" | "stripe";

const STRIPE_MODE_OPTIONS: ReadonlyArray<{
  id: StripeUIMode;
  label: string;
  component: string;
  desc: string;
}> = [
  {
    id: "elements",
    label: "Custom Elements",
    component: "elements",
    desc: "Styled card inputs built directly into your page",
  },
  {
    id: "form",
    label: "Embedded Form",
    component: "form",
    desc: "Pre-built Stripe payment form inside your layout",
  },
  {
    id: "embedded_page",
    label: "Embedded Checkout",
    component: "embedded_page",
    desc: "Full Stripe checkout page embedded on your site",
  },
  {
    id: "hosted_page",
    label: "Stripe Hosted Page",
    component: "hosted_page",
    desc: "Redirect to Stripe's hosted checkout website",
  },
];

function CustomCheckoutContent({
  params,
}: {
  params: Promise<{ orderId: string }>;
}) {
  const { orderId } = use(params);
  const decodedOrderId = decodeURIComponent(orderId);
  const searchParams = useSearchParams();
  const cancelledFlag = searchParams.get("cancelled") === "true";
  const failedFlag = searchParams.get("failed") === "true";
  const expiredFlag = searchParams.get("expired") === "true";

  const {
    accessToken,
    user,
    customer,
    products,
    getOrder,
    updateOrderPayment,
    refreshProfile,
    hydrated,
  } = useStore();

  const [method, setMethod] = useState<SelectedMethod>("bakong_khqr");
  const [stripeMode, setStripeMode] = useState<StripeUIMode>("elements");
  const [liveOrder, setLiveOrder] = useState<Order | null>(null);
  const [loadingOrder, setLoadingOrder] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  const localOrder = getOrder(decodedOrderId);
  const localOrderRef = useRef(localOrder);
  const productsRef = useRef(products);
  const customerRef = useRef(customer);
  const userRef = useRef(user);
  const hasLoadedOnceRef = useRef(false);

  useEffect(() => {
    localOrderRef.current = localOrder;
  }, [localOrder]);

  useEffect(() => {
    productsRef.current = products;
  }, [products]);

  useEffect(() => {
    customerRef.current = customer;
  }, [customer]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const loadAuthoritativeOrder = useCallback(async () => {
    if (!accessToken) {
      setLoadingOrder(false);
      return;
    }
    if (!hasLoadedOnceRef.current) {
      setLoadingOrder(true);
    }
    setLoadError(null);
    try {
      const springOrder = await fetchSpringOrderById(accessToken, decodedOrderId);
      const productsById = new Map(productsRef.current.map((p) => [p.id, p]));
      const fallback = localOrderRef.current;
      const activeCustomer = customerRef.current;
      const activeUser = userRef.current;

      const mapped: Order = {
        id: springOrder.orderId,
        customerId: springOrder.customerId,
        businessId: springOrder.businessId,
        deliveryAddress: springOrder.deliveryAddress || "Phnom Penh, Cambodia",
        customerEmail:
          activeCustomer?.email || activeUser?.email || fallback?.customerEmail || "",
        customerName:
          (activeCustomer
            ? `${activeCustomer.givenName} ${activeCustomer.familyName}`.trim()
            : "") ||
          activeUser?.name ||
          fallback?.customerName ||
          "Customer",
        items:
          springOrder.items && springOrder.items.length > 0
            ? springOrder.items.map((item) => ({
                productId: item.productId,
                name:
                  productsById.get(item.productId)?.name ||
                  fallback?.items.find((i) => i.productId === item.productId)?.name ||
                  `Product ${item.productId.slice(0, 8)}`,
                unitAmount: Number(item.unitPrice),
                quantity: item.quantity,
              }))
            : fallback?.items || [],
        total: Number(springOrder.total),
        currency: "USD",
        status:
          springOrder.status.toUpperCase() === "PAID" ||
          springOrder.status.toUpperCase() === "APPROVED"
            ? "paid"
            : springOrder.status.toUpperCase() === "CANCELLED"
            ? "cancelled"
            : "pending",
        paymentId: springOrder.paymentId || fallback?.paymentId,
        transactionRef: springOrder.paymentId || fallback?.transactionRef,
        paymentMethod: fallback?.paymentMethod,
        createdAt: springOrder.createdAt || new Date().toISOString(),
      };
      hasLoadedOnceRef.current = true;
      setLiveOrder(mapped);
      if (mapped.status === "paid") {
        updateOrderPayment(decodedOrderId, {
          status: "paid",
          paymentId: mapped.paymentId,
          transactionRef: mapped.transactionRef,
        });
      }
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : "We couldn't load your order right now. Please try again."
      );
    } finally {
      setLoadingOrder(false);
    }
  }, [accessToken, decodedOrderId, updateOrderPayment]);

  useEffect(() => {
    if (!hydrated) return;
    const timer = setTimeout(() => {
      if (accessToken && !customerRef.current) {
        void refreshProfile();
      }
      void loadAuthoritativeOrder();
    }, 0);
    return () => clearTimeout(timer);
  }, [hydrated, accessToken, refreshProfile, loadAuthoritativeOrder]);

  const order = liveOrder || localOrder;

  const handleBakongPaid = useCallback(
    (details: {
      paymentId: string;
      transactionRef: string;
      khqrMd5: string;
      paidAt: string;
    }) => {
      updateOrderPayment(decodedOrderId, {
        status: "paid",
        paymentMethod: "bakong_khqr",
        paymentId: details.paymentId,
        transactionRef: details.transactionRef,
        khqrMd5: details.khqrMd5,
        paidAt: details.paidAt,
      });
      setLiveOrder((prev) =>
        prev
          ? {
              ...prev,
              status: "paid",
              paymentMethod: "bakong_khqr",
              paymentId: details.paymentId,
              transactionRef: details.transactionRef,
              paidAt: details.paidAt,
            }
          : prev
      );
    },
    [decodedOrderId, updateOrderPayment]
  );

  const handleStripeSessionCreated = useCallback(
    (details: { paymentId: string; sessionId: string }) => {
      updateOrderPayment(decodedOrderId, {
        paymentMethod: "stripe",
        paymentId: details.paymentId,
        stripeSessionId: details.sessionId,
      });
    },
    [decodedOrderId, updateOrderPayment]
  );

  const handleAlreadyPaid = useCallback(() => {
    void loadAuthoritativeOrder();
  }, [loadAuthoritativeOrder]);

  if (!hydrated || loadingOrder) {
    return (
      <div className="mx-auto flex max-w-5xl items-center justify-center gap-2 px-4 py-16 text-sm text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-600" aria-hidden="true" />
        <span>Loading your order...</span>
      </div>
    );
  }

  if (!accessToken || !user) {
    return (
      <div className="mx-auto max-w-xl px-4 py-14 text-center">
        <div className="rounded-3xl border border-slate-200 bg-white p-10 shadow-sm">
          <h1 className="text-xl font-bold text-slate-950">Sign In to Continue</h1>
          <p className="mt-2 text-sm text-slate-600">
            Please sign in to view your order and complete payment.
          </p>
          <Link
            href={`/login?next=${encodeURIComponent(`/checkout/${decodedOrderId}`)}`}
            className="mt-6 inline-flex min-h-[48px] items-center rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Sign In
          </Link>
        </div>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-12 text-center">
        <div className="rounded-3xl border border-slate-200 bg-white p-10 shadow-sm">
          <h1 className="text-xl font-bold text-slate-950">Order not found</h1>
          <p className="mt-2 text-sm text-slate-600">
            {loadError || (
              <>
                We couldn&apos;t find order{" "}
                <code className="font-mono">{decodedOrderId}</code>.
              </>
            )}
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Back to Shop
            </Link>
            <Link
              href="/orders"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              View Orders
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const retryReason = cancelledFlag
    ? "Your previous payment was cancelled. Choose Bakong KHQR or Stripe below to try again."
    : failedFlag
    ? "Your previous payment failed. Choose a payment method below to try again."
    : expiredFlag
    ? "Your previous payment session expired. Start a fresh payment attempt below."
    : null;

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6 sm:py-10">
      {/* Checkout Progress */}
      <nav aria-label="Checkout progress" className="flex flex-wrap items-center gap-2 text-xs font-semibold">
        <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3.5 py-1.5 text-emerald-800">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
          <span>Cart &amp; Order</span>
        </span>
        <span className="text-stone-300" aria-hidden="true">—</span>
        <span
          className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 ${
            order.status === "paid"
              ? "border border-emerald-200 bg-emerald-50 text-emerald-800"
              : "bg-slate-950 text-white"
          }`}
        >
          {order.status === "paid" ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
          ) : (
            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-white text-[10px] font-bold text-slate-950">
              2
            </span>
          )}
          <span>Payment</span>
        </span>
        <span className="text-stone-300" aria-hidden="true">—</span>
        <span
          className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 ${
            order.status === "paid"
              ? "bg-emerald-600 text-white"
              : "border border-stone-200 bg-white text-slate-500"
          }`}
        >
          {order.status === "paid" ? (
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-stone-200 text-[10px] font-bold text-slate-600">
              3
            </span>
          )}
          <span>Paid Receipt</span>
        </span>
      </nav>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link
            href="/orders"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-950"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Orders</span>
          </Link>
          <h1 className="mt-1 text-2xl font-bold tracking-[-0.025em] text-slate-950 sm:text-3xl">
            Checkout &amp; Payment
          </h1>
          <p className="mt-0.5 text-sm text-slate-600">
            Order{" "}
            <span className="rounded-md bg-stone-100 px-1.5 py-0.5 font-mono text-xs font-semibold text-slate-800">
              {order.id}
            </span>{" "}
            · Verified order total.
          </p>
        </div>

        <Link
          href={`/stripe-modes?orderId=${encodeURIComponent(order.id)}`}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-indigo-200/90 bg-indigo-50/80 px-4 py-2 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-100"
        >
          <CreditCard className="h-4 w-4" aria-hidden="true" />
          <span>Compare Stripe Modes</span>
        </Link>
      </div>

      {retryReason && !bannerDismissed && order.status !== "paid" && (
        <div
          role="alert"
          className="mb-6 flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-sm text-amber-950"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
            <span>{retryReason}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerDismissed(true)}
            className="rounded-lg px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {order.status === "paid" ? (
        <section
          aria-live="polite"
          className="surface-card mx-auto max-w-2xl overflow-hidden rounded-[2rem]"
        >
          <div className="bg-gradient-to-br from-emerald-600 to-teal-700 px-8 py-8 text-center text-white">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-white/15 backdrop-blur">
              <CheckCircle2 className="h-9 w-9 text-white" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-2xl font-bold tracking-[-0.02em]">
              Order Paid Successfully
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-emerald-50/90">
              Thank you! Your payment is confirmed and your order is now marked as paid.
            </p>
          </div>

          <div className="p-8">
            <dl className="grid grid-cols-2 gap-4 rounded-2xl border border-stone-200/80 bg-stone-50/80 p-5 text-left text-sm">
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">
                  Total Paid
                </dt>
                <dd className="tabular-nums mt-1 font-mono text-xl font-bold text-slate-950">
                  {formatUSD(order.total)}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">
                  Payment Method
                </dt>
                <dd className="mt-1 font-semibold text-slate-900">
                  {order.paymentMethod === "bakong_khqr"
                    ? "Bakong KHQR"
                    : order.paymentMethod === "stripe"
                    ? "Stripe"
                    : "Verified"}
                </dd>
              </div>
              <div className="col-span-2 border-t border-stone-200/80 pt-3">
                <dt className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">
                  Transaction / Payment Reference
                </dt>
                <dd className="mt-1 truncate font-mono text-xs text-slate-800">
                  {order.transactionRef || order.paymentId || "Verified"}
                </dd>
              </div>
            </dl>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Link
                href="/orders"
                className="inline-flex min-h-[48px] items-center rounded-full bg-slate-950 px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700"
              >
                View Paid Order
              </Link>
              <Link
                href="/"
                className="inline-flex min-h-[48px] items-center rounded-full border border-stone-200 bg-white px-6 py-2.5 text-sm font-semibold text-slate-700 hover:bg-stone-50"
              >
                Continue Shopping
              </Link>
            </div>
          </div>
        </section>
      ) : (
        <div className="grid gap-8 lg:grid-cols-12">
          {/* Left: Payment Method Selector + Active Payment UI */}
          <section className="space-y-6 lg:col-span-7" aria-label="Payment method">
            <fieldset className="space-y-3">
              <legend className="text-sm font-bold uppercase tracking-[0.08em] text-slate-500">
                1. Choose Payment Method
              </legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <label
                  className={`flex min-h-[82px] cursor-pointer items-start gap-3 rounded-2xl border-2 p-4 transition-all ${
                    method === "bakong_khqr"
                      ? "border-[#E1232E] bg-rose-50/60 shadow-xs"
                      : "border-stone-200 bg-white hover:border-stone-300"
                  }`}
                >
                  <input
                    type="radio"
                    name="payment_method"
                    value="bakong_khqr"
                    checked={method === "bakong_khqr"}
                    onChange={() => setMethod("bakong_khqr")}
                    className="mt-1 accent-[#E1232E]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 font-bold text-slate-950">
                      <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[#E1232E] text-white">
                        <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                      <span>Bakong KHQR</span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      Dynamic QR · ABA, ACLEDA, Bakong, Wing
                    </p>
                  </div>
                </label>

                <label
                  className={`flex min-h-[82px] cursor-pointer items-start gap-3 rounded-2xl border-2 p-4 transition-all ${
                    method === "stripe"
                      ? "border-indigo-600 bg-indigo-50/60 shadow-xs"
                      : "border-stone-200 bg-white hover:border-stone-300"
                  }`}
                >
                  <input
                    type="radio"
                    name="payment_method"
                    value="stripe"
                    checked={method === "stripe"}
                    onChange={() => setMethod("stripe")}
                    className="mt-1 accent-indigo-600"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 font-bold text-slate-950">
                      <span className="flex h-6 w-6 items-center justify-center rounded-md bg-indigo-600 text-white">
                        <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                      <span>Stripe</span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      Elements, Form, Embedded &amp; Hosted modes
                    </p>
                  </div>
                </label>
              </div>
            </fieldset>

            {method === "stripe" && (
              <fieldset className="space-y-2.5">
                <legend className="text-xs font-bold uppercase tracking-[0.08em] text-slate-500">
                  Stripe Checkout UI Mode
                </legend>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {STRIPE_MODE_OPTIONS.map((opt) => (
                    <label
                      key={opt.id}
                      className={`flex min-h-[68px] cursor-pointer items-start gap-2.5 rounded-xl border p-3.5 transition-all ${
                        stripeMode === opt.id
                          ? "border-indigo-600 bg-indigo-50/75 ring-1 ring-indigo-600/20"
                          : "border-stone-200 bg-white hover:border-stone-300"
                      }`}
                    >
                      <input
                        type="radio"
                        name="checkout_stripe_ui_mode"
                        value={opt.id}
                        checked={stripeMode === opt.id}
                        onChange={() => setStripeMode(opt.id)}
                        className="mt-0.5 accent-indigo-600"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-950">
                          {opt.label}{" "}
                          <span className="font-mono font-medium text-indigo-700">
                            · {opt.component}
                          </span>
                        </p>
                        <p className="mt-0.5 text-xs text-slate-600">{opt.desc}</p>
                      </div>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}

            <div className="surface-card rounded-3xl p-6 sm:p-7">
              <h2 className="mb-5 text-sm font-bold uppercase tracking-[0.08em] text-slate-500">
                2. Complete Payment
              </h2>
              {method === "bakong_khqr" ? (
                <BakongPaymentPanel
                  order={order}
                  onPaid={handleBakongPaid}
                  onAlreadyPaid={handleAlreadyPaid}
                />
              ) : stripeMode === "elements" ? (
                <StripeElementsPanel
                  key={`elements-${order.id}`}
                  order={order}
                  useUnifiedApi
                  onSessionCreated={handleStripeSessionCreated}
                  onAlreadyPaid={handleAlreadyPaid}
                />
              ) : stripeMode === "form" ? (
                <StripeFormPanel
                  key={`form-${order.id}`}
                  order={order}
                  useUnifiedApi
                  onSessionCreated={handleStripeSessionCreated}
                  onAlreadyPaid={handleAlreadyPaid}
                />
              ) : stripeMode === "embedded_page" ? (
                <StripeEmbeddedPanel
                  key={`embedded-${order.id}`}
                  order={order}
                  useUnifiedApi
                  onSessionCreated={handleStripeSessionCreated}
                  onAlreadyPaid={handleAlreadyPaid}
                />
              ) : (
                <StripeHostedPanel
                  key={`hosted-${order.id}`}
                  order={order}
                  useUnifiedApi
                  onSessionCreated={handleStripeSessionCreated}
                  onAlreadyPaid={handleAlreadyPaid}
                />
              )}
            </div>
          </section>

          {/* Right: Customer Profile + Order Summary */}
          <aside className="space-y-5 lg:col-span-5" aria-label="Order summary">
            <div className="surface-card sticky top-24 space-y-5 rounded-3xl p-6">
              <div>
                <h2 className="text-lg font-bold tracking-[-0.02em] text-slate-950">
                  Order Summary
                </h2>
                <div className="mt-3 rounded-2xl border border-stone-200/70 bg-stone-50/80 p-4 text-xs text-slate-700">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                    <UserCheck className="h-4 w-4 text-indigo-600" aria-hidden="true" />
                    <span>
                      {customer
                        ? `${customer.givenName} ${customer.familyName}`
                        : order.customerName}
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-slate-600">
                    {customer?.email || order.customerEmail}
                  </p>
                  {customer?.phoneNumber && (
                    <p className="font-mono text-slate-600">{customer.phoneNumber}</p>
                  )}
                  {order.deliveryAddress && (
                    <p className="mt-1.5 text-slate-600">
                      Ship to: <span className="font-medium">{order.deliveryAddress}</span>
                    </p>
                  )}
                </div>
              </div>

              <ul className="divide-y divide-stone-100 border-y border-stone-100">
                {order.items.map((item) => {
                  const matchedProduct = products.find(
                    (p) => p.id === item.productId
                  );
                  const thumbUrl = resolveProductImage(
                    item.productId,
                    matchedProduct?.sku,
                    matchedProduct?.imageUrl
                  );
                  return (
                    <li
                      key={item.productId}
                      className="flex items-center justify-between gap-3 py-3 text-sm"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-xl border border-stone-200/80 bg-stone-100">
                          <Image
                            src={thumbUrl}
                            alt={item.name}
                            fill
                            sizes="48px"
                            className="object-cover object-center"
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-900">
                            {item.name}
                          </p>
                          <p className="tabular-nums text-xs text-slate-500">
                            Qty {item.quantity} × {formatUSD(item.unitAmount)}
                          </p>
                        </div>
                      </div>
                      <span className="tabular-nums shrink-0 font-mono font-semibold text-slate-900">
                        {formatUSD(item.unitAmount * item.quantity)}
                      </span>
                    </li>
                  );
                })}
              </ul>

              <dl className="space-y-2 text-sm">
                <div className="flex justify-between text-slate-600">
                  <dt>Subtotal</dt>
                  <dd className="tabular-nums font-mono">{formatUSD(order.total)}</dd>
                </div>
                <div className="flex justify-between text-slate-600">
                  <dt>Shipping</dt>
                  <dd className="font-semibold text-emerald-700">Free</dd>
                </div>
                <div className="flex justify-between border-t border-stone-200 pt-3 text-lg font-bold text-slate-950">
                  <dt>Total Due</dt>
                  <dd className="tabular-nums font-mono">{formatUSD(order.total)}</dd>
                </div>
              </dl>

              <div className="flex items-start gap-2.5 rounded-2xl border border-emerald-200/70 bg-emerald-50/50 p-3.5 text-xs text-slate-700">
                <ShieldCheck
                  className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
                  aria-hidden="true"
                />
                <p>
                  Your order total is verified automatically and your payment is confirmed
                  securely before your order is marked paid.
                </p>
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

export default function CustomCheckoutPage({
  params,
}: {
  params: Promise<{ orderId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-5xl px-4 py-12 text-center text-sm text-slate-500">
          Loading checkout...
        </div>
      }
    >
      <CustomCheckoutContent params={params} />
    </Suspense>
  );
}

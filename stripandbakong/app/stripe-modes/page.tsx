"use client";

import { Suspense, useMemo, useState } from "react";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { ExternalLink, Layers, Loader2 } from "lucide-react";
import { StripeElementsPanel } from "@/components/StripeElementsPanel";
import { StripeEmbeddedPanel } from "@/components/StripeEmbeddedPanel";
import { StripeFormPanel } from "@/components/StripeFormPanel";
import { createStripeCheckoutSession, createUnifiedPayment } from "@/lib/api";
import { formatUSD, resolveProductImage } from "@/lib/products";
import { useStore } from "@/lib/store";
import { Order } from "@/lib/types";

type ActiveStripeMode = "elements" | "form" | "embedded_page";

function StripeModesLabContent() {
  const searchParams = useSearchParams();
  const orderIdParam = searchParams.get("orderId");
  const { user, accessToken, getOrder } = useStore();
  const [mode, setMode] = useState<ActiveStripeMode>("elements");
  const [hostedLoading, setHostedLoading] = useState(false);
  const [hostedError, setHostedError] = useState<string | null>(null);

  const existingOrder = orderIdParam ? getOrder(orderIdParam) : undefined;
  const useUnifiedApi = Boolean(existingOrder && accessToken);

  const demoOrder = useMemo<Order>(() => {
    if (existingOrder) return existingOrder;
    return {
      id: `ORD-DEMO-${mode.toUpperCase()}`,
      customerEmail: user?.email || "customer@example.com",
      customerName: user?.name || "Demo Customer",
      items: [
        {
          productId: "22222222-2222-2222-2222-222222222203",
          name: "Luce Aloe Vera Daily Sunscreen SPF 50",
          unitAmount: 12.0,
          quantity: 1,
        },
        {
          productId: "22222222-2222-2222-2222-222222222204",
          name: "NIVEA Nourishing Body Milk (400mL)",
          unitAmount: 14.5,
          quantity: 1,
        },
      ],
      total: 26.5,
      currency: "USD",
      status: "pending",
      createdAt: "2026-12-26T00:00:00.000Z",
    };
  }, [existingOrder, mode, user]);

  const handleHostedRedirect = async () => {
    setHostedLoading(true);
    setHostedError(null);
    try {
      const checkoutUrl =
        useUnifiedApi && accessToken
          ? (
              await createUnifiedPayment(accessToken, {
                orderId: demoOrder.id,
                method: "STRIPE",
                uiMode: "hosted_page",
                customerEmail: demoOrder.customerEmail,
                description: `KhmerPayShop order ${demoOrder.id}`,
              })
            ).checkout_url
          : (
              await createStripeCheckoutSession({
                orderId: `ORD-HOSTED-${Date.now().toString().slice(-5)}`,
                uiMode: "hosted_page",
                currency: "USD",
                customerEmail: demoOrder.customerEmail,
                items: demoOrder.items,
              })
            ).checkout_url;
      if (checkoutUrl) {
        window.location.href = checkoutUrl;
      } else {
        throw new Error("Stripe hosted_page did not return a checkout_url.");
      }
    } catch (err) {
      setHostedError(
        err instanceof Error ? err.message : "Could not start hosted_page session."
      );
      setHostedLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-8 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200/80 bg-indigo-50 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.08em] text-indigo-700">
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Stripe Checkout Modes</span>
          </div>
          <h1 className="mt-2.5 text-2xl font-bold tracking-[-0.025em] text-slate-950 sm:text-3xl">
            Compare All 4 Stripe Checkout Modes
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Test{" "}
            <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs">
              embedded_page
            </code>
            ,{" "}
            <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs">
              form
            </code>
            , and{" "}
            <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs">
              elements
            </code>{" "}
            live alongside{" "}
            <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs">
              hosted_page
            </code>
            .
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleHostedRedirect()}
          disabled={hostedLoading}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-full bg-slate-950 px-5 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 disabled:opacity-60"
        >
          {hostedLoading ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
          )}
          <span>Try Hosted Checkout Redirect</span>
        </button>
      </div>

      {hostedError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {hostedError}
        </div>
      )}

      {/* Mode Switcher */}
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-slate-800">
          Select Stripe UI Mode to Render Live
        </legend>
        <div className="grid gap-3 md:grid-cols-3">
          {(
            [
              {
                id: "embedded_page",
                title: "1. embedded_page",
                desc: "Full Stripe Checkout page embedded in an iframe on your site.",
              },
              {
                id: "form",
                title: "2. form",
                desc: "Pre-built Stripe Checkout Form embedded inside your own layout.",
              },
              {
                id: "elements",
                title: "3. elements (Final Page)",
                desc: "Custom payment page built with Stripe Elements & custom styling.",
              },
            ] as const
          ).map((item) => (
            <label
              key={item.id}
              className={`flex min-h-[84px] cursor-pointer items-start gap-3 rounded-2xl border-2 p-4 transition-colors ${
                mode === item.id
                  ? "border-indigo-600 bg-indigo-50/70"
                  : "border-slate-200 bg-white hover:border-slate-300"
              }`}
            >
              <input
                type="radio"
                name="stripe_ui_mode"
                value={item.id}
                checked={mode === item.id}
                onChange={() => setMode(item.id)}
                className="mt-1 accent-indigo-600"
              />
              <div>
                <p className="font-mono text-sm font-bold text-slate-950">
                  {item.title}
                </p>
                <p className="mt-0.5 text-xs text-slate-600">{item.desc}</p>
              </div>
            </label>
          ))}
        </div>
      </fieldset>

      {/* Live Renderer */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div
          className={
            mode === "embedded_page"
              ? "lg:col-span-12"
              : "surface-card rounded-3xl p-6 lg:col-span-8"
          }
        >
          {mode === "embedded_page" && (
            <StripeEmbeddedPanel
              key="embedded_page"
              order={demoOrder}
              useUnifiedApi={useUnifiedApi}
            />
          )}
          {mode === "form" && (
            <StripeFormPanel
              key="form"
              order={demoOrder}
              useUnifiedApi={useUnifiedApi}
            />
          )}
          {mode === "elements" && (
            <StripeElementsPanel
              key="elements"
              order={demoOrder}
              useUnifiedApi={useUnifiedApi}
            />
          )}
        </div>

        {mode !== "embedded_page" && (
          <aside className="surface-card h-fit rounded-3xl p-6 lg:col-span-4">
            <h2 className="text-base font-bold text-slate-950">
              Your Custom Order Summary
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Order ID: <span className="font-mono">{demoOrder.id}</span>
            </p>
            <ul className="mt-4 divide-y divide-slate-100 border-y border-slate-100 text-sm">
              {demoOrder.items.map((item) => (
                <li
                  key={item.productId}
                  className="flex items-center justify-between gap-3 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-stone-200/80 bg-stone-100">
                      <Image
                        src={resolveProductImage(item.productId)}
                        alt={item.name}
                        fill
                        sizes="40px"
                        className="object-cover object-center"
                      />
                    </div>
                    <span className="truncate">
                      {item.name} × {item.quantity}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono font-semibold">
                    {formatUSD(item.unitAmount * item.quantity)}
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex justify-between text-base font-bold text-slate-950">
              <span>Total</span>
              <span className="font-mono">{formatUSD(demoOrder.total)}</span>
            </div>
          </aside>
        )}
      </div>

      {/* Comparison Table */}
      <section className="surface-card overflow-hidden rounded-3xl">
        <div className="border-b border-stone-200/80 bg-stone-50/60 px-6 py-4">
          <h2 className="text-base font-bold text-slate-950">
            Comparison of the 4 Stripe Checkout UI Modes
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">
              Comparison of Stripe Checkout UI modes by hosting, customization, and best use case
            </caption>
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-600">
              <tr>
                <th scope="col" className="px-6 py-3">UI Mode</th>
                <th scope="col" className="px-6 py-3">Who Hosts the Page</th>
                <th scope="col" className="px-6 py-3">Customization Level</th>
                <th scope="col" className="px-6 py-3">When to Use</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              <tr>
                <th scope="row" className="px-6 py-4 font-mono font-semibold text-slate-950">
                  hosted_page
                </th>
                <td className="px-6 py-4 text-slate-700">
                  Stripe (full redirect to checkout.stripe.com)
                </td>
                <td className="px-6 py-4 text-slate-700">
                  Low (Dashboard logo &amp; brand colors)
                </td>
                <td className="px-6 py-4 text-slate-600">
                  Fastest launch with minimal frontend code when leaving your domain is fine.
                </td>
              </tr>
              <tr>
                <th scope="row" className="px-6 py-4 font-mono font-semibold text-slate-950">
                  embedded_page
                </th>
                <td className="px-6 py-4 text-slate-700">
                  Stripe inside an iframe on your site
                </td>
                <td className="px-6 py-4 text-slate-700">
                  Low–Medium (Stripe controls checkout page layout)
                </td>
                <td className="px-6 py-4 text-slate-600">
                  Keep customers on your domain while letting Stripe own the full checkout UI.
                </td>
              </tr>
              <tr>
                <th scope="row" className="px-6 py-4 font-mono font-semibold text-slate-950">
                  form
                </th>
                <td className="px-6 py-4 text-slate-700">
                  Hybrid — your page + Stripe pre-built form component
                </td>
                <td className="px-6 py-4 text-slate-700">
                  Medium (your layout &amp; summary + Stripe appearance theming)
                </td>
                <td className="px-6 py-4 text-slate-600">
                  Keep your own order summary and branding without wiring custom submit flows.
                </td>
              </tr>
              <tr className="bg-indigo-50/40">
                <th scope="row" className="px-6 py-4 font-mono font-semibold text-indigo-900">
                  elements
                </th>
                <td className="px-6 py-4 text-slate-800">
                  Your website (Stripe Elements for payment inputs)
                </td>
                <td className="px-6 py-4 text-slate-800">
                  High (full layout, styling, custom Pay button, multi-provider switcher)
                </td>
                <td className="px-6 py-4 text-slate-700">
                  Best for custom payment pages combining local methods (Bakong KHQR) with Stripe.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export default function StripeModesPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-6xl px-4 py-12 text-center text-sm text-slate-500">
          Loading Stripe UI Modes Lab...
        </div>
      }
    >
      <StripeModesLabContent />
    </Suspense>
  );
}

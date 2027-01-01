"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  Loader2,
  MapPin,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingCart,
  Trash2,
  UserCheck,
} from "lucide-react";
import { formatUSD, resolveProductImage } from "@/lib/products";
import { useStore } from "@/lib/store";

export default function CartPage() {
  const router = useRouter();
  const {
    user,
    accessToken,
    customer,
    cart,
    cartTotal,
    updateQuantity,
    removeFromCart,
    refreshProfile,
    placeOrderFromCart,
  } = useStore();

  const [deliveryAddress, setDeliveryAddress] = useState("Phnom Penh, Cambodia");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (accessToken && !customer) {
      void refreshProfile();
    }
  }, [accessToken, customer, refreshProfile]);

  const handlePlaceOrder = async () => {
    if (!user || !accessToken) {
      router.push("/login?next=/cart");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const order = await placeOrderFromCart(deliveryAddress);
      router.push(`/checkout/${encodeURIComponent(order.id)}`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "We couldn't place your order right now. Please try again."
      );
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 sm:py-10">
      {/* Progress Steps */}
      <nav aria-label="Checkout progress" className="flex flex-wrap items-center gap-2 text-xs font-semibold">
        <span className="inline-flex items-center gap-2 rounded-full bg-slate-950 px-3.5 py-1.5 text-white">
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-white text-[10px] font-bold text-slate-950">
            1
          </span>
          <span>Cart &amp; Delivery</span>
        </span>
        <span className="text-stone-300" aria-hidden="true">—</span>
        <span className="inline-flex items-center gap-2 rounded-full border border-stone-200 bg-white px-3.5 py-1.5 text-slate-500">
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-stone-200 text-[10px] font-bold text-slate-600">
            2
          </span>
          <span>Payment</span>
        </span>
        <span className="text-stone-300" aria-hidden="true">—</span>
        <span className="inline-flex items-center gap-2 rounded-full border border-stone-200 bg-white px-3.5 py-1.5 text-slate-500">
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-stone-200 text-[10px] font-bold text-slate-600">
            3
          </span>
          <span>Paid Receipt</span>
        </span>
      </nav>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-[-0.025em] text-slate-950 sm:text-3xl">
            Shopping Cart
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Review items and delivery address before creating your order.
          </p>
        </div>
        <Link
          href="/"
          className="text-sm font-semibold text-indigo-700 hover:text-indigo-900 hover:underline"
        >
          Continue shopping →
        </Link>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl border border-red-200 bg-red-50 px-4 py-3.5 text-sm text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {cart.length === 0 ? (
        <div className="surface-card rounded-[2rem] p-14 text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-stone-100 text-slate-400">
            <ShoppingCart className="h-8 w-8" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-lg font-bold text-slate-950">
            Your cart is empty
          </h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-slate-600">
            Add products from the shop (including the $0.01 KHQR test item) to try out
            Bakong KHQR and Stripe checkout.
          </p>
          <Link
            href="/"
            className="mt-6 inline-flex min-h-[48px] items-center gap-2 rounded-full bg-slate-950 px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700"
          >
            <span>Browse Products</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="space-y-4 lg:col-span-8" aria-label="Cart items">
            <ul className="space-y-3">
              {cart.map(({ product, quantity }) => (
                <li
                  key={product.id}
                  className="surface-card flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-4">
                    <Link
                      href={`/products/${encodeURIComponent(product.id)}`}
                      className="relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-stone-200/90 bg-stone-100 shadow-2xs"
                    >
                      <Image
                        src={resolveProductImage(
                          product.id,
                          product.sku,
                          product.imageUrl
                        )}
                        alt={product.name}
                        fill
                        sizes="64px"
                        className="object-cover object-center"
                      />
                    </Link>
                    <div className="min-w-0">
                      <Link
                        href={`/products/${encodeURIComponent(product.id)}`}
                        className="block truncate text-base font-bold text-slate-950 hover:text-indigo-700"
                      >
                        {product.name}
                      </Link>
                      <p className="tabular-nums mt-0.5 text-sm text-slate-500">
                        {formatUSD(product.price)} each ·{" "}
                        <span className="font-mono text-xs">{product.sku}</span>
                      </p>
                    </div>
                  </div>

                  <div className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-50 p-1">
                    <button
                      type="button"
                      aria-label={`Decrease quantity of ${product.name}`}
                      onClick={() => updateQuantity(product.id, quantity - 1)}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white text-slate-700 shadow-2xs hover:bg-stone-100"
                    >
                      <Minus className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <span className="tabular-nums w-8 text-center font-mono text-sm font-bold text-slate-950">
                      {quantity}
                    </span>
                    <button
                      type="button"
                      aria-label={`Increase quantity of ${product.name}`}
                      onClick={() => updateQuantity(product.id, quantity + 1)}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white text-slate-700 shadow-2xs hover:bg-stone-100"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="tabular-nums min-w-[76px] text-right font-mono text-base font-bold text-slate-950">
                      {formatUSD(product.price * quantity)}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${product.name} from cart`}
                      onClick={() => removeFromCart(product.id)}
                      className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            {/* Customer Profile & Delivery Address */}
            <div className="surface-card rounded-2xl p-6">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-950">
                <UserCheck className="h-4 w-4 text-indigo-600" aria-hidden="true" />
                <span>Customer &amp; Delivery Details</span>
              </div>
              {customer ? (
                <dl className="mt-3 grid gap-3 rounded-xl border border-stone-200/70 bg-stone-50/80 p-4 text-xs text-slate-700 sm:grid-cols-2">
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-400">
                      Customer Name
                    </dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">
                      {customer.givenName} {customer.familyName}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-400">
                      Email
                    </dt>
                    <dd className="mt-0.5 font-mono">{customer.email}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-400">
                      Phone
                    </dt>
                    <dd className="mt-0.5 font-mono">{customer.phoneNumber}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-400">
                      Customer ID
                    </dt>
                    <dd className="mt-0.5 truncate font-mono">{customer.customerId}</dd>
                  </div>
                </dl>
              ) : (
                <p className="mt-2 text-xs text-slate-500">
                  {user
                    ? "Loading your contact details..."
                    : "Sign in to load your saved contact details."}
                </p>
              )}

              <div className="mt-4 space-y-1.5">
                <label
                  htmlFor="delivery-address"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700"
                >
                  <MapPin className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  <span>Delivery Address</span>
                </label>
                <input
                  id="delivery-address"
                  type="text"
                  value={deliveryAddress}
                  onChange={(e) => setDeliveryAddress(e.target.value)}
                  placeholder="Phnom Penh, Cambodia"
                  className="min-h-[44px] w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm text-slate-900 transition-colors focus:border-indigo-500"
                />
              </div>
            </div>
          </section>

          <aside
            aria-label="Order summary"
            className="surface-card h-fit rounded-3xl p-6 lg:sticky lg:top-24 lg:col-span-4"
          >
            <h2 className="text-lg font-bold tracking-[-0.02em] text-slate-950">
              Order Summary
            </h2>
            <dl className="mt-4 space-y-2.5 text-sm">
              <div className="flex justify-between text-slate-600">
                <dt>Subtotal</dt>
                <dd className="tabular-nums font-mono font-medium text-slate-900">
                  {formatUSD(cartTotal)}
                </dd>
              </div>
              <div className="flex justify-between text-slate-600">
                <dt>Shipping</dt>
                <dd className="font-semibold text-emerald-700">Free</dd>
              </div>
              <div className="flex justify-between border-t border-stone-200 pt-3 text-base font-bold text-slate-950">
                <dt>Total</dt>
                <dd className="tabular-nums font-mono text-lg">{formatUSD(cartTotal)}</dd>
              </div>
            </dl>

            <button
              type="button"
              disabled={submitting}
              onClick={() => void handlePlaceOrder()}
              className="mt-6 inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white shadow-xs transition-all hover:bg-indigo-700 disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Placing Order...</span>
                </>
              ) : (
                <>
                  <span>
                    {user ? "Place Order & Checkout" : "Sign In to Place Order"}
                  </span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </>
              )}
            </button>

            <div className="mt-4 flex items-start gap-2 rounded-xl bg-stone-50 p-3 text-xs text-slate-500">
              <ShieldCheck
                className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
                aria-hidden="true"
              />
              <span>
                Your order total is verified automatically before payment begins.
              </span>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

"use client";

import { Suspense, use, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Loader2,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingCart,
  Zap,
} from "lucide-react";
import { fetchProductById } from "@/lib/api";
import { formatUSD, resolveProductImage } from "@/lib/products";
import { useStore } from "@/lib/store";
import { Product } from "@/lib/types";

function ProductDetailContent({
  params,
}: {
  params: Promise<{ productId: string }>;
}) {
  const { productId } = use(params);
  const decodedId = decodeURIComponent(productId);
  const router = useRouter();
  const { user, accessToken, addToCart, createQuickOrder } = useStore();

  const [product, setProduct] = useState<Product | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [qty, setQty] = useState(1);
  const [added, setAdded] = useState(false);
  const [paying, setPaying] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      fetchProductById(decodedId)
        .then((item) => {
          if (active) setProduct(item);
        })
        .catch((err) => {
          if (active) {
            setError(err instanceof Error ? err.message : "Product not found.");
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [decodedId]);

  if (loading) {
    return (
      <div className="mx-auto flex max-w-5xl items-center justify-center gap-2 px-4 py-20 text-sm text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-600" aria-hidden="true" />
        <span>Loading product details...</span>
      </div>
    );
  }

  if (error || !product) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-14 text-center">
        <div className="surface-card rounded-3xl p-10">
          <AlertCircle className="mx-auto h-10 w-10 text-red-500" aria-hidden="true" />
          <h1 className="mt-3 text-xl font-bold text-slate-950">Product Unavailable</h1>
          <p className="mt-2 text-sm text-slate-600">{error || "Not found."}</p>
          <Link
            href="/"
            className="mt-6 inline-flex min-h-[44px] items-center rounded-full bg-slate-950 px-6 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Back to Shop
          </Link>
        </div>
      </div>
    );
  }

  const handleAddToCart = () => {
    addToCart(product, qty);
    setAdded(true);
    setTimeout(() => setAdded(false), 1500);
  };

  const handleBuyNow = async () => {
    if (!user || !accessToken) {
      router.push(`/login?next=${encodeURIComponent(`/products/${product.id}`)}`);
      return;
    }
    setPaying(true);
    setError(null);
    try {
      const order = await createQuickOrder(product);
      router.push(`/checkout/${encodeURIComponent(order.id)}`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "We couldn't place your order right now. Please try again."
      );
      setPaying(false);
    }
  };

  const imageUrl = resolveProductImage(product.id, product.sku, product.imageUrl);

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 sm:py-10">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-600 transition-colors hover:border-stone-300 hover:text-slate-950"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Back to Catalog</span>
      </Link>

      <div className="surface-card grid overflow-hidden rounded-[2rem] lg:grid-cols-12">
        <div
          className={`relative flex min-h-[420px] flex-col justify-between overflow-hidden bg-gradient-to-br ${product.accent} text-white lg:col-span-5 lg:min-h-[540px]`}
        >
          <Image
            src={imageUrl}
            alt={product.name}
            fill
            sizes="(max-width: 1024px) 100vw, 42vw"
            preload
            fetchPriority="high"
            className="object-cover object-center"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/20 to-slate-950/35"
          />
          <div className="relative flex items-center justify-between gap-2 p-6">
            <span className="rounded-full bg-slate-950/65 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-white backdrop-blur-md">
              {product.category}
            </span>
            {product.badge && (
              <span className="rounded-full bg-white/95 px-3 py-1 text-xs font-bold text-slate-950 shadow-xs">
                {product.badge}
              </span>
            )}
          </div>

          <div className="relative space-y-3 p-6">
            <p className="font-mono text-xs uppercase tracking-wider text-white/85">
              SKU · {product.sku}
            </p>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <p className="tabular-nums text-4xl font-bold tracking-[-0.03em] text-white drop-shadow-xs sm:text-5xl">
                {formatUSD(product.price)}
              </p>
              <div className="inline-flex items-center gap-1.5 rounded-full bg-slate-950/55 px-3 py-1 text-xs font-medium text-white backdrop-blur-sm">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                <span className="tabular-nums">
                  {product.stock ?? 0} units available
                </span>
              </div>
            </div>
            <p className="truncate font-mono text-[11px] text-white/75">
              ID: {product.id}
            </p>
          </div>
        </div>

        <div className="flex flex-col justify-between p-8 lg:col-span-7">
          <div>
            <h1 className="text-2xl font-bold tracking-[-0.025em] text-slate-950 sm:text-3xl">
              {product.name}
            </h1>
            <p className="mt-3 text-sm leading-6 text-slate-600 sm:text-base">
              {product.description}
            </p>

            {product.highlights && product.highlights.length > 0 && (
              <div className="mt-6 rounded-2xl border border-stone-200/80 bg-stone-50/70 p-4">
                <h2 className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-500">
                  Product Highlights
                </h2>
                <ul className="mt-3 space-y-2.5 text-sm text-slate-700">
                  {product.highlights.map((h) => (
                    <li key={h} className="flex items-start gap-2.5">
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
                        aria-hidden="true"
                      />
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="mt-8 space-y-5 border-t border-stone-200/80 pt-6">
            <div className="flex items-center gap-4">
              <span className="text-sm font-semibold text-slate-700">Quantity</span>
              <div className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-50 p-1">
                <button
                  type="button"
                  aria-label="Decrease quantity"
                  onClick={() => setQty((v) => Math.max(1, v - 1))}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white text-slate-700 shadow-2xs transition-colors hover:bg-stone-100"
                >
                  <Minus className="h-4 w-4" aria-hidden="true" />
                </button>
                <span className="tabular-nums w-9 text-center font-mono text-sm font-bold text-slate-950">
                  {qty}
                </span>
                <button
                  type="button"
                  aria-label="Increase quantity"
                  onClick={() => setQty((v) => v + 1)}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white text-slate-700 shadow-2xs transition-colors hover:bg-stone-100"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <div className="ml-auto text-right">
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">
                  Subtotal
                </p>
                <p className="tabular-nums font-mono text-xl font-bold text-slate-950">
                  {formatUSD(product.price * qty)}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleAddToCart}
                className={`inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold transition-all ${
                  added
                    ? "bg-emerald-600 text-white"
                    : "bg-slate-950 text-white hover:bg-slate-800"
                }`}
              >
                {added ? (
                  <>
                    <Check className="h-4 w-4" aria-hidden="true" />
                    <span>Added to Cart</span>
                  </>
                ) : (
                  <>
                    <ShoppingCart className="h-4 w-4" aria-hidden="true" />
                    <span>Add to Cart</span>
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={paying}
                onClick={() => void handleBuyNow()}
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white shadow-xs transition-all hover:bg-indigo-700 disabled:opacity-60"
              >
                {paying ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Zap className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{user ? "Order & Pay Now" : "Sign In to Buy"}</span>
              </button>
            </div>

            <p className="flex items-center gap-1.5 text-xs text-slate-500">
              <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              <span>
                Secure checkout with Bakong KHQR or credit &amp; debit card.
              </span>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ProductDetailPage({
  params,
}: {
  params: Promise<{ productId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto flex max-w-4xl items-center justify-center gap-2 px-4 py-16 text-sm text-slate-500">
          <Loader2 className="h-5 w-5 animate-spin text-indigo-600" aria-hidden="true" />
          <span>Loading product details...</span>
        </div>
      }
    >
      <ProductDetailContent params={params} />
    </Suspense>
  );
}

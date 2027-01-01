"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  CreditCard,
  Loader2,
  QrCode,
  Search,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Zap,
} from "lucide-react";
import { fetchProducts } from "@/lib/api";
import { formatUSD, resolveProductImage } from "@/lib/products";
import { useStore } from "@/lib/store";
import { Product } from "@/lib/types";

const DEFAULT_CATEGORIES = ["All", "Testing", "Sunscreen", "Body Care"];

export default function ShopHomePage() {
  const router = useRouter();
  const {
    user,
    accessToken,
    products: cachedProducts,
    addToCart,
    createQuickOrder,
    cartCount,
    cartTotal,
  } = useStore();
  const [products, setProducts] = useState<Product[]>(cachedProducts);
  const [loading, setLoading] = useState(cachedProducts.length === 0);
  const [error, setError] = useState<string | null>(null);
  const [quickPayId, setQuickPayId] = useState<string | null>(null);
  const [quickPayError, setQuickPayError] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [addedId, setAddedId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      fetchProducts()
        .then((list) => {
          if (active) setProducts(list);
        })
        .catch((err) => {
          if (active) {
            setError(
              err instanceof Error
                ? err.message
                : "We couldn't load the products right now. Please try again in a moment."
            );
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
  }, []);

  const categories = useMemo(() => {
    if (products.length === 0) return DEFAULT_CATEGORIES;
    const unique = Array.from(
      new Set(products.map((p) => p.category).filter(Boolean))
    );
    return ["All", ...unique];
  }, [products]);

  const activeCategory = categories.includes(selectedCategory)
    ? selectedCategory
    : "All";

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const visibleProducts = products.filter((p) => {
    const matchesCategory =
      activeCategory === "All" || p.category === activeCategory;
    if (!matchesCategory) return false;
    if (!normalizedQuery) return true;
    return (
      p.name.toLowerCase().includes(normalizedQuery) ||
      p.description.toLowerCase().includes(normalizedQuery) ||
      p.sku.toLowerCase().includes(normalizedQuery)
    );
  });

  const handleAdd = (product: Product) => {
    addToCart(product, 1);
    setAddedId(product.id);
    setTimeout(() => setAddedId((curr) => (curr === product.id ? null : curr)), 1200);
  };

  const handleQuickPay = async (product: Product) => {
    if (!user || !accessToken) {
      router.push(`/login?next=${encodeURIComponent(`/products/${product.id}`)}`);
      return;
    }
    setQuickPayId(product.id);
    setQuickPayError(null);
    try {
      const order = await createQuickOrder(product);
      router.push(`/checkout/${encodeURIComponent(order.id)}`);
    } catch (err) {
      setQuickPayError(
        err instanceof Error
          ? err.message
          : "We couldn't start your order right now. Please try again."
      );
    } finally {
      setQuickPayId(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-10 px-4 py-8 sm:px-6 sm:py-10">
      {/* Editorial Split Hero */}
      <section className="relative overflow-hidden rounded-[2rem] border border-slate-800/80 bg-[#0b1020] p-7 text-white shadow-[0_24px_60px_-24px_rgba(15,23,42,0.55)] sm:p-10">
        <div
          aria-hidden="true"
          className="hero-grid-bg pointer-events-none absolute inset-0 opacity-70"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-indigo-500/25 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 right-0 h-72 w-72 rounded-full bg-[#E1232E]/20 blur-3xl"
        />

        <div className="relative grid items-center gap-8 lg:grid-cols-12">
          <div className="space-y-5 lg:col-span-7">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3.5 py-1.5 text-xs font-semibold tracking-wide text-indigo-200 backdrop-blur">
              <Sparkles className="h-3.5 w-3.5 text-indigo-300" aria-hidden="true" />
              <span>Fast &amp; Secure Checkout · KHQR &amp; Cards</span>
            </div>

            <h1 className="text-3xl font-bold tracking-[-0.03em] text-white sm:text-[2.65rem] sm:leading-[1.12]">
              Modern Cambodian Commerce,{" "}
              <span className="bg-gradient-to-r from-indigo-300 via-white to-rose-300 bg-clip-text text-transparent">
                Paid in Seconds.
              </span>
            </h1>

            <p className="max-w-xl text-sm leading-6 text-slate-300 sm:text-base">
              Discover daily skincare essentials, place your order in seconds, and check
              out securely with{" "}
              <strong className="font-semibold text-white">Bakong KHQR</strong> or{" "}
              <strong className="font-semibold text-white">Stripe card payments</strong>.
            </p>

            <div className="flex flex-wrap gap-3 pt-1">
              <Link
                href="/cart"
                className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-white px-6 py-2.5 text-sm font-semibold text-slate-950 shadow-sm transition-all hover:-translate-y-0.5 hover:bg-indigo-50"
              >
                <ShoppingCart className="h-4 w-4" aria-hidden="true" />
                <span className="tabular-nums">
                  View Cart{" "}
                  {cartCount > 0 ? `(${cartCount} · ${formatUSD(cartTotal)})` : ""}
                </span>
              </Link>
              <Link
                href="/stripe-modes"
                className="inline-flex min-h-[48px] items-center gap-2 rounded-full border border-white/20 bg-white/10 px-5 py-2.5 text-sm font-semibold text-white backdrop-blur transition-all hover:bg-white/20"
              >
                <CreditCard className="h-4 w-4" aria-hidden="true" />
                <span>Compare Stripe Modes</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
          </div>

          {/* Right Payment Rail Preview */}
          <div className="lg:col-span-5">
            <div className="rounded-2xl border border-white/15 bg-white/[0.06] p-5 backdrop-blur-md">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold uppercase tracking-[0.1em] text-slate-300">
                  Supported Payment Methods
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/15 px-2.5 py-0.5 font-semibold text-emerald-300">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Protected Checkout</span>
                </span>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-rose-400/25 bg-gradient-to-br from-[#E1232E]/25 to-rose-950/30 p-3.5">
                  <div className="flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#E1232E] text-white">
                      <QrCode className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="text-sm font-bold text-white">Bakong</span>
                  </div>
                  <p className="mt-2 text-[11px] leading-4 text-rose-100/80">
                    Dynamic KHQR (USD &amp; KHR) · ABA, ACLEDA, Wing
                  </p>
                </div>

                <div className="rounded-xl border border-indigo-400/25 bg-gradient-to-br from-indigo-500/25 to-slate-900/50 p-3.5">
                  <div className="flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500 text-white">
                      <CreditCard className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="text-sm font-bold text-white">Stripe</span>
                  </div>
                  <p className="mt-2 text-[11px] leading-4 text-indigo-100/80">
                    Visa, Mastercard &amp; express card checkout
                  </p>
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between rounded-xl border border-white/10 bg-black/25 px-3.5 py-2.5 text-[11px] text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                  <span>Verified Order Total</span>
                </span>
                <span className="font-mono text-emerald-300">No Double-Pay</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {(error || quickPayError) && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl border border-red-200 bg-red-50 px-4 py-3.5 text-sm text-red-800 shadow-xs"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error || quickPayError}</span>
        </div>
      )}

      {/* Search & Category Controls */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="group"
          aria-label="Filter products by category"
          className="flex flex-wrap gap-2"
        >
          {categories.map((category) => (
            <button
              key={category}
              type="button"
              onClick={() => setSelectedCategory(category)}
              aria-pressed={activeCategory === category}
              className={`min-h-[42px] rounded-full px-4 py-2 text-sm font-medium transition-all ${
                activeCategory === category
                  ? "bg-slate-950 text-white shadow-xs"
                  : "border border-stone-200/90 bg-white text-slate-700 hover:border-stone-300 hover:bg-stone-100/70"
              }`}
            >
              {category}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <div className="relative flex-1 sm:w-64">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search products or SKU..."
              aria-label="Search products"
              className="min-h-[42px] w-full rounded-full border border-stone-200/90 bg-white pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 shadow-xs transition-colors focus:border-indigo-500"
            />
          </div>
          <span className="hidden shrink-0 rounded-full bg-stone-100 px-3 py-1.5 text-xs font-semibold text-slate-600 md:inline-block">
            {loading ? "Loading..." : `${visibleProducts.length} items`}
          </span>
        </div>
      </div>

      {/* Product Grid */}
      <section aria-label="Product catalog">
        {loading ? (
          <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
            {Array.from({ length: 6 }).map((_, idx) => (
              <li
                key={idx}
                className="surface-card overflow-hidden rounded-3xl animate-pulse"
              >
                <div className="aspect-[4/4.6] bg-stone-200/70" />
                <div className="space-y-3 p-5">
                  <div className="h-5 w-2/3 rounded-lg bg-stone-200/80" />
                  <div className="h-4 w-full rounded-lg bg-stone-100" />
                  <div className="h-4 w-4/5 rounded-lg bg-stone-100" />
                  <div className="flex gap-2.5 pt-3">
                    <div className="h-11 flex-1 rounded-xl bg-stone-200/80" />
                    <div className="h-11 w-28 rounded-xl bg-stone-100" />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : visibleProducts.length === 0 ? (
          <div className="surface-card rounded-3xl p-12 text-center">
            <p className="text-base font-semibold text-slate-900">
              No matching products found
            </p>
            <p className="mt-1 text-sm text-slate-500">
              Try clearing your search or switching to another category.
            </p>
            <button
              type="button"
              onClick={() => {
                setSelectedCategory("All");
                setSearchQuery("");
              }}
              className="mt-5 inline-flex min-h-[42px] items-center rounded-full bg-slate-950 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Reset filters
            </button>
          </div>
        ) : (
          <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {visibleProducts.map((product, index) => {
              const justAdded = addedId === product.id;
              const busy = quickPayId === product.id;
              const inStock = (product.stock ?? 0) > 0;
              const imageUrl = resolveProductImage(
                product.id,
                product.sku,
                product.imageUrl
              );
              const isLcpCandidate = index < 2;
              return (
                <li
                  key={product.id}
                  className="surface-card group flex flex-col overflow-hidden rounded-3xl transition-all duration-200 hover:-translate-y-1 hover:shadow-[0_18px_36px_-18px_rgba(15,23,42,0.18)]"
                >
                  <Link
                    href={`/products/${encodeURIComponent(product.id)}`}
                    className={`relative block aspect-[4/4.6] w-full overflow-hidden bg-gradient-to-br ${product.accent}`}
                  >
                    <Image
                      src={imageUrl}
                      alt={product.name}
                      fill
                      sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
                      preload={isLcpCandidate}
                      fetchPriority={isLcpCandidate ? "high" : undefined}
                      className="object-cover object-center transition-transform duration-500 ease-out group-hover:scale-105"
                    />
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/75 via-slate-950/10 to-slate-950/30"
                    />
                    <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 p-4">
                      <span className="rounded-full bg-slate-950/60 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-white backdrop-blur-md">
                        {product.category}
                      </span>
                      {product.badge && (
                        <span className="rounded-full bg-white/95 px-2.5 py-0.5 text-[11px] font-bold text-slate-950 shadow-xs backdrop-blur-sm">
                          {product.badge}
                        </span>
                      )}
                    </div>
                    <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-4 text-white">
                      <span className="rounded-md bg-slate-950/50 px-2 py-0.5 font-mono text-[11px] text-white/95 backdrop-blur-xs">
                        {product.sku}
                      </span>
                      <span className="tabular-nums rounded-full bg-white/95 px-3 py-1 text-base font-bold tracking-[-0.02em] text-slate-950 shadow-sm">
                        {formatUSD(product.price)}
                      </span>
                    </div>
                  </Link>

                  <div className="flex flex-1 flex-col p-5">
                    <Link
                      href={`/products/${encodeURIComponent(product.id)}`}
                      className="text-base font-bold tracking-[-0.015em] text-slate-950 transition-colors group-hover:text-indigo-700"
                    >
                      {product.name}
                    </Link>
                    <p className="mt-1.5 flex-1 text-sm leading-5 text-slate-600">
                      {product.description}
                    </p>

                    <div className="mt-4 flex items-center justify-between border-t border-stone-100 pt-3 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-medium text-slate-500">
                        <span
                          className={`h-2 w-2 rounded-full ${
                            inStock ? "bg-emerald-500" : "bg-amber-400"
                          }`}
                        />
                        <span className="tabular-nums">
                          {product.stock ?? 0} in stock
                        </span>
                      </span>
                      <Link
                        href={`/products/${encodeURIComponent(product.id)}`}
                        className="inline-flex items-center gap-1 font-semibold text-indigo-700 transition-colors hover:text-indigo-900"
                      >
                        <span>Details</span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    </div>

                    <div className="mt-4 flex gap-2.5">
                      <button
                        type="button"
                        onClick={() => handleAdd(product)}
                        className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold transition-all ${
                          justAdded
                            ? "bg-emerald-600 text-white"
                            : "bg-slate-950 text-white hover:bg-slate-800"
                        }`}
                      >
                        {justAdded ? (
                          <>
                            <Check className="h-4 w-4" aria-hidden="true" />
                            <span>Added</span>
                          </>
                        ) : (
                          <>
                            <ShoppingCart className="h-4 w-4" aria-hidden="true" />
                            <span>Add to cart</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleQuickPay(product)}
                        className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-indigo-200/90 bg-indigo-50/80 px-3.5 py-2 text-sm font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-60"
                      >
                        {busy ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <Zap className="h-4 w-4" aria-hidden="true" />
                        )}
                        <span>Buy Now</span>
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

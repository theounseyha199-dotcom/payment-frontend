"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  CreditCard,
  LogIn,
  LogOut,
  Package,
  ShoppingBag,
  ShoppingCart,
} from "lucide-react";
import { useStore } from "@/lib/store";

export function Navbar() {
  const pathname = usePathname();
  const { user, logout, cartCount, orders, sessionExpiredMessage, clearSessionExpiredMessage } =
    useStore();
  const paidOrdersCount = orders.filter((o) => o.status === "paid").length;

  const navLinkClass = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-medium transition-all min-h-[40px] ${
      active
        ? "bg-white text-slate-950 shadow-xs ring-1 ring-stone-200/80"
        : "text-slate-600 hover:text-slate-950"
    }`;

  const initials = (user?.name || user?.username || "U")
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("");

  return (
    <header className="sticky top-0 z-40 border-b border-stone-200/80 bg-white/85 backdrop-blur-xl">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-xl focus:bg-indigo-600 focus:px-4 focus:py-2 text-sm font-semibold text-white shadow-lg"
      >
        Skip to main content
      </a>

      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <Link
          href="/"
          className="group inline-flex items-center gap-2.5 text-lg font-bold tracking-[-0.02em] text-slate-950"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-slate-950 via-indigo-700 to-[#E1232E] text-white shadow-sm transition-transform duration-200 group-hover:scale-105">
            <ShoppingBag className="h-4.5 w-4.5" aria-hidden="true" />
          </span>
          <span className="flex flex-col leading-none">
            <span>
              KhmerPay<span className="text-indigo-600">Shop</span>
            </span>
            <span className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
              KHQR · Stripe
            </span>
          </span>
        </Link>

        <nav
          aria-label="Primary"
          className="flex flex-wrap items-center gap-2"
        >
          <div className="flex flex-wrap items-center gap-0.5 rounded-full border border-stone-200/80 bg-stone-100/80 p-1">
            <Link href="/" className={navLinkClass(pathname === "/")}>
              Shop
            </Link>
            <Link
              href="/stripe-modes"
              className={navLinkClass(pathname === "/stripe-modes")}
            >
              <CreditCard className="h-4 w-4" aria-hidden="true" />
              <span>Payment Modes</span>
            </Link>
            <Link href="/orders" className={navLinkClass(pathname === "/orders")}>
              <Package className="h-4 w-4" aria-hidden="true" />
              <span>Orders</span>
              {orders.length > 0 && (
                <span className="tabular-nums rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                  {paidOrdersCount}/{orders.length}
                </span>
              )}
            </Link>
            <Link href="/cart" className={navLinkClass(pathname === "/cart")}>
              <ShoppingCart className="h-4 w-4" aria-hidden="true" />
              <span>Cart</span>
              {cartCount > 0 && (
                <span className="tabular-nums rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white">
                  {cartCount}
                </span>
              )}
            </Link>
          </div>

          {user ? (
            <div className="flex items-center gap-2 pl-1">
              <Link
                href="/login"
                className="hidden items-center gap-2 rounded-full border border-stone-200/80 bg-white py-1 pl-1.5 pr-3 text-sm text-slate-700 transition-colors hover:border-stone-300 hover:bg-stone-50 sm:inline-flex"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">
                  {initials}
                </span>
                <span className="max-w-[130px] truncate font-medium text-slate-800">
                  {user.name}
                </span>
              </Link>
              <button
                type="button"
                onClick={logout}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-stone-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:border-stone-300 hover:bg-stone-100 hover:text-slate-950"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>Sign out</span>
              </button>
            </div>
          ) : (
            <Link
              href="/login"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-slate-950 px-4 py-2 text-sm font-semibold text-white shadow-xs transition-all hover:bg-indigo-700"
            >
              <LogIn className="h-4 w-4" aria-hidden="true" />
              <span>Sign in</span>
            </Link>
          )}
        </nav>
      </div>
      {sessionExpiredMessage && !user && (
        <div
          role="alert"
          className="border-t border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs font-medium text-amber-950"
        >
          <span>{sessionExpiredMessage} </span>
          <Link
            href="/login"
            onClick={clearSessionExpiredMessage}
            className="ml-1 font-bold text-indigo-700 underline hover:text-indigo-900"
          >
            Sign in again
          </Link>
          <button
            type="button"
            onClick={clearSessionExpiredMessage}
            className="ml-3 rounded px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100"
          >
            Dismiss
          </button>
        </div>
      )}
    </header>
  );
}

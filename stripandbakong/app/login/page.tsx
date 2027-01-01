"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowRight,
  CheckCircle2,
  KeyRound,
  LogIn,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import { startIamLogin } from "@/lib/iam-auth";
import { useStore } from "@/lib/store";

function LoginFormContent() {
  const searchParams = useSearchParams();
  const nextPath = searchParams.get("next") || "/";
  const { user, customer, accessToken, refreshToken, sessionExpiredMessage, logout } =
    useStore();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleIamSignIn = async () => {
    setStarting(true);
    setError(null);
    try {
      await startIamLogin(nextPath);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "We couldn't start sign-in right now. Please try again."
      );
      setStarting(false);
    }
  };

  return (
    <div className="mx-auto max-w-lg px-4 py-12 sm:px-6 sm:py-16">
      <div className="surface-card overflow-hidden rounded-[2rem]">
        <div className="relative bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 px-8 py-7 text-white">
          <div
            aria-hidden="true"
            className="hero-grid-bg pointer-events-none absolute inset-0 opacity-60"
          />
          <div className="relative">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-indigo-200">
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Secure Account Sign-In</span>
            </div>
            <h1 className="mt-3 text-2xl font-bold tracking-[-0.025em]">
              Sign In to KhmerPayShop
            </h1>
            <p className="mt-1.5 text-sm leading-6 text-slate-300">
              Sign in with your account to place orders, track deliveries, and pay safely
              with Bakong KHQR or card.
            </p>
          </div>
        </div>

        <div className="p-8">
          {sessionExpiredMessage && !user && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
            >
              {sessionExpiredMessage}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              {error}
            </div>
          )}

          {user && accessToken ? (
            <div className="space-y-5">
              <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/70 p-4 text-sm text-emerald-950">
                <div className="flex items-center gap-2 font-bold">
                  <CheckCircle2 className="h-5 w-5 text-emerald-600" aria-hidden="true" />
                  <span>Signed in as {user.name}</span>
                </div>
                <dl className="mt-3 space-y-1.5 text-xs text-emerald-900">
                  <div>
                    <dt className="inline font-semibold">Email: </dt>
                    <dd className="inline font-mono">{user.email}</dd>
                  </div>
                  {customer?.phoneNumber && (
                    <div>
                      <dt className="inline font-semibold">Phone: </dt>
                      <dd className="inline font-mono">{customer.phoneNumber}</dd>
                    </div>
                  )}
                  <div>
                    <dt className="inline font-semibold">Session: </dt>
                    <dd className="inline font-medium text-emerald-700">
                      {refreshToken
                        ? "Active (stays signed in automatically)"
                        : "Active"}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="flex flex-wrap gap-3">
                <Link
                  href={nextPath.startsWith("/") ? nextPath : "/"}
                  className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700"
                >
                  <span>Continue to Storefront</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <button
                  type="button"
                  onClick={logout}
                  className="inline-flex min-h-[48px] items-center justify-center rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-stone-50"
                >
                  Sign Out
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              <button
                type="button"
                onClick={() => void handleIamSignIn()}
                disabled={starting}
                className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-base font-semibold text-white shadow-xs transition-all hover:bg-indigo-700 disabled:opacity-60"
              >
                <LogIn className="h-5 w-5" aria-hidden="true" />
                <span>
                  {starting ? "Redirecting to sign in..." : "Sign In to Your Account"}
                </span>
              </button>

              <div className="space-y-3 rounded-2xl border border-stone-200/80 bg-stone-50/70 p-4 text-xs text-slate-700">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck
                    className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
                    aria-hidden="true"
                  />
                  <p>
                    Protected sign-in keeps your account and payment details private.
                  </p>
                </div>
                <div className="flex items-start gap-2.5">
                  <UserCheck
                    className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600"
                    aria-hidden="true"
                  />
                  <p>
                    Automatically fills in your saved contact details at checkout.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-md px-4 py-12 text-center text-sm text-slate-500">
          Loading sign-in...
        </div>
      }
    >
      <LoginFormContent />
    </Suspense>
  );
}

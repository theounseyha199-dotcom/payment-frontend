"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertCircle, Loader2 } from "lucide-react";
import { exchangeIamCode } from "@/lib/api";
import { consumePkceSession } from "@/lib/iam-auth";
import { useStore } from "@/lib/store";

function CallbackContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { setIamSession } = useStore();
  const [error, setError] = useState<string | null>(null);
  const handledRef = useRef(false);

  useEffect(() => {
    const oauthError = searchParams.get("error");
    const code = searchParams.get("code");
    const state = searchParams.get("state");

    const run = async () => {
      if (handledRef.current) return;
      handledRef.current = true;

      if (oauthError) {
        setError("Sign-in was cancelled or couldn't be completed. Please try again.");
        return;
      }

      const { codeVerifier, expectedState, nextPath } = consumePkceSession();
      if (!code || !codeVerifier) {
        setError("Your sign-in link has expired. Please try signing in again.");
        return;
      }
      if (expectedState && state !== expectedState) {
        setError("For your security, please start sign-in again.");
        return;
      }

      const redirectUri =
        process.env.NEXT_PUBLIC_IAM_REDIRECT_URI ||
        `${window.location.origin}/auth/callback`;

      try {
        const session = await exchangeIamCode({ code, codeVerifier, redirectUri });
        setIamSession({
          accessToken: session.accessToken,
          refreshToken: session.refreshToken,
          expiresAt: session.expiresAt,
          user: session.user,
          customer: session.customer,
        });
        router.replace(nextPath || "/");
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "We couldn't complete sign-in right now. Please try again."
        );
      }
    };

    const timer = setTimeout(() => {
      void run();
    }, 0);
    return () => clearTimeout(timer);
  }, [router, searchParams, setIamSession]);

  if (error) {
    return (
      <div className="mx-auto max-w-md px-4 py-14 text-center">
        <div className="rounded-3xl border border-red-200 bg-white p-8 shadow-sm">
          <AlertCircle className="mx-auto h-12 w-12 text-red-600" aria-hidden="true" />
          <h1 className="mt-4 text-xl font-bold text-slate-950">Sign-In Unsuccessful</h1>
          <p className="mt-2 text-sm text-red-700">{error}</p>
          <Link
            href="/login"
            className="mt-6 inline-flex min-h-[44px] items-center rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Try Again
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md px-4 py-16 text-center">
      <div className="rounded-3xl border border-slate-200 bg-white p-8 shadow-sm">
        <Loader2
          className="mx-auto h-10 w-10 animate-spin text-indigo-600"
          aria-hidden="true"
        />
        <h1 className="mt-4 text-lg font-bold text-slate-950">
          Signing you in...
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Loading your account details, just a moment.
        </p>
      </div>
    </div>
  );
}

export default function AuthCallbackPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-md px-4 py-16 text-center text-sm text-slate-500">
          Signing you in...
        </div>
      }
    >
      <CallbackContent />
    </Suspense>
  );
}

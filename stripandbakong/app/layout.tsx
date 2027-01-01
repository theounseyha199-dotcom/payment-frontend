import { Suspense } from "react";
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Navbar } from "@/components/Navbar";
import { StoreProvider } from "@/lib/store";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "KhmerPayShop | Bakong KHQR & Stripe E-Commerce",
  description:
    "E-commerce checkout storefront powered by Spring Boot Microservices and FastAPI Payment Service with Bakong KHQR and Stripe Checkout.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col text-slate-900 selection:bg-indigo-600/15 selection:text-indigo-900">
        <StoreProvider>
          <Suspense
            fallback={
              <header className="h-[72px] border-b border-stone-200/80 bg-white/90" />
            }
          >
            <Navbar />
          </Suspense>
          <main id="main-content" className="flex-1">
            {children}
          </main>
          <footer className="mt-16 border-t border-stone-200/80 bg-white/80 backdrop-blur">
            <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6">
              <div className="space-y-1">
                <p className="font-semibold text-slate-800">
                  KhmerPayShop · Commerce &amp; Payment Suite
                </p>
                <p>
                  Fast, secure checkout with Bakong KHQR and Stripe cards.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200/80 bg-rose-50 px-2.5 py-1 font-semibold text-rose-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#E1232E]" />
                  Bakong KHQR
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200/80 bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-indigo-600" />
                  Stripe 4 UI Modes
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                  Verified Payments
                </span>
              </div>
            </div>
          </footer>
        </StoreProvider>
      </body>
    </html>
  );
}

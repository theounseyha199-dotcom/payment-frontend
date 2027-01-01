import { NextRequest, NextResponse } from "next/server";
import { SERVICES } from "@/lib/server-services";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ paymentId: string }> }
) {
  const auth = req.headers.get("authorization");
  if (!auth) {
    return NextResponse.json({ detail: "Please sign in to continue." }, { status: 401 });
  }
  try {
    const { paymentId } = await context.params;
    const qs = req.nextUrl.search || "";
    const res = await fetch(
      `${SERVICES.PAYMENT_URL}/api/payments/${encodeURIComponent(paymentId)}${qs}`,
      {
        headers: { Authorization: auth },
        cache: "no-store",
      }
    );
    const text = await res.text();
    return new NextResponse(text, {
      status: res.status,
      headers: { "Content-Type": res.headers.get("content-type") || "application/json" },
    });
  } catch {
    return NextResponse.json(
      { detail: "Payments are temporarily unavailable. Please try again in a moment." },
      { status: 503 }
    );
  }
}

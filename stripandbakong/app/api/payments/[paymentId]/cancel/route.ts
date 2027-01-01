import { NextRequest, NextResponse } from "next/server";
import { SERVICES } from "@/lib/server-services";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ paymentId: string }> }
) {
  const auth = req.headers.get("authorization");
  if (!auth) {
    return NextResponse.json(
      { detail: "Please sign in to continue." },
      { status: 401 }
    );
  }
  try {
    const { paymentId } = await context.params;
    const res = await fetch(
      `${SERVICES.PAYMENT_URL}/api/payments/${encodeURIComponent(paymentId)}/cancel`,
      {
        method: "POST",
        headers: { Authorization: auth },
        cache: "no-store",
      }
    );
    const text = await res.text();
    return new NextResponse(text, {
      status: res.status,
      headers: {
        "Content-Type": res.headers.get("content-type") || "application/json",
      },
    });
  } catch {
    return NextResponse.json(
      { detail: "We couldn't cancel this payment right now. Please try again." },
      { status: 503 }
    );
  }
}

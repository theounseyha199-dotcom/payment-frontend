import { NextRequest, NextResponse } from "next/server";
import { SERVICES } from "@/lib/server-services";

export async function GET(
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
      `${SERVICES.PAYMENT_URL}/api/payments/${encodeURIComponent(paymentId)}/qr`,
      {
        headers: { Authorization: auth },
        cache: "no-store",
      }
    );
    const contentType = res.headers.get("content-type") || "application/octet-stream";
    const data = await res.arrayBuffer();
    return new NextResponse(data, {
      status: res.status,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { detail: "Unable to load the QR code right now. Please try again." },
      { status: 503 }
    );
  }
}

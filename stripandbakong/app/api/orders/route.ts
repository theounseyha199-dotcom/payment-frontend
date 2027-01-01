import { NextRequest, NextResponse } from "next/server";
import { SERVICES } from "@/lib/server-services";

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!auth) {
    return NextResponse.json({ detail: "Please sign in to continue." }, { status: 401 });
  }
  try {
    const customerId = req.nextUrl.searchParams.get("customerId");
    const qs = customerId ? `?customerId=${encodeURIComponent(customerId)}` : "";
    const res = await fetch(`${SERVICES.ORDER_URL}/api/orders${qs}`, {
      headers: { Authorization: auth },
      cache: "no-store",
    });
    const text = await res.text();
    return new NextResponse(text, {
      status: res.status,
      headers: { "Content-Type": res.headers.get("content-type") || "application/json" },
    });
  } catch {
    return NextResponse.json(
      { detail: "Orders are temporarily unavailable. Please try again in a moment." },
      { status: 503 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!auth) {
    return NextResponse.json({ detail: "Please sign in to continue." }, { status: 401 });
  }
  try {
    const body = await req.text();
    const res = await fetch(`${SERVICES.ORDER_URL}/api/orders`, {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": "application/json",
      },
      body,
      cache: "no-store",
    });
    const text = await res.text();
    return new NextResponse(text, {
      status: res.status,
      headers: { "Content-Type": res.headers.get("content-type") || "application/json" },
    });
  } catch {
    return NextResponse.json(
      { detail: "Orders are temporarily unavailable. Please try again in a moment." },
      { status: 503 }
    );
  }
}

import { NextRequest, NextResponse } from "next/server";
import { resolveProductImage } from "@/lib/products";
import { SERVICES } from "@/lib/server-services";

export async function GET(req: NextRequest) {
  try {
    const category = req.nextUrl.searchParams.get("category");
    const qs = category ? `?category=${encodeURIComponent(category)}` : "";
    const res = await fetch(`${SERVICES.PRODUCT_URL}/api/products${qs}`, {
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) {
      return NextResponse.json(
        { detail: "We couldn't load the products right now. Please try again in a moment." },
        { status: res.status }
      );
    }
    const items = JSON.parse(text) as Array<Record<string, unknown>>;
    const normalized = items.map((p) => {
      const id = String(p.productId || p.id);
      const sku = String(p.sku || "");
      return {
        id,
        businessId: String(p.businessId || "11111111-1111-1111-1111-111111111111"),
        sku,
        name: String(p.name || ""),
        category: String(p.category || "General"),
        price: Number(p.price || 0),
        currency: String(p.currency || "USD"),
        badge: p.badge ? String(p.badge) : null,
        accent: String(p.accent || "from-indigo-500 to-violet-600"),
        description: String(p.description || ""),
        highlights: Array.isArray(p.highlights) ? p.highlights.map(String) : [],
        stock: Number(p.stock ?? 0),
        imageUrl: resolveProductImage(id, sku, p.imageUrl ? String(p.imageUrl) : null),
      };
    });
    return NextResponse.json(normalized);
  } catch {
    return NextResponse.json(
      { detail: "Our store catalog is temporarily unavailable. Please try again in a moment." },
      { status: 503 }
    );
  }
}

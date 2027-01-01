import { Product } from "./types";

export const PRODUCT_IMAGE_POOL: readonly string[] = [
  "/products/daily-sunscreen-spf50.jpg",
  "/products/cetaphil-sun-yellow.jpg",
  "/products/luce-aloe-sunscreen.jpg",
  "/products/nivea-nourishing-milk.jpg",
  "/products/nivea-shea-smooth.jpg",
  "/products/sunscreen-beach-cream.jpg",
  "/products/cetaphil-sun-sky.jpg",
  "/products/orange-beach-sunscreen.jpg",
];

export const PRODUCT_IMAGE_DIMENSIONS: Record<
  string,
  { width: number; height: number }
> = {
  "/products/daily-sunscreen-spf50.jpg": { width: 736, height: 1104 },
  "/products/cetaphil-sun-yellow.jpg": { width: 736, height: 1104 },
  "/products/luce-aloe-sunscreen.jpg": { width: 735, height: 919 },
  "/products/nivea-nourishing-milk.jpg": { width: 736, height: 1308 },
  "/products/nivea-shea-smooth.jpg": { width: 736, height: 1041 },
  "/products/sunscreen-beach-cream.jpg": { width: 736, height: 1104 },
  "/products/cetaphil-sun-sky.jpg": { width: 736, height: 1104 },
  "/products/orange-beach-sunscreen.jpg": { width: 736, height: 1041 },
};

const PRODUCT_IMAGE_BY_ID: Record<string, string> = {
  "22222222-2222-2222-2222-222222222201": "/products/daily-sunscreen-spf50.jpg",
  "22222222-2222-2222-2222-222222222202": "/products/cetaphil-sun-yellow.jpg",
  "22222222-2222-2222-2222-222222222203": "/products/luce-aloe-sunscreen.jpg",
  "22222222-2222-2222-2222-222222222204": "/products/nivea-nourishing-milk.jpg",
  "22222222-2222-2222-2222-222222222205": "/products/nivea-shea-smooth.jpg",
  "22222222-2222-2222-2222-222222222206": "/products/sunscreen-beach-cream.jpg",
  "22222222-2222-2222-2222-222222222207": "/products/cetaphil-sun-sky.jpg",
  "22222222-2222-2222-2222-222222222208": "/products/orange-beach-sunscreen.jpg",
  "prod-khqr-test": "/products/daily-sunscreen-spf50.jpg",
  "prod-cetaphil-gel": "/products/cetaphil-sun-yellow.jpg",
  "prod-luce-aloe": "/products/luce-aloe-sunscreen.jpg",
  "prod-nivea-milk": "/products/nivea-nourishing-milk.jpg",
  "prod-nivea-shea": "/products/nivea-shea-smooth.jpg",
  "prod-beach-cream": "/products/sunscreen-beach-cream.jpg",
  "prod-kampot-pepper": "/products/luce-aloe-sunscreen.jpg",
  "prod-mondulkiri-coffee": "/products/nivea-nourishing-milk.jpg",
};

const PRODUCT_IMAGE_BY_SKU: Record<string, string> = {
  "TEST-KHQR-001": "/products/daily-sunscreen-spf50.jpg",
  "SUN-CET-002": "/products/cetaphil-sun-yellow.jpg",
  "SUN-LUC-003": "/products/luce-aloe-sunscreen.jpg",
  "BDY-NIV-004": "/products/nivea-nourishing-milk.jpg",
  "BDY-SHE-005": "/products/nivea-shea-smooth.jpg",
  "SUN-BCH-006": "/products/sunscreen-beach-cream.jpg",
  "SUN-SEN-007": "/products/cetaphil-sun-sky.jpg",
  "SUN-COR-008": "/products/orange-beach-sunscreen.jpg",
};

export function resolveProductImage(
  id: string,
  sku?: string | null,
  explicitUrl?: string | null
): string {
  if (explicitUrl && explicitUrl.trim().length > 0) {
    return explicitUrl.trim();
  }
  if (id && PRODUCT_IMAGE_BY_ID[id]) {
    return PRODUCT_IMAGE_BY_ID[id];
  }
  if (sku && PRODUCT_IMAGE_BY_SKU[sku]) {
    return PRODUCT_IMAGE_BY_SKU[sku];
  }
  let hash = 0;
  const seed = id || sku || "default";
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return PRODUCT_IMAGE_POOL[hash % PRODUCT_IMAGE_POOL.length];
}

export function getProductImageDimensions(imageUrl?: string | null): {
  width: number;
  height: number;
} {
  if (imageUrl && PRODUCT_IMAGE_DIMENSIONS[imageUrl]) {
    return PRODUCT_IMAGE_DIMENSIONS[imageUrl];
  }
  return { width: 736, height: 1104 };
}

export const PRODUCTS: Product[] = [
  {
    id: "22222222-2222-2222-2222-222222222201",
    name: "Daily Sunscreen Mini Sachet (KHQR Test)",
    category: "Testing",
    price: 0.01,
    description:
      "One-cent SPF 50+ travel sample designed so you can scan and pay a real Dynamic KHQR with any Cambodian banking app.",
    badge: "Real KHQR Test ($0.01)",
    accent: "from-rose-600 to-red-700",
    sku: "TEST-KHQR-001",
    imageUrl: "/products/daily-sunscreen-spf50.jpg",
  },
  {
    id: "22222222-2222-2222-2222-222222222202",
    name: "Cetaphil SUN SPF 50+ Light Gel (50mL)",
    category: "Sunscreen",
    price: 18.5,
    description:
      "High UVA/UVB broad-spectrum light gel formulated for sensitive skin with non-greasy fast absorption.",
    badge: "Bestseller",
    accent: "from-amber-500 to-orange-600",
    sku: "SUN-CET-002",
    imageUrl: "/products/cetaphil-sun-yellow.jpg",
  },
  {
    id: "22222222-2222-2222-2222-222222222203",
    name: "Luce Aloe Vera Daily Sunscreen SPF 50",
    category: "Sunscreen",
    price: 12.0,
    description:
      "Cooling aloe vera daily sunscreen (SPF 50 PA+++) that hydrates while delivering an instant luminous finish.",
    badge: "Aloe Formula",
    accent: "from-emerald-600 to-teal-700",
    sku: "SUN-LUC-003",
    imageUrl: "/products/luce-aloe-sunscreen.jpg",
  },
  {
    id: "22222222-2222-2222-2222-222222222204",
    name: "NIVEA Nourishing Body Milk (400mL)",
    category: "Body Care",
    price: 14.5,
    description:
      "72-hour deep moisture care enriched with pure hyaluronic acid and natural almond oil for dry to very dry skin.",
    badge: "72h Moisture",
    accent: "from-blue-700 to-indigo-900",
    sku: "BDY-NIV-004",
    imageUrl: "/products/nivea-nourishing-milk.jpg",
  },
  {
    id: "22222222-2222-2222-2222-222222222205",
    name: "NIVEA Shea Smooth Body Lotion 72h",
    category: "Body Care",
    price: 15.5,
    description:
      "Silky smooth body lotion infused with shea butter, pure hyaluron, and deep nourish serum for lasting softness.",
    badge: "Popular",
    accent: "from-indigo-600 to-violet-700",
    sku: "BDY-SHE-005",
    imageUrl: "/products/nivea-shea-smooth.jpg",
  },
  {
    id: "22222222-2222-2222-2222-222222222206",
    name: "Active Protection Sunscreen SPF 50+ PA++++",
    category: "Sunscreen",
    price: 16.0,
    description:
      "Water-resistant, lightweight UV shield cream crafted for all skin types during outdoor and beach days.",
    badge: "Water Resistant",
    accent: "from-sky-500 to-blue-600",
    sku: "SUN-BCH-006",
    imageUrl: "/products/sunscreen-beach-cream.jpg",
  },
];

export function formatUSD(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function formatKHR(amount: number): string {
  return `${new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 0,
  }).format(Math.round(amount))} KHR`;
}

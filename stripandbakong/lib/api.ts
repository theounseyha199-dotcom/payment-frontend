import { toFriendlyError } from "./friendly-messages";
import {
  getValidAccessToken,
  refreshIamSession,
} from "./session-manager";
import {
  BackendPaymentRecord,
  CustomerProfile,
  OrderItem,
  Product,
  SpringOrderResponse,
  StripeCheckoutCreateResponse,
  StripePublicConfig,
  StripeSessionStatusResponse,
  StripeUIMode,
  UnifiedPaymentMethod,
  UnifiedPaymentResponse,
  User,
} from "./types";

export const PAYMENT_API_BASE =
  process.env.NEXT_PUBLIC_PAYMENT_API_URL?.replace(/\/$/, "") ||
  "http://localhost:8000";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function parseErrorDetail(res: Response): Promise<string> {
  let raw = "";
  try {
    const body = await res.json();
    if (typeof body?.detail === "string") {
      raw = body.detail;
    } else if (typeof body?.message === "string") {
      raw = body.message;
    } else if (Array.isArray(body?.detail)) {
      raw = body.detail
        .map((d: { msg?: string }) => d.msg || "")
        .filter(Boolean)
        .join("; ");
    }
  } catch {
    // fallback handled by toFriendlyError
  }
  return toFriendlyError(raw, res.status);
}

async function bffRequest<T>(
  path: string,
  options?: { method?: string; body?: unknown; accessToken?: string | null }
): Promise<T> {
  const buildHeaders = (token?: string | null): Record<string, string> => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  };

  const payload =
    options?.body !== undefined ? JSON.stringify(options.body) : undefined;
  let token = options?.accessToken
    ? await getValidAccessToken(options.accessToken)
    : null;

  let res: Response;
  try {
    res = await fetch(path, {
      method: options?.method || "GET",
      headers: buildHeaders(token),
      body: payload,
      cache: "no-store",
    });

    // Automatically catch expired access tokens (401), refresh once, and retry the request.
    if (res.status === 401 && options?.accessToken) {
      const refreshed = await refreshIamSession();
      if (refreshed?.accessToken) {
        token = refreshed.accessToken;
        res = await fetch(path, {
          method: options?.method || "GET",
          headers: buildHeaders(token),
          body: payload,
          cache: "no-store",
        });
      }
    }
  } catch (err) {
    throw new ApiError(toFriendlyError(err, 503), 503);
  }

  if (!res.ok) {
    throw new ApiError(await parseErrorDetail(res), res.status);
  }
  return res.json() as Promise<T>;
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${PAYMENT_API_BASE}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers || {}),
      },
      cache: "no-store",
    });
  } catch (err) {
    throw new ApiError(toFriendlyError(err, 503), 503);
  }

  if (!res.ok) {
    throw new ApiError(await parseErrorDetail(res), res.status);
  }

  return res.json() as Promise<T>;
}

// ============================================================================
// Part 3: IAM Auth, Product Service, Customer Service, Order Service, Section C Payments
// ============================================================================

export async function exchangeIamCode(params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<{
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  expiresAt: number;
  user: User;
  customer: CustomerProfile | null;
}> {
  return bffRequest("/api/auth/exchange", { method: "POST", body: params });
}

export async function fetchIamMeAndCustomer(accessToken: string): Promise<{
  user: User;
  customer: CustomerProfile | null;
}> {
  return bffRequest("/api/auth/me", { accessToken });
}

export async function fetchProducts(category?: string): Promise<Product[]> {
  const qs =
    category && category !== "All"
      ? `?category=${encodeURIComponent(category)}`
      : "";
  return bffRequest<Product[]>(`/api/products${qs}`);
}

export async function fetchProductById(productId: string): Promise<Product> {
  return bffRequest<Product>(`/api/products/${encodeURIComponent(productId)}`);
}

export async function createSpringOrder(
  accessToken: string,
  params: {
    customerId: string;
    businessId: string;
    deliveryAddress: string;
    items: Array<{ productId: string; quantity: number; unitPrice: number }>;
  }
): Promise<SpringOrderResponse> {
  return bffRequest<SpringOrderResponse>("/api/orders", {
    method: "POST",
    accessToken,
    body: params,
  });
}

export async function fetchSpringOrders(
  accessToken: string,
  customerId?: string
): Promise<SpringOrderResponse[]> {
  const qs = customerId ? `?customerId=${encodeURIComponent(customerId)}` : "";
  return bffRequest<SpringOrderResponse[]>(`/api/orders${qs}`, { accessToken });
}

export async function fetchSpringOrderById(
  accessToken: string,
  orderId: string
): Promise<SpringOrderResponse> {
  return bffRequest<SpringOrderResponse>(
    `/api/orders/${encodeURIComponent(orderId)}`,
    { accessToken }
  );
}

/**
 * Section C: POST /api/payments
 * Notice: NEVER sends an amount — Payment Service reads the authoritative total from Order Service!
 */
export async function createUnifiedPayment(
  accessToken: string,
  params: {
    orderId: string;
    method: UnifiedPaymentMethod;
    uiMode?: StripeUIMode;
    currency?: "USD" | "KHR";
    customerEmail?: string;
    description?: string;
    expiresInMinutes?: number;
    returnUrl?: string;
    successUrl?: string;
    cancelUrl?: string;
  }
): Promise<UnifiedPaymentResponse> {
  const origin =
    typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
  const defaultReturn = `${origin}/payment/return?session_id={CHECKOUT_SESSION_ID}&order_id=${encodeURIComponent(params.orderId)}`;
  const defaultCancel = `${origin}/checkout/${encodeURIComponent(params.orderId)}?cancelled=true`;

  return bffRequest<UnifiedPaymentResponse>("/api/payments", {
    method: "POST",
    accessToken,
    body: {
      order_id: params.orderId,
      method: params.method,
      ui_mode: params.uiMode || "elements",
      currency: params.currency || "USD",
      customer_email: params.customerEmail,
      description: params.description,
      expires_in_minutes: params.expiresInMinutes ?? 5,
      include_qr_image: true,
      return_url: params.returnUrl || defaultReturn,
      success_url: params.successUrl || defaultReturn,
      cancel_url: params.cancelUrl || defaultCancel,
    },
  });
}

/** Section C: GET /api/payments/{id} */
export async function getUnifiedPaymentStatus(
  accessToken: string,
  paymentId: string,
  opts?: { refresh?: boolean; force?: boolean; includeStripeSnapshot?: boolean }
): Promise<UnifiedPaymentResponse> {
  const params = new URLSearchParams();
  if (opts?.refresh !== undefined) params.set("refresh", String(opts.refresh));
  if (opts?.force !== undefined) params.set("force", String(opts.force));
  if (opts?.includeStripeSnapshot !== undefined) {
    params.set("include_stripe_snapshot", String(opts.includeStripeSnapshot));
  }
  const qs = params.toString() ? `?${params.toString()}` : "";
  return bffRequest<UnifiedPaymentResponse>(
    `/api/payments/${encodeURIComponent(paymentId)}${qs}`,
    { accessToken }
  );
}

export async function cancelUnifiedPayment(
  accessToken: string,
  paymentId: string
): Promise<UnifiedPaymentResponse> {
  return bffRequest<UnifiedPaymentResponse>(
    `/api/payments/${encodeURIComponent(paymentId)}/cancel`,
    { method: "POST", accessToken }
  );
}

// ============================================================================
// Direct Payment Service helpers (Stripe UI Modes Lab & Payment Ledger)
// ============================================================================

export async function fetchStripeConfig(): Promise<StripePublicConfig> {
  return apiRequest<StripePublicConfig>("/api/stripe/config");
}

export async function createStripeCheckoutSession(params: {
  orderId: string;
  uiMode: StripeUIMode;
  currency?: string;
  customerEmail?: string;
  items: OrderItem[];
  returnUrl?: string;
  successUrl?: string;
  cancelUrl?: string;
}): Promise<StripeCheckoutCreateResponse> {
  const origin =
    typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
  const defaultReturn = `${origin}/payment/return?session_id={CHECKOUT_SESSION_ID}&order_id=${encodeURIComponent(params.orderId)}`;
  const defaultCancel = `${origin}/checkout/${encodeURIComponent(params.orderId)}?cancelled=true`;

  return apiRequest<StripeCheckoutCreateResponse>("/api/stripe/checkout-sessions", {
    method: "POST",
    body: JSON.stringify({
      order_id: params.orderId,
      ui_mode: params.uiMode,
      currency: params.currency || "USD",
      customer_email: params.customerEmail,
      line_items: params.items.map((item) => ({
        name: item.name,
        unit_amount: item.unitAmount.toFixed(2),
        quantity: item.quantity,
      })),
      return_url: params.returnUrl || defaultReturn,
      success_url: params.successUrl || defaultReturn,
      cancel_url: params.cancelUrl || defaultCancel,
    }),
  });
}

export async function getStripeSessionStatus(
  sessionId: string,
  includeStripeSnapshot = true
): Promise<StripeSessionStatusResponse> {
  const q = includeStripeSnapshot ? "?include_stripe_snapshot=true" : "";
  return apiRequest<StripeSessionStatusResponse>(
    `/api/stripe/sessions/${encodeURIComponent(sessionId)}/status${q}`
  );
}

export async function listBackendPayments(
  orderId?: string
): Promise<{ total: number; items: BackendPaymentRecord[] }> {
  const q = orderId ? `?order_id=${encodeURIComponent(orderId)}` : "";
  return apiRequest<{ total: number; items: BackendPaymentRecord[] }>(`/api/payments${q}`);
}

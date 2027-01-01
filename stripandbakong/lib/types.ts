export interface User {
  uuid: string;
  username: string;
  email: string;
  name: string;
  givenName?: string;
  familyName?: string;
  roles?: string[];
}

export interface CustomerProfile {
  customerId: string;
  username: string;
  familyName: string;
  givenName: string;
  email: string;
  phoneNumber: string;
  customerStatus: string;
}

export interface Product {
  id: string;
  businessId?: string;
  name: string;
  category: string;
  price: number;
  currency?: string;
  description: string;
  highlights?: string[];
  stock?: number;
  badge?: string | null;
  accent: string;
  sku: string;
  imageUrl?: string | null;
}

export interface CartItem {
  product: Product;
  quantity: number;
}

export type OrderStatus = "pending" | "paid" | "failed" | "expired" | "cancelled";

export interface OrderItem {
  productId: string;
  name: string;
  unitAmount: number;
  quantity: number;
}

export interface Order {
  id: string;
  customerId?: string;
  businessId?: string;
  deliveryAddress?: string;
  customerEmail: string;
  customerName: string;
  items: OrderItem[];
  total: number;
  currency: "USD";
  status: OrderStatus;
  paymentMethod?: "bakong_khqr" | "stripe";
  paymentId?: string;
  transactionRef?: string;
  stripeSessionId?: string;
  khqrMd5?: string;
  createdAt: string;
  paidAt?: string;
}

export interface SpringOrderResponse {
  orderId: string;
  customerId: string;
  businessId: string;
  deliveryAddress?: string;
  total: number | string;
  status: string;
  paymentId?: string | null;
  createdAt: string;
  items?: Array<{
    productId: string;
    quantity: number;
    unitPrice: number | string;
    subtotal?: number | string;
  }>;
}

export interface BackendPaymentRecord {
  id: string;
  order_id: string;
  amount: string;
  currency: string;
  method: "bakong_khqr" | "stripe";
  status: "pending" | "processing" | "paid" | "failed" | "expired" | "refunded" | "cancelled";
  transaction_ref: string | null;
  receiver_account: string | null;
  bill_number: string | null;
  khqr_md5: string | null;
  bakong_hash: string | null;
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  expires_at: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export type UnifiedPaymentMethod = "BAKONG" | "STRIPE";
export type UnifiedPaymentStatus = "PENDING" | "PAID" | "FAILED" | "EXPIRED" | "CANCELLED";

export interface UnifiedPaymentResponse {
  id: string;
  order_id: string;
  method: UnifiedPaymentMethod;
  status: UnifiedPaymentStatus;
  amount: string;
  currency: string;
  order_total_usd: string | null;
  transaction_ref: string | null;
  order_synced: boolean;
  receiver_account: string | null;
  bill_number: string | null;
  khqr_string: string | null;
  khqr_md5: string | null;
  qr_url: string | null;
  qr_image_base64: string | null;
  recommended_poll_interval_seconds: number | null;
  verification: {
    verified: boolean;
    account_matched: boolean | null;
    currency_matched: boolean | null;
    amount_matched: boolean | null;
    mismatch_reason: string | null;
  } | null;
  cached: boolean | null;
  daily_requests_used: number | null;
  daily_request_limit: number | null;
  ui_mode: StripeUIMode | null;
  session_id: string | null;
  client_secret: string | null;
  checkout_url: string | null;
  publishable_key: string | null;
  webhook_confirmed: boolean;
  stripe_session_status: string | null;
  stripe_payment_status: string | null;
  expires_at: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export type StripeUIMode = "elements" | "form" | "embedded_page" | "hosted_page";

export interface StripePublicConfig {
  configured: boolean;
  publishable_key: string;
  default_currency: string;
  supported_ui_modes: StripeUIMode[];
}

export interface StripeCheckoutCreateResponse {
  payment: BackendPaymentRecord;
  session_id: string;
  ui_mode: StripeUIMode;
  client_secret: string | null;
  checkout_url: string | null;
  publishable_key: string;
}

export interface StripeSessionStatusResponse {
  session_id: string;
  payment: BackendPaymentRecord;
  webhook_confirmed: boolean;
  stripe_session_status: string | null;
  stripe_payment_status: string | null;
}

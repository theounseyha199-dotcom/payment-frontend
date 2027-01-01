/**
 * Translates raw backend, HTTP, or network errors and internal status codes
 * into clear, friendly language for shoppers.
 */

const TECHNICAL_PATTERNS: ReadonlyArray<{ pattern: RegExp; friendly: string }> = [
  {
    pattern: /already\s+(been\s+)?paid/i,
    friendly: "This order has already been paid.",
  },
  {
    pattern: /cannot\s+cancel.*paid/i,
    friendly: "This payment is already complete and cannot be cancelled.",
  },
  {
    pattern: /cannot\s+be\s+paid|cancelled|cancelling/i,
    friendly: "This order is cancelled and can no longer be paid.",
  },
  {
    pattern: /fetch failed|failed to fetch|econnrefused|networkerror|enotfound|etimedout/i,
    friendly: "Our service is temporarily unavailable. Please try again in a moment.",
  },
  {
    pattern: /product service|could not load products/i,
    friendly: "We couldn't load products right now. Please refresh in a moment.",
  },
  {
    pattern: /customer service|customer profile/i,
    friendly: "We couldn't load your profile right now. Please try again in a moment.",
  },
  {
    pattern: /order service/i,
    friendly: "We couldn't reach your order right now. Please try again in a moment.",
  },
  {
    pattern: /payment service/i,
    friendly: "Payments are temporarily unavailable. Please try again in a moment.",
  },
  {
    pattern: /bakong.*(unavailable|503|busy|timeout|rate|quota|100|error)/i,
    friendly: "Bakong is temporarily busy. Please try again in a moment.",
  },
  {
    pattern: /stripe.*(not configured|secret|publishable|client_secret|checkout_url|unavailable)/i,
    friendly: "Card payment is temporarily unavailable. Please try again or use Bakong KHQR.",
  },
  {
    pattern: /authorization|bearer|jwt|token|pkce|oauth|invalid_grant|session.*expired|iam/i,
    friendly: "Your session has expired. Please sign in again.",
  },
  {
    pattern: /forbidden|audience|permission|not authorized/i,
    friendly: "You don't have permission to do that. Please sign in again.",
  },
  {
    pattern: /not found|404/i,
    friendly: "We couldn't find that item or order.",
  },
  {
    pattern: /^api error \(\d+\)$/i,
    friendly: "Something went wrong. Please try again.",
  },
];

export function toFriendlyError(
  raw: unknown,
  status?: number,
  fallback = "Something went wrong. Please try again."
): string {
  const message =
    typeof raw === "string"
      ? raw.trim()
      : raw instanceof Error
      ? raw.message.trim()
      : "";

  if (status === 401) {
    return "Your session has expired. Please sign in again.";
  }
  if (status === 403) {
    return "You don't have permission to perform this action.";
  }
  if (status === 409) {
    if (/cancel/i.test(message)) {
      return "This order is cancelled and can no longer be paid.";
    }
    return "This order has already been paid.";
  }
  if (status === 502 || status === 503 || status === 504) {
    return "Our service is temporarily unavailable. Please try again in a moment.";
  }

  if (!message) {
    return fallback;
  }

  for (const rule of TECHNICAL_PATTERNS) {
    if (rule.pattern.test(message)) {
      return rule.friendly;
    }
  }

  // Hide raw JSON / stack traces / HTTP status jargon
  if (
    message.startsWith("{") ||
    message.startsWith("[") ||
    /http\s*\d{3}|traceback|exception|sql|postgres|mongo|localhost:\d+/i.test(message)
  ) {
    return fallback;
  }

  return message;
}

export function formatFriendlyStatus(status: string | null | undefined): string {
  switch ((status || "").toLowerCase()) {
    case "paid":
    case "approved":
    case "succeeded":
      return "Paid";
    case "pending":
    case "processing":
    case "open":
    case "unpaid":
      return "Waiting for payment";
    case "failed":
      return "Payment failed";
    case "expired":
      return "Expired";
    case "cancelled":
    case "canceled":
    case "cancelling":
      return "Cancelled";
    case "refunded":
      return "Refunded";
    default:
      return "Pending";
  }
}

export function formatFriendlyPaymentMethod(
  method: string | null | undefined
): string {
  switch ((method || "").toLowerCase()) {
    case "bakong_khqr":
    case "bakong":
      return "Bakong KHQR";
    case "stripe":
      return "Card (Stripe)";
    default:
      return "Verified";
  }
}

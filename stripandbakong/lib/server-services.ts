const IAM_URL = (process.env.IAM_SERVICE_URL || "http://localhost:9000").replace(/\/$/, "");
const PRODUCT_URL = (process.env.PRODUCT_SERVICE_URL || "http://localhost:8082").replace(/\/$/, "");
const CUSTOMER_URL = (process.env.CUSTOMER_SERVICE_URL || "http://localhost:8084").replace(/\/$/, "");
const ORDER_URL = (process.env.ORDER_SERVICE_URL || "http://localhost:9292").replace(/\/$/, "");
const PAYMENT_URL = (process.env.PAYMENT_SERVICE_URL || "http://localhost:8000").replace(/\/$/, "");

export const SERVICES = {
  IAM_URL,
  PRODUCT_URL,
  CUSTOMER_URL,
  ORDER_URL,
  PAYMENT_URL,
};

export async function ensureCustomerForIamUser(
  accessToken: string,
  iamUser: {
    username: string;
    email: string;
    givenName?: string | null;
    familyName?: string | null;
    name?: string | null;
    phoneNumber?: string | null;
  }
) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };

  // 1. Try lookup by email via GET /api/customers?email=... (returns [] when not found)
  const lookup = await fetch(
    `${CUSTOMER_URL}/api/customers?email=${encodeURIComponent(iamUser.email)}`,
    { headers, cache: "no-store" }
  );
  if (lookup.ok) {
    const matches = (await lookup.json()) as Array<Record<string, unknown>>;
    if (Array.isArray(matches) && matches.length > 0) {
      return matches[0];
    }
  }

  // 2. If not yet registered in Customer Service, provision an active customer record
  if (lookup.ok || lookup.status === 404) {
    const cleanUsername = (iamUser.username || iamUser.email.split("@")[0] || "customer")
      .replace(/[^a-zA-Z0-9._-]/g, "")
      .slice(0, 30);
    const givenName = iamUser.givenName || iamUser.name?.split(" ")[0] || cleanUsername;
    const familyName =
      iamUser.familyName || iamUser.name?.split(" ").slice(1).join(" ") || "Customer";
    const phoneNumber = iamUser.phoneNumber || "+85512345678";

    const createRes = await fetch(`${CUSTOMER_URL}/api/customers`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        username: cleanUsername,
        givenName,
        familyName,
        email: iamUser.email,
        phoneNumber,
      }),
      cache: "no-store",
    });

    if (createRes.ok) {
      const created = await createRes.json();
      // Re-fetch summary to return normalized CustomerSummary shape
      const refetch = await fetch(
        `${CUSTOMER_URL}/api/customers/${encodeURIComponent(created.customerId)}`,
        { headers, cache: "no-store" }
      );
      if (refetch.ok) return refetch.json();
      return {
        customerId: created.customerId,
        username: created.username || cleanUsername,
        givenName,
        familyName,
        email: iamUser.email,
        phoneNumber,
        customerStatus: "ACTIVE",
      };
    }
  }

  return null;
}

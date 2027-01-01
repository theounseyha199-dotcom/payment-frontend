const PKCE_VERIFIER_KEY = "iam_pkce_code_verifier";
const PKCE_STATE_KEY = "iam_pkce_state";
const PKCE_NEXT_KEY = "iam_pkce_next";

export const IAM_BASE_URL =
  process.env.NEXT_PUBLIC_IAM_URL?.replace(/\/$/, "") || "http://localhost:9000";
export const IAM_CLIENT_ID =
  process.env.NEXT_PUBLIC_IAM_CLIENT_ID || "ecommerce-web";

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomUrlSafe(byteLength = 32): string {
  const arr = new Uint8Array(byteLength);
  crypto.getRandomValues(arr);
  return base64UrlEncode(arr);
}

async function sha256Base64Url(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return base64UrlEncode(new Uint8Array(digest));
}

export async function startIamLogin(nextPath = "/"): Promise<void> {
  const verifier = randomUrlSafe(48);
  const challenge = await sha256Base64Url(verifier);
  const state = randomUrlSafe(24);
  const redirectUri =
    process.env.NEXT_PUBLIC_IAM_REDIRECT_URI ||
    `${window.location.origin}/auth/callback`;

  window.sessionStorage.setItem(PKCE_VERIFIER_KEY, verifier);
  window.sessionStorage.setItem(PKCE_STATE_KEY, state);
  window.sessionStorage.setItem(PKCE_NEXT_KEY, nextPath.startsWith("/") ? nextPath : "/");

  const params = new URLSearchParams({
    response_type: "code",
    client_id: IAM_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: "openid profile email api.read api.write customer.read customer.write",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });

  window.location.href = `${IAM_BASE_URL}/oauth2/authorize?${params.toString()}`;
}

export function consumePkceSession(): {
  codeVerifier: string | null;
  expectedState: string | null;
  nextPath: string;
} {
  const codeVerifier = window.sessionStorage.getItem(PKCE_VERIFIER_KEY);
  const expectedState = window.sessionStorage.getItem(PKCE_STATE_KEY);
  const nextPath = window.sessionStorage.getItem(PKCE_NEXT_KEY) || "/";
  window.sessionStorage.removeItem(PKCE_VERIFIER_KEY);
  window.sessionStorage.removeItem(PKCE_STATE_KEY);
  window.sessionStorage.removeItem(PKCE_NEXT_KEY);
  return { codeVerifier, expectedState, nextPath };
}

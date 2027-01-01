import { CustomerProfile, User } from "./types";

export const STORE_STORAGE_KEY = "khqr_stripe_store_v2";
const REFRESH_SKEW_MS = 30_000;

export interface RefreshedSessionPayload {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  expiresAt: number;
  user: User | null;
  customer: CustomerProfile | null;
}

type SessionListener =
  | { type: "refreshed"; session: RefreshedSessionPayload }
  | { type: "expired"; reason: string };

const listeners = new Set<(event: SessionListener) => void>();

let currentAccessToken: string | null = null;
let currentRefreshToken: string | null = null;
let currentExpiresAt: number | null = null;
let inFlightRefresh: Promise<RefreshedSessionPayload | null> | null = null;

export function decodeJwtExpiryMs(token: string | null | undefined): number | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const payload = JSON.parse(atob(padded)) as { exp?: number };
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

export function isTokenExpiringSoon(
  token: string | null | undefined,
  expiresAt: number | null | undefined,
  skewMs = REFRESH_SKEW_MS
): boolean {
  if (!token) return true;
  const exp = expiresAt ?? decodeJwtExpiryMs(token);
  if (exp === null) return false;
  return Date.now() + skewMs >= exp;
}

export function syncSessionTokens(tokens: {
  accessToken: string | null;
  refreshToken: string | null;
  expiresAt: number | null;
}): void {
  currentAccessToken = tokens.accessToken;
  currentRefreshToken = tokens.refreshToken;
  currentExpiresAt =
    tokens.expiresAt ?? (tokens.accessToken ? decodeJwtExpiryMs(tokens.accessToken) : null);
}

export function getStoredRefreshToken(): string | null {
  if (currentRefreshToken) return currentRefreshToken;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { refreshToken?: string | null };
    return parsed.refreshToken || null;
  } catch {
    return null;
  }
}

export function subscribeSessionEvents(
  listener: (event: SessionListener) => void
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit(event: SessionListener): void {
  for (const listener of listeners) {
    listener(event);
  }
}

function persistRefreshedTokens(session: RefreshedSessionPayload): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(STORE_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    parsed.accessToken = session.accessToken;
    parsed.refreshToken = session.refreshToken;
    parsed.expiresAt = session.expiresAt;
    if (session.user) parsed.user = session.user;
    if (session.customer) parsed.customer = session.customer;
    window.localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // ignore storage errors
  }
}

function clearStoredTokens(): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(STORE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    parsed.accessToken = null;
    parsed.refreshToken = null;
    parsed.expiresAt = null;
    parsed.user = null;
    parsed.customer = null;
    window.localStorage.setItem(STORE_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // ignore storage errors
  }
}

/**
 * Single-flight refresh against Next.js BFF POST /api/auth/refresh.
 * Concurrent 401 callers share the same promise so rotating refresh tokens
 * never invalidate each other.
 */
export async function refreshIamSession(): Promise<RefreshedSessionPayload | null> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  const refreshToken = getStoredRefreshToken();
  if (!refreshToken) {
    const reason = "Your session has expired. Please sign in again.";
    syncSessionTokens({ accessToken: null, refreshToken: null, expiresAt: null });
    clearStoredTokens();
    emit({ type: "expired", reason });
    return null;
  }

  inFlightRefresh = (async () => {
    try {
      const res = await fetch("/api/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
        cache: "no-store",
      });

      if (!res.ok) {
        let reason = "Your session has expired. Please sign in again.";
        try {
          const body = (await res.json()) as { detail?: string };
          if (typeof body?.detail === "string" && body.detail.trim()) {
            reason = body.detail;
          }
        } catch {
          // keep default message
        }
        syncSessionTokens({ accessToken: null, refreshToken: null, expiresAt: null });
        clearStoredTokens();
        emit({ type: "expired", reason });
        return null;
      }

      const data = (await res.json()) as RefreshedSessionPayload;
      syncSessionTokens({
        accessToken: data.accessToken,
        refreshToken: data.refreshToken,
        expiresAt: data.expiresAt,
      });
      persistRefreshedTokens(data);
      emit({ type: "refreshed", session: data });
      return data;
    } catch {
      return null;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

/**
 * Returns the freshest available access token before making an authenticated call,
 * silently refreshing early if the current JWT expires within 30 seconds.
 */
export async function getValidAccessToken(fallbackToken: string): Promise<string> {
  const token = currentAccessToken || fallbackToken;
  const expiresAt = currentExpiresAt ?? decodeJwtExpiryMs(token);

  if (isTokenExpiringSoon(token, expiresAt) && getStoredRefreshToken()) {
    const refreshed = await refreshIamSession();
    if (refreshed?.accessToken) {
      return refreshed.accessToken;
    }
  }
  return currentAccessToken || fallbackToken;
}

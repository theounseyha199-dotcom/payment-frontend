import { NextRequest, NextResponse } from "next/server";
import { ensureCustomerForIamUser, SERVICES } from "@/lib/server-services";

export async function POST(req: NextRequest) {
  try {
    const { code, codeVerifier, redirectUri } = (await req.json()) as {
      code?: string;
      codeVerifier?: string;
      redirectUri?: string;
    };

    if (!code || !codeVerifier) {
      return NextResponse.json(
        { detail: "We couldn't complete sign-in. Please try signing in again." },
        { status: 400 }
      );
    }

    const clientId = process.env.NEXT_PUBLIC_IAM_CLIENT_ID || "ecommerce-web";
    const clientSecret = process.env.IAM_WEB_CLIENT_SECRET;
    const resolvedRedirect =
      redirectUri ||
      process.env.NEXT_PUBLIC_IAM_REDIRECT_URI ||
      "http://localhost:3000/auth/callback";

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: resolvedRedirect,
      code_verifier: codeVerifier,
    });
    if (clientSecret) {
      form.set("client_secret", clientSecret);
    }

    const tokenRes = await fetch(`${SERVICES.IAM_URL}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      cache: "no-store",
    });

    const tokenBody = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenBody.access_token) {
      return NextResponse.json(
        { detail: "We couldn't complete sign-in. Please try signing in again." },
        { status: tokenRes.status || 401 }
      );
    }

    const accessToken = String(tokenBody.access_token);

    // Fetch authenticated user profile from IAM /api/me
    const meRes = await fetch(`${SERVICES.IAM_URL}/api/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });

    if (!meRes.ok) {
      return NextResponse.json(
        { detail: "We couldn't load your account details. Please try signing in again." },
        { status: meRes.status }
      );
    }

    const me = await meRes.json();
    const user = {
      uuid: String(me.uuid || ""),
      username: String(me.username || ""),
      email: String(me.email || ""),
      name: String(
        me.name ||
          [me.givenName, me.familyName].filter(Boolean).join(" ") ||
          me.username ||
          "Customer"
      ),
      givenName: me.givenName || undefined,
      familyName: me.familyName || undefined,
      roles: Array.isArray(me.roles) ? me.roles : [],
    };

    // Load or auto-provision matching Customer profile in Spring Boot Customer Service
    let customer = null;
    try {
      customer = await ensureCustomerForIamUser(accessToken, {
        username: user.username,
        email: user.email,
        givenName: user.givenName,
        familyName: user.familyName,
        name: user.name,
        phoneNumber: me.phoneNumber,
      });
    } catch {
      customer = null;
    }

    const expiresIn = Number(tokenBody.expires_in) || 900;
    const expiresAt = Date.now() + expiresIn * 1000;

    return NextResponse.json({
      accessToken,
      refreshToken: tokenBody.refresh_token ? String(tokenBody.refresh_token) : null,
      expiresIn,
      expiresAt,
      user,
      customer,
    });
  } catch {
    return NextResponse.json(
      { detail: "Sign-in is temporarily unavailable. Please try again in a moment." },
      { status: 503 }
    );
  }
}

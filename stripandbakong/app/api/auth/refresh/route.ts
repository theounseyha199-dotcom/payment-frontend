import { NextRequest, NextResponse } from "next/server";
import { ensureCustomerForIamUser, SERVICES } from "@/lib/server-services";

export async function POST(req: NextRequest) {
  try {
    const { refreshToken } = (await req.json().catch(() => ({}))) as {
      refreshToken?: string;
    };

    if (!refreshToken) {
      return NextResponse.json(
        { detail: "Your session has expired. Please sign in again." },
        { status: 401 }
      );
    }

    const clientId = process.env.NEXT_PUBLIC_IAM_CLIENT_ID || "ecommerce-web";
    const clientSecret = process.env.IAM_WEB_CLIENT_SECRET;

    const form = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: refreshToken,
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
        { detail: "Your session has expired. Please sign in again." },
        { status: tokenRes.status === 400 ? 401 : tokenRes.status || 401 }
      );
    }

    const accessToken = String(tokenBody.access_token);
    const nextRefreshToken = tokenBody.refresh_token
      ? String(tokenBody.refresh_token)
      : refreshToken;
    const expiresIn = Number(tokenBody.expires_in) || 900;
    const expiresAt = Date.now() + expiresIn * 1000;

    // Fetch latest IAM profile & customer profile (non-fatal if /api/me briefly fails)
    let user = null;
    let customer = null;
    try {
      const meRes = await fetch(`${SERVICES.IAM_URL}/api/me`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: "no-store",
      });
      if (meRes.ok) {
        const me = await meRes.json();
        user = {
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
      }
    } catch {
      // leave user/customer null so caller preserves existing profile
    }

    return NextResponse.json({
      accessToken,
      refreshToken: nextRefreshToken,
      expiresIn,
      expiresAt,
      user,
      customer,
    });
  } catch {
    return NextResponse.json(
      { detail: "We couldn't renew your session right now. Please sign in again." },
      { status: 503 }
    );
  }
}

import { NextRequest, NextResponse } from "next/server";
import { ensureCustomerForIamUser, SERVICES } from "@/lib/server-services";

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!authHeader?.toLowerCase().startsWith("bearer ")) {
    return NextResponse.json({ detail: "Please sign in to continue." }, { status: 401 });
  }
  const accessToken = authHeader.slice(7).trim();

  try {
    const meRes = await fetch(`${SERVICES.IAM_URL}/api/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    if (!meRes.ok) {
      return NextResponse.json(
        { detail: "Your session has expired. Please sign in again." },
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

    return NextResponse.json({ user, customer });
  } catch {
    return NextResponse.json(
      { detail: "Sign-in service is temporarily unavailable. Please try again in a moment." },
      { status: 503 }
    );
  }
}

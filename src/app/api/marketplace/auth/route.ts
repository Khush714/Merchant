import { NextRequest, NextResponse } from "next/server";
import { isInboxToken } from "@/lib/customer-notification-copy";
import { sendMarketplaceOtpEmail } from "@/lib/email";
import {
  createMarketplaceCustomerSession,
  createMarketplaceOtp,
  currentMarketplaceCustomer,
  deleteMarketplaceCustomerSession,
  isValidEmail,
  verifyMarketplaceOtp,
} from "@/lib/marketplace-customer-auth";
import { ApiError, BODY_LIMITS, fail, rateLimit, readJson, sameOrigin, sha256, textValue } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "marketplace-auth-read", 120);
    const customer = await currentMarketplaceCustomer();
    return NextResponse.json({ customer }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    const body = await readJson<{ action?: unknown; email?: unknown; code?: unknown; inboxToken?: unknown }>(request, BODY_LIMITS.auth);
    const action = textValue(body.action, 40);

    if (action === "request-otp") {
      await rateLimit(request, "marketplace-auth-request", 10, 60_000);
      const email = textValue(body.email, 254).toLowerCase();
      if (!isValidEmail(email)) throw new ApiError("Enter a valid email address.");
      const { code } = await createMarketplaceOtp(email);
      const delivery = await sendMarketplaceOtpEmail(email, code);
      if (!delivery.sent) throw new ApiError("We couldn't send the sign-in code. Please try again.", 503);
      return NextResponse.json({ ok: true });
    }

    if (action === "verify-otp") {
      await rateLimit(request, "marketplace-auth-verify", 20, 60_000);
      const email = textValue(body.email, 254).toLowerCase();
      const code = textValue(body.code, 12);
      const inboxToken = textValue(body.inboxToken, 128);
      const inboxHash = isInboxToken(inboxToken) ? sha256(inboxToken) : "";
      const customer = await verifyMarketplaceOtp(email, code);
      const response = NextResponse.json({ customer });
      await createMarketplaceCustomerSession(customer.id, inboxHash, response);
      return response;
    }

    if (action === "logout") {
      await rateLimit(request, "marketplace-auth-write", 30, 60_000);
      const response = NextResponse.json({ ok: true });
      await deleteMarketplaceCustomerSession(response);
      return response;
    }

    throw new ApiError("Unknown action.");
  } catch (error) { return fail(error, request); }
}

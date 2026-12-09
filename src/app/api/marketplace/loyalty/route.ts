import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { businesses, businessMarketplaceLinks } from "@/db/schema";
import { isInboxToken } from "@/lib/customer-notification-copy";
import { DEFAULT_PROGRAM, loyaltyProgramDto } from "@/lib/loyalty-core";
import { loyaltyCustomerView } from "@/lib/loyalty-service";
import { ApiError, fail, rateLimit, sha256, textValue } from "@/lib/server";
import type { LoyaltyCustomerView } from "@/lib/types";
import { isUuid } from "@/lib/validation/primitives";

export const dynamic = "force-dynamic";

const PAIRED_NOTICE = "Rewards aren’t available for kitchens connected to Savour Marketplace.";

function unavailable(): LoyaltyCustomerView {
  return {
    available: false,
    notice: PAIRED_NOTICE,
    program: loyaltyProgramDto(DEFAULT_PROGRAM),
    balance: 0,
    estimatedValuePaise: 0,
    lifetimeEarned: 0,
    lifetimeRedeemed: 0,
    ledger: [],
  };
}

/** Browser-token rewards view. The raw token is hashed before any database call. */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "marketplace-loyalty-read", 60);
    const p = request.nextUrl.searchParams;
    const businessId = textValue(p.get("businessId"), 50);
    const token = textValue(p.get("token"), 128);
    if (!isUuid(businessId)) throw new ApiError("Business not found.", 404);
    if (!isInboxToken(token)) throw new ApiError("Invalid notification token.", 400);
    const [business] = await db.select({ id: businesses.id, approvalStatus: businesses.approvalStatus })
      .from(businesses).where(eq(businesses.id, businessId)).limit(1);
    if (!business || business.approvalStatus !== "approved") throw new ApiError("Business not found.", 404);
    const [link] = await db.select({ id: businessMarketplaceLinks.id })
      .from(businessMarketplaceLinks).where(eq(businessMarketplaceLinks.businessId, businessId)).limit(1);
    if (link) return NextResponse.json(unavailable(), { headers: { "Cache-Control": "no-store" } });
    const view = await loyaltyCustomerView(businessId, sha256(token));
    return NextResponse.json(view, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

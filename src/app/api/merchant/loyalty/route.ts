import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { businessMarketplaceLinks } from "@/db/schema";
import { invalidateBusinessReadCachesBestEffort } from "@/lib/cache";
import { parseLoyaltyInput } from "@/lib/loyalty-core";
import { loyaltyMerchantView, readLoyaltyProgram, saveLoyaltyProgram } from "@/lib/loyalty-service";
import { ApiError, BODY_LIMITS, fail, rateLimit, readJson, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";

const PAIRED_MESSAGE = "Rewards are managed by Savour Marketplace for connected kitchens.";

async function assertUnpaired(businessId: string) {
  const [link] = await db.select({ id: businessMarketplaceLinks.id })
    .from(businessMarketplaceLinks).where(eq(businessMarketplaceLinks.businessId, businessId)).limit(1);
  if (link) throw new ApiError(PAIRED_MESSAGE, 409);
}

/** Merchant rewards settings and aggregate figures. Points carry no cash value. */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "loyalty-read", 120);
    const { business } = await requireBusiness("offers.read");
    await assertUnpaired(business.id);
    return NextResponse.json(await loyaltyMerchantView(business.id), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

export async function PATCH(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "loyalty-write", 30);
    const { user, business } = await requireBusiness("offers.write");
    const body = await readJson<Record<string, unknown>>(request, BODY_LIMITS.loyalty);
    await assertUnpaired(business.id);
    let program;
    try { program = parseLoyaltyInput(body, await readLoyaltyProgram(business.id)); }
    catch (error) { throw new ApiError(error instanceof Error ? error.message : "Please check the rewards settings."); }
    const saved = await saveLoyaltyProgram(business.id, program);
    await invalidateBusinessReadCachesBestEffort(business.id);
    await recordAudit({
      request, event: "loyalty.settings_updated", outcome: "success",
      userId: user.id, businessId: business.id, email: user.email,
      detail: { enabled: saved.enabled, earnPaisePerPoint: saved.earnPaisePerPoint, redeemPaisePerPoint: saved.redeemPaisePerPoint },
    });
    return NextResponse.json({ program: saved }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

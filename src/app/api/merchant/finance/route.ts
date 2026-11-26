import { NextRequest, NextResponse } from "next/server";
import { cachedMerchantReport, CACHED_REPORT_HEADERS } from "@/lib/cache";
import { financeSummary } from "@/lib/statements";
import { fail, rateLimit, requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Gross → net waterfall totals for the active outlet, derived from mirrored settlement lines. */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "finance-read", 120);
    const { business } = await requireBusiness("settlements.read");
    const summary = await cachedMerchantReport("finance", business.id, "default", 20, () => financeSummary(business.id));
    return NextResponse.json(summary, { headers: CACHED_REPORT_HEADERS });
  } catch (error) { return fail(error, request); }
}

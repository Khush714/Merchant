import { NextRequest, NextResponse } from "next/server";
import { loadAdvancedAnalytics } from "@/lib/analytics-data";
import { cachedMerchantReport, CACHED_REPORT_HEADERS } from "@/lib/cache";
import { normalizeRevenueRange, revenueRangeKey } from "@/lib/revenue";
import { ApiError, fail, rateLimit, requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/** KPI and table report for the Insights tab; paired outlets only expose authoritative totals. */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "analytics-read", 60);
    const { business } = await requireBusiness("settlements.read");
    const params = request.nextUrl.searchParams;
    const range = normalizeRevenueRange(params.get("from"), params.get("to"));
    if (!range) throw new ApiError("Choose a valid start and end date.");
    const payload = await cachedMerchantReport(
      "analytics", business.id, revenueRangeKey(range), 30,
      async () => ({ analytics: await loadAdvancedAnalytics(business.id, range) }),
    );
    return NextResponse.json(payload, { headers: CACHED_REPORT_HEADERS });
  } catch (error) { return fail(error, request); }
}

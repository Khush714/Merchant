import { NextRequest, NextResponse } from "next/server";
import { loadMerchantOverview } from "@/lib/merchant-overview";
import { fail, rateLimit, requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "overview-read", 120);
    const { business, role } = await requireBusiness("overview.read");
    const payload = await loadMerchantOverview(request, business, role);
    return NextResponse.json(payload, { headers: { "Cache-Control": "private, max-age=15, stale-while-revalidate=30" } });
  } catch (error) { return fail(error, request); }
}

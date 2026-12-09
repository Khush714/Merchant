import { NextRequest, NextResponse } from "next/server";
import { loadMerchantOverview } from "@/lib/merchant-overview";
import { loadMerchantOrders } from "@/lib/merchant-orders";
import { fail, rateLimit, requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/**
 * One request for the whole visible workspace. Auth and rate limiting run once
 * instead of once per resource; the two reads still run in parallel so a paired
 * outlet waits for one Marketplace round trip, not a chain.
 */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "workspace-read", 180);
    const { business, role } = await requireBusiness("overview.read");
    const [overview, orders] = await Promise.all([
      loadMerchantOverview(request, business, role, { fresh: true }),
      loadMerchantOrders(business, request.nextUrl.searchParams),
    ]);
    return NextResponse.json(
      { ...overview, ...orders },
      // Live reads must never be replayed from a browser cache: a pushed change
      // is expected to be visible on the very next load.
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) { return fail(error, request); }
}

import { NextRequest, NextResponse } from "next/server";
import { marketplaceFetch } from "@/lib/marketplace-bridge";
import { fail, requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Current settlement schedule for the paired outlet, sourced from Marketplace. */
export async function GET(request: NextRequest) {
  try {
    const { business } = await requireBusiness("settlements.read");
    const schedule = await marketplaceFetch(
      business.id,
      "/api/integration/merchant/settlement-schedule",
      { signal: AbortSignal.timeout(10_000) },
      "settlements.read",
    );
    return NextResponse.json(schedule, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

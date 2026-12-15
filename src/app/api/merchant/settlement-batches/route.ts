import { NextRequest, NextResponse } from "next/server";
import { marketplaceFetch } from "@/lib/marketplace-bridge";
import { fail, requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/** List payout batches for the paired outlet, sourced from Marketplace. */
export async function GET(request: NextRequest) {
  try {
    const { business } = await requireBusiness("settlements.read");
    const batches = await marketplaceFetch(
      business.id,
      "/api/integration/merchant/settlement-batches",
      { signal: AbortSignal.timeout(10_000) },
      "settlements.read",
    );
    return NextResponse.json(batches, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

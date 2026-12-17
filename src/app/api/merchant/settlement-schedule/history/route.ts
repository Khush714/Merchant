import { NextRequest, NextResponse } from "next/server";
import { marketplaceFetch } from "@/lib/marketplace-bridge";
import { fail, requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Schedule change request history for the paired outlet. */
export async function GET(request: NextRequest) {
  try {
    const { business } = await requireBusiness("settlements.read");
    const payload = await marketplaceFetch<Record<string, unknown>>(
      business.id,
      "/api/merchant/settlement-schedule/history",
      { signal: AbortSignal.timeout(10_000) },
      "settlements.read",
    );
    return NextResponse.json(
      { requests: Array.isArray(payload.requests) ? payload.requests : [] },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) { return fail(error, request); }
}

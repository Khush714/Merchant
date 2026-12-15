import { NextRequest, NextResponse } from "next/server";
import { marketplaceFetch } from "@/lib/marketplace-bridge";
import { fail, requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Four-balance view (pending / available / reserved / processing) for the paired outlet. */
export async function GET(request: NextRequest) {
  try {
    const { business } = await requireBusiness("settlements.read");
    const balance = await marketplaceFetch(
      business.id,
      "/api/integration/merchant/finance/balance",
      { signal: AbortSignal.timeout(10_000) },
      "settlements.read",
    );
    return NextResponse.json(balance, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

import { NextRequest, NextResponse } from "next/server";
import { fail, requireBusiness } from "@/lib/server";
import { marketplaceFetch } from "@/lib/marketplace-bridge";

export const dynamic = "force-dynamic";

/** Read-only active settlement schedule from the linked Marketplace restaurant. */
export async function GET(request: NextRequest) {
  try {
    const { business } = await requireBusiness("settlements.read");
    const result = await marketplaceFetch<{
      ok: boolean;
      schedule: {
        id: number;
        cycle: string;
        weeklyDay: string;
        status: string;
        version: number;
        effectiveFrom: string;
        effectiveTo: string | null;
        approvedBy: string | null;
        createdAt: string;
        updatedAt: string;
      } | null;
    }>(business.id, "/api/merchant/settlement-schedule");

    return NextResponse.json(
      { schedule: result.schedule },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return fail(error, request);
  }
}

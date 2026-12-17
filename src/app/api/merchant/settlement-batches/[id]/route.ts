import { NextRequest, NextResponse } from "next/server";
import { marketplaceFetch } from "@/lib/marketplace-bridge";
import { fail, requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Details of one settlement batch, including its line items. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { business } = await requireBusiness("settlements.read");
    const { id } = await params;
    const payload = await marketplaceFetch<Record<string, unknown>>(
      business.id,
      `/api/merchant/settlement-batches/${encodeURIComponent(id)}`,
      { signal: AbortSignal.timeout(10_000) },
      "settlements.read",
    );
    return NextResponse.json(
      { ...(payload.batch as Record<string, unknown>), lines: payload.lines },
      { headers: { "Cache-Control": "no-store" } },
    );  } catch (error) { return fail(error, request); }
}

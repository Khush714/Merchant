import { NextRequest, NextResponse } from "next/server";
import { ApiError, fail, rateLimit, requireBusiness } from "@/lib/server";
import { statementDetail } from "@/lib/statements";
import { isUuid } from "@/lib/validation/primitives";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await rateLimit(request, "statement-detail-read", 120);
    const { business } = await requireBusiness("settlements.read");
    const { id } = await params;
    if (!isUuid(id)) throw new ApiError("Invalid statement.", 400);
    return NextResponse.json({ statement: await statementDetail(business.id, id) }, { headers: { "Cache-Control": "private, max-age=300, stale-while-revalidate=3600" } });
  } catch (error) { return fail(error, request); }
}

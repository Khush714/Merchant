import { NextRequest, NextResponse } from "next/server";
import { cachedMerchantReport, CACHED_REPORT_HEADERS } from "@/lib/cache";
import { ApiError, fail, rateLimit, readJson, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";
import { generateStatement, listStatements } from "@/lib/statements";

export const dynamic = "force-dynamic";

/** Immutable merchant-generated statements for closed periods. */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "statement-read", 120);
    const { business } = await requireBusiness("settlements.read");
    const payload = await cachedMerchantReport(
      "statements", business.id, "default", 20,
      async () => ({ statements: await listStatements(business.id) }),
    );
    return NextResponse.json(payload, { headers: CACHED_REPORT_HEADERS });
  } catch (error) { return fail(error, request); }
}

/** Owner-only generation. Re-calling with the same period returns the existing immutable statement. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "statement-generate", 10);
    const { user, business } = await requireBusiness("finance.write");
    const body = await readJson<{ from?: unknown; to?: unknown }>(request, 4096);
    if (typeof body.from !== "string" || typeof body.to !== "string") throw new ApiError("Choose a from and to date.");
    const statement = await generateStatement(business.id, { from: body.from, to: body.to, actorId: user.id });
    await recordAudit({ request, event: "statement.generate", outcome: "success", businessId: business.id, detail: { statementId: statement.id, periodFrom: statement.periodFrom, periodTo: statement.periodTo } });
    return NextResponse.json({ statement }, { status: 201 });
  } catch (error) { return fail(error, request); }
}

import { NextRequest, NextResponse } from "next/server";
import { cachedMerchantReport, CACHED_REPORT_HEADERS } from "@/lib/cache";
import { getReconciliationReport, runReconciliation } from "@/lib/reconciliation-service";
import { fail, rateLimit, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Latest persisted order ↔ collection ↔ payout reconciliation report. */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "reconciliation-read", 120);
    const { business } = await requireBusiness("settlements.read");
    const report = await cachedMerchantReport(
      "reconciliation", business.id, "default", 20, () => getReconciliationReport(business.id),
    );
    return NextResponse.json(report, { headers: CACHED_REPORT_HEADERS });
  } catch (error) { return fail(error, request); }
}

/** Owner-only explicit run. Reports anomalies; never mutates source-of-truth money. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "reconciliation-run", 6);
    const { user, business } = await requireBusiness("finance.write");
    const report = await runReconciliation(business.id, user.id);
    await recordAudit({ request, event: "reconciliation.run", outcome: "success", businessId: business.id, detail: { exceptions: report.exceptions.length } });
    return NextResponse.json(report);
  } catch (error) { return fail(error, request); }
}

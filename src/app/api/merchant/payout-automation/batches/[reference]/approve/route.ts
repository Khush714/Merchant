import { NextRequest, NextResponse } from "next/server";

import { approvePayoutBatch, PAYOUT_AUTOMATION_NO_STORE } from "@/lib/payout-automation";
import { ApiError, fail, rateLimit, readJson, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Owner-only approval gate. The submitted checksum must match Marketplace's snapshot. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ reference: string }> }) {
  try {
    sameOrigin(request);
    await rateLimit(request, "payout-automation-approve", 10);
    const { user, business, role } = await requireBusiness("finance.write");
    if (role !== "owner") throw new ApiError("Only the business owner can approve payout batches.", 403);
    const { reference } = await params;
    const body = await readJson<{ checksum?: unknown }>(request, 4 * 1024);
    const batch = await approvePayoutBatch(business.id, reference, body.checksum);
    await recordAudit({
      request, event: "payout.automation.batch.approve", outcome: "success",
      userId: user.id, businessId: business.id,
      detail: { reference: batch.reference, amountPaise: batch.netPaise, checksum: batch.checksum },
    });
    return NextResponse.json({ batch }, PAYOUT_AUTOMATION_NO_STORE);
  } catch (error) { return fail(error, request); }
}

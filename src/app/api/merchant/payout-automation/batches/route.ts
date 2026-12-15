import { NextRequest, NextResponse } from "next/server";

import { createPayoutBatch, PAYOUT_AUTOMATION_NO_STORE } from "@/lib/payout-automation";
import { ApiError, fail, rateLimit, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Owner-only freeze of the last closed payout window. No bank transfer is created. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "payout-automation-batch", 10);
    const { user, business, role } = await requireBusiness("finance.write");
    if (role !== "owner") throw new ApiError("Only the business owner can create payout batches.", 403);
    const batch = await createPayoutBatch(business.id);
    await recordAudit({
      request, event: "payout.automation.batch.create", outcome: "success",
      userId: user.id, businessId: business.id,
      detail: { reference: batch.reference, amountPaise: batch.netPaise, lineCount: batch.lineCount },
    });
    return NextResponse.json({ batch }, { status: 201, ...PAYOUT_AUTOMATION_NO_STORE });
  } catch (error) { return fail(error, request); }
}

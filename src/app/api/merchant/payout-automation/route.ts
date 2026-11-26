import { NextRequest, NextResponse } from "next/server";

import { getPayoutAutomation, PAYOUT_AUTOMATION_NO_STORE } from "@/lib/payout-automation";
import { fail, rateLimit, requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Owner payout cadence plus the read-only, closed-window money preview. */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "payout-automation-read", 60);
    const { business } = await requireBusiness("settlements.read");
    return NextResponse.json(await getPayoutAutomation(business.id), PAYOUT_AUTOMATION_NO_STORE);
  } catch (error) { return fail(error, request); }
}

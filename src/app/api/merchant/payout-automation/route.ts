import { NextRequest, NextResponse } from "next/server";

import { getPayoutAutomation, PAYOUT_AUTOMATION_NO_STORE } from "@/lib/payout-automation";
import { fail, requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Owner payout cadence plus the read-only, closed-window money preview. */
export async function GET(request: NextRequest) {
  try {
    const { business } = await requireBusiness("settlements.read");
    return NextResponse.json(await getPayoutAutomation(business.id), PAYOUT_AUTOMATION_NO_STORE);
  } catch (error) { return fail(error, request); }
}

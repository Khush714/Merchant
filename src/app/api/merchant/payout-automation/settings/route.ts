import { NextRequest, NextResponse } from "next/server";

import { PAYOUT_AUTOMATION_NO_STORE, updatePayoutSettings } from "@/lib/payout-automation";
import { ApiError, fail, rateLimit, readJson, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Owner-only cadence change. It changes future previews, never a live payout. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "payout-automation-settings", 10);
    const { user, business, role } = await requireBusiness("finance.write");
    if (role !== "owner") throw new ApiError("Only the business owner can change payout settings.", 403);
    const body = await readJson<{ cycle?: unknown; enabled?: unknown }>(request, 4 * 1024);
    const settings = await updatePayoutSettings(business.id, { cycle: body.cycle, enabled: body.enabled });
    await recordAudit({
      request, event: "payout.automation.settings", outcome: "success",
      userId: user.id, businessId: business.id, detail: { cycle: settings.cycle, enabled: settings.enabled },
    });
    return NextResponse.json({ settings }, PAYOUT_AUTOMATION_NO_STORE);
  } catch (error) { return fail(error, request); }
}

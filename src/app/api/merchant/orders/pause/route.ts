import { NextRequest, NextResponse } from "next/server";
import { after } from "next/server";
import { ApiError, BODY_LIMITS, fail, rateLimit, readJson, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";
import { applyStorePause, parseStorePause } from "@/lib/store-pause";

export const dynamic = "force-dynamic";

/** Fast path for kitchen/server staff: pause new orders without touching hours or existing orders. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "orders-pause", 30);
    const { user, business } = await requireBusiness("orders.pause");
    const body = await readJson<Record<string, unknown>>(request, BODY_LIMITS.business);
    const action = body.action;
    if (action !== "pause" && action !== "resume") throw new ApiError("Invalid pause action.");
    const { reason, until } = parseStorePause({
      closed: action === "pause",
      reason: body.reason,
      minutes: body.minutes,
      until: body.until,
    });
    const updated = await applyStorePause(business, action === "pause", reason, until);
    after(async () => {
      await recordAudit({
        request,
        event: action === "pause" ? "store.pause" : "store.resume",
        outcome: "success",
        userId: user.id,
        businessId: business.id,
        detail: { reason, until, source: "quick-pause" },
      });
    });
    return NextResponse.json({ business: updated });
  } catch (error) { return fail(error, request); }
}

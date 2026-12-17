import { NextRequest, NextResponse } from "next/server";
import { marketplaceFetch } from "@/lib/marketplace-bridge";
import { fail, rateLimit, readJson, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Request a settlement cycle change. Marketplace auto-approves and applies from the next eligible boundary. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "schedule-change", 5);
    const { business } = await requireBusiness("settlements.read");
    const body = await readJson<{
      requestedCycle: unknown;
      requestedWeeklyDay?: unknown;
      reason?: unknown;
    }>(request, 16 * 1024);

    const requestedCycle = typeof body.requestedCycle === "string" ? body.requestedCycle.trim().toUpperCase() : "";
    if (!["DAILY", "T1", "T2", "WEEKLY"].includes(requestedCycle)) {
      return NextResponse.json({ ok: false, error: "Invalid settlement cycle." }, { status: 400 });
    }

    const requestedWeeklyDay = typeof body.requestedWeeklyDay === "string" ? body.requestedWeeklyDay.trim().toUpperCase() : undefined;
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : undefined;

    const result = await marketplaceFetch(
      business.id,
      "/api/merchant/settlement-schedule/request",
      {
        method: "POST",
        body: JSON.stringify({ requestedCycle, weeklyDay: requestedWeeklyDay, reason }),
        signal: AbortSignal.timeout(10_000),
      },
      "finance.write",
    );

    await recordAudit({
      request,
      event: "schedule.change_requested",
      outcome: "success",
      businessId: business.id,
      detail: { requestedCycle, requestedWeeklyDay, reason },
    });

    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

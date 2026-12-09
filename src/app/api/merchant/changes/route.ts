import { NextRequest, NextResponse } from "next/server";
import { fail, rateLimit, requireBusiness } from "@/lib/server";
import { readWorkspaceSignal } from "@/lib/workspace-signal";

export const dynamic = "force-dynamic";

/**
 * Cheap signal for the browser refresh loop. Backed by the shared change-signal
 * reader so this route, the workspace endpoint and the live stream all see the
 * same token and collapse into one upstream check per second.
 */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "changes-read", 180);
    const { business } = await requireBusiness("orders.read");
    const signal = await readWorkspaceSignal(business.id);
    return NextResponse.json({ ok: true, ...signal }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

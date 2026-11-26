import { NextRequest, NextResponse } from "next/server";
import { ApiError, fail, rateLimit, readJson, sameOrigin } from "@/lib/server";
import { logError, sanitizeMessage } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

function clean(value: unknown, max: number) {
  return typeof value === "string" ? sanitizeMessage(value).slice(0, max) : "";
}

/** Browser error boundaries report here so failures reach the server log drain, not just devtools. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "client-errors", 30);

    const body = await readJson<{
      source?: unknown;
      name?: unknown;
      message?: unknown;
      path?: unknown;
      digest?: unknown;
      requestId?: unknown;
    }>(request, 4096);

    const message = clean(body.message, 300);
    if (!message) throw new ApiError("Client error message is required.", 400);

    const error = new Error(message);
    const name = clean(body.name, 64);
    if (name) error.name = name;
    const digest = clean(body.digest, 64);
    if (digest) (error as Error & { digest?: string }).digest = digest;

    const path = clean(body.path, 200);
    const requestId = clean(body.requestId, 64);
    const event = body.source === "global" ? "client.global_error" : "client.route_error";
    logError(event, error, {
      ...(path ? { path } : {}),
      ...(requestId ? { clientRequestId: requestId } : {}),
    });

    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return fail(error, request);
  }
}

import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { runDueAutoResolutions } from "@/lib/auto-resolve";
import { runSavourRiderQueue } from "@/lib/savour-rider-queue";
import { ApiError, fail, rateLimit } from "@/lib/server";
import { log } from "@/lib/telemetry";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: NextRequest) {
  const header = request.headers.get("authorization") ?? "";
  const token = /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, "").trim() : "";
  const expected = (process.env.CRON_SECRET ?? process.env.AUTO_RESOLVE_WEBHOOK_SECRET ?? "").trim();
  if (!token || !expected) return false;

  const supplied = Buffer.from(token);
  const secret = Buffer.from(expected);
  return supplied.length === secret.length && timingSafeEqual(supplied, secret);
}

/** Minute tick for durable Rider jobs and scheduled auto-resolution retries. */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "auto-resolve-cron", 30);
    if (!authorized(request)) throw new ApiError("Unauthorized.", 401);

    let riderQueue: { processed: number; completed: number; retried: number; failed: number } | null = null;
    let riderQueueError: string | undefined;

    try {
      riderQueue = await runSavourRiderQueue(3);
      log("savour_rider.queue_sweep", riderQueue);
    } catch (error) {
      riderQueueError = error instanceof Error ? error.message.slice(0, 300) : "Unknown queue error";
      console.error("[savour-rider-queue] cron sweep failed", error);
    }

    let autoResolve: Awaited<ReturnType<typeof runDueAutoResolutions>> | null = null;
    const autoResolveEnabled = (process.env.AUTO_RESOLVE_ENABLED ?? "").trim().toLowerCase() === "true";

    if (autoResolveEnabled) {
      autoResolve = await runDueAutoResolutions();
      log("auto_resolve.sweep", autoResolve);
    }

    return Response.json({
      ok: !riderQueueError,
      riderQueue,
      ...(riderQueueError ? { riderQueueError } : {}),
      autoResolve,
      autoResolveEnabled,
    }, {
      status: riderQueueError ? 500 : 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return fail(error, request);
  }
}
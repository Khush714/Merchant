import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { IncidentError, parseIncident } from "@/lib/auto-resolve-core";
import { handleIncident } from "@/lib/auto-resolve";
import { ProviderEventError, verifyProviderSignature } from "@/lib/provider-events";
import { ApiError, BODY_LIMITS, fail, rateLimit, readBodyBytes, recordAudit } from "@/lib/server";

function enabled() {
  return (process.env.AUTO_RESOLVE_ENABLED ?? "").trim().toLowerCase() === "true";
}

/**
 * Signed intake for normalised log-drain alerts. The secret is separate from
 * provider and integration secrets so a provider compromise cannot trigger
 * remediation playbooks. `AUTO_RESOLVE_ENABLED` is the kill switch.
 */
export async function handleAutoResolveWebhook(request: NextRequest) {
  try {
    await rateLimit(request, "auto-resolve", 60);
    if (!enabled()) throw new ApiError("Event-driven auto-resolution is disabled.", 503);
    const secret = (process.env.AUTO_RESOLVE_WEBHOOK_SECRET ?? "").trim();
    if (secret.length < 32) throw new ApiError("Auto-resolution webhook secret is not configured.", 503);
    if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
      throw new ApiError("Send a JSON body.", 415);
    }

    // Verify the exact bytes: re-serializing the parsed body would break HMAC and
    // let differing whitespace change what was signed.
    const rawBody = (await readBodyBytes(request, BODY_LIMITS.autoResolve)).toString("utf8");
    try {
      verifyProviderSignature(secret, rawBody, request.headers.get("x-savour-signature"));
    } catch (error) {
      if (error instanceof ProviderEventError) {
        await recordAudit({
          request,
          event: "auto_resolve.rejected",
          outcome: "denied",
          detail: { reason: error.message },
        });
        throw new ApiError(error.message, 401);
      }
      throw error;
    }

    let payload: unknown;
    try { payload = JSON.parse(rawBody); } catch { throw new ApiError("Incident payload is not valid JSON.", 400); }
    let incident;
    try { incident = parseIncident(payload); }
    catch (error) {
      if (error instanceof IncidentError) throw new ApiError(error.message, 400);
      throw error;
    }

    const result = await handleIncident(incident);
    return NextResponse.json({ received: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return fail(error, request);
  }
}

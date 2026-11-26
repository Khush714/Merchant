import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db } from "@/db";
import { validateProductionConfig } from "@/lib/config";
import { gatewayMode } from "@/lib/payment-provider-core";
import { ApiError, fail, rateLimit } from "@/lib/server";
import { logError } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

const has = (key: string) => Boolean((process.env[key] ?? "").trim());
const all = (...keys: string[]) => keys.every(has);

/** Readiness stays deliberately shallow: booleans only, never connection strings or tokens. */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "health-ready", 120);

    const report = validateProductionConfig();
    let database = false;
    try {
      await db.execute(sql`select 1`);
      database = true;
    } catch (error) {
      logError("health.ready_database_failed", error);
    }

    const ok = report.ok && database;
    return Response.json({
      ok,
      database,
      config: report.ok,
      configWarnings: report.warnings.length,
      dependencies: {
        marketplace: has("MARKETPLACE_API_URL"),
        storage: all("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"),
        sharedRateLimit: (has("UPSTASH_REDIS_REST_URL") || has("KV_REST_API_URL"))
          && (has("UPSTASH_REDIS_REST_TOKEN") || has("KV_REST_API_TOKEN")),
        paymentProvider: gatewayMode(),
        paymentWebhook: has("PAYMENT_WEBHOOK_SECRET"),
        courierWebhook: has("COURIER_WEBHOOK_SECRET"),
        courierDispatch: all("COURIER_DISPATCH_URL", "COURIER_DISPATCH_SECRET"),
        email: all("RESEND_API_KEY", "EMAIL_FROM"),
      },
    }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ApiError) return fail(error, request);
    logError("health.ready_failed", error);
    return fail(new ApiError("Readiness check failed.", 503), request);
  }
}

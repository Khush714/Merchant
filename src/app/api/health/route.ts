import { NextRequest } from "next/server";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { ApiError, rateLimit } from "@/lib/server";
import { logError } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "health", 300);
    await db.execute(sql`select 1`);
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof ApiError) return Response.json({ ok: false }, { status: error.status });
    logError("Database health check failed", error);
    return Response.json({ ok: false }, { status: 500 });
  }
}
import type { NextRequest } from "next/server";
import { handleAutoResolveWebhook } from "@/lib/auto-resolve-webhook";

export const dynamic = "force-dynamic";

/** Signed log-drain incidents for safe, allowlisted remediation playbooks. */
export async function POST(request: NextRequest) {
  return handleAutoResolveWebhook(request);
}

import { NextRequest, NextResponse } from "next/server";
import { isInboxToken } from "@/lib/customer-notification-copy";
import { listCustomerNotifications, markCustomerNotificationsRead } from "@/lib/customer-notifications";
import { ApiError, BODY_LIMITS, fail, rateLimit, readJson, sameOrigin, sha256, textValue } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Token-scoped inbox. The browser token is hashed before it reaches the database. */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "marketplace-notifications-read", 120);
    const token = textValue(request.nextUrl.searchParams.get("token"), 128);
    if (!isInboxToken(token)) throw new ApiError("Invalid notification token.", 400);
    const inbox = await listCustomerNotifications(sha256(token));
    return NextResponse.json(inbox, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

/** Mark one, several, or all notifications read — only inside this token's inbox. */
export async function PATCH(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "marketplace-notifications-write", 60);
    const body = await readJson<{ token?: unknown; ids?: unknown; all?: unknown }>(request, BODY_LIMITS.feedback);
    const token = textValue(body.token, 128);
    if (!isInboxToken(token)) throw new ApiError("Invalid notification token.", 400);
    const ids = body.all === true
      ? "all" as const
      : Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
    if (ids !== "all" && !ids.length) throw new ApiError("Choose a notification to mark as read.", 400);
    const inboxHash = sha256(token);
    const updated = await markCustomerNotificationsRead(inboxHash, ids);
    return NextResponse.json({ ok: true, updated, ...await listCustomerNotifications(inboxHash) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

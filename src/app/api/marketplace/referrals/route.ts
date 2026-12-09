import { NextRequest, NextResponse } from "next/server";
import { isInboxToken } from "@/lib/customer-notification-copy";
import { isReferralCode } from "@/lib/referral";
import { assertReferralBusiness, createOrGetInvite, referralSummary } from "@/lib/referral-service";
import { ApiError, BODY_LIMITS, fail, rateLimit, readJson, recordAudit, sameOrigin, sha256, textValue } from "@/lib/server";
import { isUuid } from "@/lib/validation/primitives.ts";

export const dynamic = "force-dynamic";

/**
 * Token-scoped referral panel. The browser token and the invite code are
 * high-entropy secrets; only their hashes reach the database, and no raw value
 * is written to audit logs.
 */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "marketplace-referral-read", 120);
    const p = request.nextUrl.searchParams;
    const token = textValue(p.get("token"), 128);
    const businessId = textValue(p.get("businessId"), 50);
    const code = textValue(p.get("code"), 64);
    if (!isInboxToken(token)) throw new ApiError("Invalid notification token.", 400);
    if (!isUuid(businessId)) throw new ApiError("Business not found.", 404);
    if (code && !isReferralCode(code)) throw new ApiError("That invite link isn’t valid.", 400);
    const summary = await referralSummary(sha256(token), businessId, code);
    return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "marketplace-referral-write", 30);
    const body = await readJson<{ token?: unknown; businessId?: unknown; code?: unknown; rotate?: unknown }>(request, BODY_LIMITS.referral);
    const token = textValue(body.token, 128);
    const businessId = textValue(body.businessId, 50);
    const code = textValue(body.code, 64);
    const rotate = body.rotate === true;
    if (!isInboxToken(token)) throw new ApiError("Invalid notification token.", 400);
    if (!isUuid(businessId)) throw new ApiError("Business not found.", 404);
    if (code && !isReferralCode(code)) throw new ApiError("That invite link isn’t valid.", 400);
    await assertReferralBusiness(businessId);

    const result = await createOrGetInvite({ businessId, inboxHash: sha256(token), code, rotate });
    await recordAudit({
      request,
      event: result.created ? "referral.invite_created" : "referral.invite_reused",
      outcome: "success",
      businessId,
      detail: { inviteId: result.inviteId, rotated: result.rotated },
    });
    const summary = await referralSummary(sha256(token), businessId, result.invite.code);
    return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

import { NextRequest, NextResponse } from "next/server";
import { listingFor } from "@/app/api/auth/route";
import { ApiError, BODY_LIMITS, businessesForUser, fail, rateLimit, readJson, requireUser, sameOrigin, sessionContext, setActiveBusinessForSession, textValue, verificationRequired } from "@/lib/server";
import { isUuid } from "@/lib/validation/primitives";

export const dynamic = "force-dynamic";


/** Outlets available to this account plus the one selected for this browser session. */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "active-business-read", 120);
    const user = await requireUser();
    const context = await sessionContext();
    const payload = await listingFor(user.id, context?.activeBusinessId);
    return NextResponse.json({ activeBusinessId: payload.business?.id ?? null, user, ...payload, verificationRequired: verificationRequired() });
  } catch (error) { return fail(error, request); }
}

/** Switch the active outlet for this browser only. Membership is rechecked server-side. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "active-business-write", 30);
    const user = await requireUser();
    const body = await readJson(request, BODY_LIMITS.admin);
    const businessId = textValue(body.businessId, 36);
    if (!isUuid(businessId)) throw new ApiError("Choose a valid outlet.");
    const allowed = await businessesForUser(user.id);
    if (!allowed.some((entry) => entry.business.id === businessId)) {
      throw new ApiError("You don't have access to that outlet.", 403);
    }
    await setActiveBusinessForSession(businessId);
    return NextResponse.json({ activeBusinessId: businessId, user, ...(await listingFor(user.id, businessId)), verificationRequired: verificationRequired() });
  } catch (error) { return fail(error, request); }
}

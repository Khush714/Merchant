import { NextRequest, NextResponse } from "next/server";
import { complianceFail, requestHashes } from "@/lib/compliance-api";
import { getRestaurantAgreement, markReviewed } from "@/lib/agreements-data";
import { BODY_LIMITS, rateLimit, readJson, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Partner has read the agreement: unsigned -> reviewed. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "agreement-review", 12);
    const { business, user } = await requireBusiness("compliance.write");
    const agreement = await getRestaurantAgreement(business.id);
    if (!agreement) throw new Error("No agreement record found. Generate the agreement first.");
    if (agreement.status !== "unsigned") throw new Error(`Agreement is already ${agreement.status}.`);

    const input = await readJson(request, BODY_LIMITS.compliance);
    const hashes = requestHashes(request);
    const updated = await markReviewed({
      businessId: business.id,
      userId: user.id,
      userEmail: user.email,
      ipHash: hashes.ipHash,
      userAgentHash: hashes.userAgentHash,
      reason: input.reason ?? "Partner reviewed the agreement before signing.",
      metadata: input.metadata,
    });

    await recordAudit({ request, event: "agreement.review", outcome: "success", userId: user.id, businessId: business.id, detail: { status: updated.status } });
    return NextResponse.json({ agreement: updated }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return complianceFail(error, request);
  }
}

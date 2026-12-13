import { NextRequest, NextResponse } from "next/server";
import { complianceFail, requestHashes } from "@/lib/compliance-api";
import { getRestaurantAgreement, activateAgreement } from "@/lib/agreements-data";
import { BODY_LIMITS, rateLimit, readJson, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Marketplace activation: signed -> activated. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "agreement-activate", 8);
    const { business, user } = await requireBusiness("compliance.write");
    const agreement = await getRestaurantAgreement(business.id);
    if (!agreement) throw new Error("No agreement record found.");
    if (agreement.status !== "signed") throw new Error(`Agreement must be signed before activation (current: ${agreement.status}).`);

    const input = await readJson(request, BODY_LIMITS.compliance);
    const hashes = requestHashes(request);
    const updated = await activateAgreement({
      businessId: business.id,
      userId: user.id,
      userEmail: user.email,
      ipHash: hashes.ipHash,
      userAgentHash: hashes.userAgentHash,
      reason: input.reason ?? "Marketplace activated the merchant account.",
      metadata: input.metadata,
    });

    await recordAudit({
      request,
      event: "agreement.activate",
      outcome: "success",
      userId: user.id,
      businessId: business.id,
      detail: { activatedAt: updated.activatedAt },
    });

    return NextResponse.json({ agreement: updated }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return complianceFail(error, request);
  }
}

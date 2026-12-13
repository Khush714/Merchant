import { NextRequest, NextResponse } from "next/server";
import { complianceFail, requestHashes } from "@/lib/compliance-api";
import { getRestaurantAgreement, signAgreement } from "@/lib/agreements-data";
import { BODY_LIMITS, rateLimit, readJson, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";

/** E-sign: reviewed -> signed. Records owner consent with timestamp, IP and user agent. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "agreement-sign", 12);
    const { business, user } = await requireBusiness("compliance.write");
    const agreement = await getRestaurantAgreement(business.id);
    if (!agreement) throw new Error("No agreement record found. Generate the agreement first.");
    if (agreement.status !== "reviewed") throw new Error(`Agreement must be reviewed before signing (current: ${agreement.status}).`);

    const input = await readJson(request, BODY_LIMITS.compliance);
    const hashes = requestHashes(request);
    const esignReference = `savour-esign-${business.id}-${Date.now()}`;
    const updated = await signAgreement({
      businessId: business.id,
      userId: user.id,
      userEmail: user.email,
      ipHash: hashes.ipHash,
      userAgentHash: hashes.userAgentHash,
      esignReference,
      reason: input.reason ?? "Owner executed the agreement electronically (authenticated consent).",
      metadata: { consentMethod: "owner_session", ...input.metadata },
    });

    await recordAudit({
      request,
      event: "agreement.sign",
      outcome: "success",
      userId: user.id,
      businessId: business.id,
      detail: { esignReference: updated.esignReference, signedAt: updated.signedAt, signedPdfHash: updated.signedPdfHash },
    });

    return NextResponse.json({ agreement: updated }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return complianceFail(error, request);
  }
}

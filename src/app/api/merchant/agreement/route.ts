import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { complianceFail, requestHashes } from "@/lib/compliance-api";
import { buildAgreementPdf, agreementFileName, agreementHash } from "@/lib/agreement-pdf";
import { agreementTextPlain } from "@/lib/agreement-content";
import { db } from "@/db";
import {
  activateAgreement,
  createRestaurantAgreement,
  getRestaurantAgreement,
  getSignedPdf,
  listAgreementEvents,
  markReviewed,
  requireBusinessOwner,
  signAgreement,
} from "@/lib/agreements-data";
import { BODY_LIMITS, rateLimit, readJson, recordAudit, requireBusiness, sameOrigin, sha256 } from "@/lib/server";
import { businessCompliance } from "@/db/schema";

export const dynamic = "force-dynamic";

type AgreementDetailsInput = {
  ownerName: string;
  restaurantName: string;
  tradingName: string;
  businessAddress: string;
  pan: string;
  gstin: string;
  fssaiNumber: string;
  email: string;
  mobile: string;
  bankAccountHolder: string;
  bankAccountNumber: string;
  ifsc: string;
  commissionRatePercent: number;
  subscriptionFeePaise: number;
  settlementCycle: string;
  settlementMethod: string;
  deliveryModel: string;
  effectiveDate: string;
};

function requireNonEmpty(value: string, label: string): string {
  const text = value.trim();
  if (!text) throw new Error(`${label} is required.`);
  return text;
}

/** Fields prefilled from the restaurant's existing business / compliance / user records. */
type AgreementPrefill = {
  ownerName: string;
  restaurantName: string;
  tradingName: string;
  businessAddress: string;
  pan: string;
  gstin: string;
  fssaiNumber: string;
  email: string;
  mobile: string;
  bankAccountHolder: string;
  bankAccountNumber: string;
  ifsc: string;
  commissionRatePercent: string;
  subscriptionFeePaise: string;
  settlementCycle: string;
  settlementMethod: string;
  deliveryModel: string;
  effectiveDate: string;
};

/** Fetch the current agreement execution record for the active outlet. */
export async function GET(request: NextRequest) {
  try {
    const { business, user } = await requireBusiness("compliance.read");
    const agreement = await getRestaurantAgreement(business.id);
    const events = await listAgreementEvents(business.id);

    // Prefill the agreement form from the restaurant's existing records so the
    // owner does not have to re-enter details already on file.
    const [compliance] = await db
      .select({
        pan: businessCompliance.pan,
        gstin: businessCompliance.gstin,
        fssaiNumber: businessCompliance.fssaiNumber,
      })
      .from(businessCompliance)
      .where(eq(businessCompliance.businessId, business.id))
      .limit(1);

    const prefill: AgreementPrefill = {
      ownerName: business.ownerName,
      restaurantName: business.name,
      tradingName: "",
      businessAddress: business.address,
      pan: compliance?.pan ?? "",
      gstin: compliance?.gstin ?? "",
      fssaiNumber: compliance?.fssaiNumber ?? "",
      email: user.email,
      mobile: business.phone,
      bankAccountHolder: "",
      bankAccountNumber: "",
      ifsc: "",
      commissionRatePercent: "0",
      subscriptionFeePaise: "0",
      settlementCycle: "",
      settlementMethod: "",
      deliveryModel: "",
      effectiveDate: "",
    };

    if (!agreement) {
      return NextResponse.json({ agreement: null, events, prefill }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ agreement, events, prefill }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return complianceFail(error, request);
  }
}

/** Generate the agreement PDF from partner details, store it as bytea, and create an unsigned record. */
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "agreement-generate", 8);
    const { business, user } = await requireBusiness("compliance.write");
    await requireBusinessOwner(business.id, user.id);

    const input = await readJson<AgreementDetailsInput>(request, BODY_LIMITS.compliance);
    const ownerName = requireNonEmpty(input.ownerName, "Owner name");
    const restaurantName = requireNonEmpty(input.restaurantName, "Restaurant name");
    const businessAddress = requireNonEmpty(input.businessAddress, "Business address");
    if (!/^\d{10}$/.test(input.mobile.replace(/\s/g, ""))) throw new Error("Enter a valid 10-digit mobile number.");
    if (input.pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(input.pan.toUpperCase())) throw new Error("Enter a valid PAN.");
    if (input.gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(input.gstin.toUpperCase())) {
      throw new Error("Enter a valid GSTIN.");
    }
    if (input.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(input.ifsc.toUpperCase())) throw new Error("Enter a valid IFSC.");
    const commissionRatePercent = Number(input.commissionRatePercent || 0);
    if (!Number.isFinite(commissionRatePercent) || commissionRatePercent < 0 || commissionRatePercent > 100) {
      throw new Error("Commission rate must be between 0 and 100 percent.");
    }

    const details = {
      agreementId: crypto.randomUUID(),
      ownerName,
      restaurantName,
      tradingName: input.tradingName.trim(),
      businessAddress,
      pan: input.pan.toUpperCase(),
      gstin: input.gstin.toUpperCase(),
      fssaiNumber: input.fssaiNumber.trim(),
      email: input.email.trim(),
      mobile: input.mobile.replace(/\s/g, ""),
      bankAccountHolder: input.bankAccountHolder.trim(),
      bankAccountNumber: input.bankAccountNumber.trim(),
      ifsc: input.ifsc.toUpperCase(),
      commissionRatePercent,
      subscriptionFeePaise: Number(input.subscriptionFeePaise || 0),
      settlementCycle: input.settlementCycle.trim(),
      settlementMethod: input.settlementMethod.trim(),
      deliveryModel: input.deliveryModel.trim(),
      effectiveDate: input.effectiveDate.trim() || new Date().toISOString().slice(0, 10),
    };

    const contentHash = sha256(agreementTextPlain());
    const pdfBytes = await buildAgreementPdf(details, contentHash);
    const finalHash = await agreementHash(pdfBytes);

    const hashes = requestHashes(request);
    const agreement = await createRestaurantAgreement(
      {
        businessId: business.id,
        userId: user.id,
        userEmail: user.email,
        ...details,
        ipHash: hashes.ipHash,
        userAgentHash: hashes.userAgentHash,
      },
      pdfBytes,
      finalHash,
    );

    await recordAudit({
      request,
      event: "agreement.generate",
      outcome: "success",
      userId: user.id,
      businessId: business.id,
      detail: { agreementId: agreement.id, contentHash: finalHash, commissionRateBps: agreement.commissionRateBps },
    });

    return NextResponse.json(
      { agreement, pdf: { fileName: agreementFileName(details), hash: finalHash, sizeBytes: finalPdf.length } },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return complianceFail(error, request);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { complianceFail } from "@/lib/compliance-api";
import { listAgreementEvents, getRestaurantAgreement } from "@/lib/agreements-data";
import { requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Append-only e-sign audit trail for the active outlet's agreement. */
export async function GET(request: NextRequest) {
  try {
    const { business } = await requireBusiness("compliance.read");
    const agreement = await getRestaurantAgreement(business.id);
    if (!agreement) return NextResponse.json({ events: [] }, { headers: { "Cache-Control": "no-store" } });
    const events = await listAgreementEvents(business.id);
    return NextResponse.json({ events }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return complianceFail(error, request);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { complianceFail } from "@/lib/compliance-api";
import { getSignedPdf } from "@/lib/agreements-data";
import { requireBusiness } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Fetch the stored agreement PDF (bytea). Available to both parties once generated. */
export async function GET(request: NextRequest) {
  try {
    const { business } = await requireBusiness("compliance.read");
    const pdf = await getSignedPdf(business.id);
    if (!pdf) {
      return new NextResponse("No agreement PDF found for this outlet.", { status: 404 });
    }
    return new NextResponse(Buffer.from(pdf.bytes), {
      status: 200,
      headers: {
        "Content-Type": pdf.contentType,
        "Content-Length": String(pdf.bytes.length),
        "Content-Disposition": `attachment; filename="${pdf.fileName}"`,
        "X-Agreement-Hash": pdf.hash,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return complianceFail(error, request);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { applyMenuImport } from "@/lib/menu-import";
import { ApiError, BODY_LIMITS, fail, rateLimit, readJson, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "menu-import-apply", 5, 60_000);
    const { user, business, role } = await requireBusiness("menu.write");
    const body = await readJson<Record<string, unknown>>(request, BODY_LIMITS.menu);
    if (typeof body.importId !== "string" || typeof body.confirmPhrase !== "string") {
      throw new ApiError("Confirm the preview with an import id and the word REPLACE.", 400);
    }
    const result = await applyMenuImport({
      businessId: business.id,
      role,
      userId: user.id,
      importId: body.importId,
      confirmPhrase: body.confirmPhrase,
      request,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error, request); }
}

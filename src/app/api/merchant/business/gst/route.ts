import { NextRequest, NextResponse } from "next/server";
import { gstSettingsPayload, normalizeGstSettings } from "@/lib/gst-settings";
import { getMarketplaceLink, marketplaceFetch, parseMarketplaceResponse } from "@/lib/marketplace-bridge";
import { parseRemoteGstSettingsResponse } from "@/lib/marketplace-payload";
import { ApiError, BODY_LIMITS, fail, readJson, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: NextRequest) {
  try {
    const { business } = await requireBusiness("settings.write");
    if (!await getMarketplaceLink(business.id)) {
      return NextResponse.json({ linked: false, settings: null }, { headers: NO_STORE });
    }
    const remote = await marketplaceFetch(business.id, "/api/integration/merchant/business");
    const settings = parseMarketplaceResponse(remote, parseRemoteGstSettingsResponse);
    return NextResponse.json({ linked: true, settings }, { headers: NO_STORE });
  } catch (error) { return fail(error, request); }
}

export async function PATCH(request: NextRequest) {
  try {
    sameOrigin(request);
    const { business } = await requireBusiness("settings.write");
    const body = await readJson(request, BODY_LIMITS.business);
    let settings;
    try { settings = normalizeGstSettings(body); }
    catch (error) { throw new ApiError(error instanceof Error ? error.message : "Invalid GST settings."); }
    const link = await getMarketplaceLink(business.id);
    const remote = await marketplaceFetch(business.id, "/api/integration/merchant/business", {
      method: "PATCH",
      body: JSON.stringify({ ...gstSettingsPayload(settings), name: link?.marketplaceRestaurantName ?? business.name }),
    });
    const saved = parseMarketplaceResponse(remote, parseRemoteGstSettingsResponse);
    return NextResponse.json({ linked: true, settings: saved }, { headers: NO_STORE });
  } catch (error) { return fail(error, request); }
}

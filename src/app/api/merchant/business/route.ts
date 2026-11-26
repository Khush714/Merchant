import { asc, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { businesses } from "@/db/schema";
import { activePauseUntil, parseScheduledLeaves } from "@/lib/closure";
import { applyRemoteRestaurant, parseRemoteRestaurantResponse, type RemoteRestaurant } from "@/lib/marketplace-payload";
import { parseDayParts, parseDeliveryZones, parseServiceLocation, parseWeeklyHours } from "@/lib/service-config";
import { getMarketplaceLink, marketplaceFetch, parseMarketplaceResponse } from "@/lib/marketplace-bridge";
import { applyStorePause, parseStorePause, reconcileExpiredPause } from "@/lib/store-pause";
import { ApiError, BODY_LIMITS, fail, rateLimit, readJson, recordAudit, requireBusiness, requireUser, sameOrigin, setActiveBusinessForSession, textValue } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Pure validation helpers throw plain Errors; surface them as client errors. */
function invalidDetails(fallback: string, error: unknown): ApiError {
  return new ApiError(error instanceof Error ? error.message : fallback);
}
function invalidClosure(error: unknown): ApiError { return invalidDetails("Invalid closure details.", error); }

/** Paired settings are written upstream first so a failed proxy leaves the local copy untouched. */
async function syncListing(businessId: string, payload: Record<string, unknown>): Promise<RemoteRestaurant | null> {
  return parseMarketplaceResponse(
    await marketplaceFetch(businessId, "/api/integration/merchant/business", { method: "PATCH", body: JSON.stringify(payload) }),
    parseRemoteRestaurantResponse,
  );
}
function withRemote<T extends object>(business: T, remote: RemoteRestaurant | null) {
  return remote ? applyRemoteRestaurant(business, remote) : business;
}
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "business-read", 120);
    const { business } = await requireBusiness("overview.read");
    return NextResponse.json({ business: await reconcileExpiredPause(business) });
  }
  catch (error) { return fail(error, request); }
}
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "business-create", 20);
    const user = await requireUser();
    const body = await readJson(request, BODY_LIMITS.business);
    if (body.type !== "restaurant" && body.type !== "vendor") throw new ApiError("Choose a business type.");
    const createNew = body.createNew === true;
    const [existing] = await db.select().from(businesses)
      .where(eq(businesses.ownerId, user.id)).orderBy(asc(businesses.createdAt)).limit(1);
    if (existing && !createNew) {
      // First-time setup resumes the existing draft so a refresh cannot create duplicate outlets.
      if (existing.approvalStatus !== "draft") return NextResponse.json({ business: existing });
      const [business] = await db.update(businesses).set({ type: body.type, updatedAt: new Date() }).where(eq(businesses.id, existing.id)).returning();
      return NextResponse.json({ business });
    }
    const [business] = await db.insert(businesses).values({ ownerId: user.id, type: body.type }).returning();
    if (createNew) await setActiveBusinessForSession(business.id);
    return NextResponse.json({ business }, { status: 201 });
  } catch (error) { return fail(error, request); }
}
export async function PATCH(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "business-settings", 20);
    const { user, business } = await requireBusiness("settings.write");
    const body = await readJson(request, BODY_LIMITS.business);
    const linked = Boolean(await getMarketplaceLink(business.id));
    if (body.action === "availability") {
      if (typeof body.isOpen !== "boolean") throw new ApiError("Invalid availability.");
      // A timed pause is an upstream hard stop. Letting the base switch reopen
      // during it would publish isActive:true to canonical Marketplace while
      // Merchant still shows the outlet paused.
      if (body.isOpen && activePauseUntil(business)) throw new ApiError("New orders are paused. Resume the pause before reopening the store.", 409);
      if (body.isOpen && business.approvalStatus !== "approved" && !linked) throw new ApiError("Your listing must be approved before it can accept orders.", 403);
      const remoteRestaurant = linked
        ? parseMarketplaceResponse(
            await marketplaceFetch(business.id, "/api/integration/merchant/business", { method: "PATCH", body: JSON.stringify({ isActive: body.isOpen }) }),
            parseRemoteRestaurantResponse,
          )
        : null;
      const [updated] = await db.update(businesses).set({ isOpen: body.isOpen, updatedAt: new Date() }).where(eq(businesses.id, business.id)).returning();
      return NextResponse.json({ business: remoteRestaurant ? applyRemoteRestaurant(updated, remoteRestaurant) : updated });
    }
    if (body.action === "closure") {
      if (typeof body.closed !== "boolean") throw new ApiError("Invalid closure state.");
      const { reason, until } = parseStorePause({ closed: body.closed, reason: body.reason, minutes: body.minutes, until: body.until });
      const updated = await applyStorePause(business, body.closed, reason, until);
      await recordAudit({ request, event: body.closed ? "store.pause" : "store.resume", outcome: "success", userId: user.id, businessId: business.id, detail: { reason, until, source: "settings" } });
      return NextResponse.json({ business: updated });
    }
    if (body.action === "leaves") {
      let leaves;
      try { leaves = parseScheduledLeaves(body.leaves); }
      catch (error) { throw invalidClosure(error); }
      const remoteRestaurant = linked
        ? parseMarketplaceResponse(
            await marketplaceFetch(business.id, "/api/integration/merchant/business", {
              method: "PATCH",
              body: JSON.stringify({ scheduledLeaves: leaves }),
            }),
            parseRemoteRestaurantResponse,
          )
        : null;
      const [updated] = await db.update(businesses).set({ scheduledLeaves: leaves, updatedAt: new Date() }).where(eq(businesses.id, business.id)).returning();
      return NextResponse.json({ business: remoteRestaurant ? applyRemoteRestaurant(updated, remoteRestaurant) : updated });
    }
    if (body.action === "details") {
      const name = textValue(body.name, 100), ownerName = textValue(body.ownerName, 100), phone = textValue(body.phone, 30), address = textValue(body.address, 300);
      if (body.submit && (!name || !ownerName || !phone || !address)) throw new ApiError("Please complete the business name, owner, phone and address.");
      const remoteRestaurant = linked
        ? parseMarketplaceResponse(
            await marketplaceFetch(business.id, "/api/integration/merchant/business", { method: "PATCH", body: JSON.stringify({ name }) }),
            parseRemoteRestaurantResponse,
          )
        : null;
      const [updated] = await db.update(businesses).set({
        name, ownerName, phone, address, category: textValue(body.category, 100), registrationDetails: textValue(body.registrationDetails, 200),
        approvalStatus: body.submit && business.approvalStatus === "draft" ? "pending" : business.approvalStatus,
        updatedAt: new Date(),
      }).where(eq(businesses.id, business.id)).returning();
      return NextResponse.json({ business: remoteRestaurant ? applyRemoteRestaurant(updated, remoteRestaurant) : updated });
    }
    if (body.action === "settings") {
      if (typeof body.pickupEnabled !== "boolean" || typeof body.deliveryEnabled !== "boolean" || typeof body.hoursEnabled !== "boolean") throw new ApiError("Invalid settings.");
      if (!body.pickupEnabled && !body.deliveryEnabled) throw new ApiError("Enable at least one fulfilment option.");
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.opensAt) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.closesAt) || body.opensAt === body.closesAt) throw new ApiError("Enter valid opening and closing times.");
      const remoteRestaurant = linked
        ? parseMarketplaceResponse(
            await marketplaceFetch(business.id, "/api/integration/merchant/business", { method: "PATCH", body: JSON.stringify({ merchantPickupEnabled: body.pickupEnabled, merchantDeliveryEnabled: body.deliveryEnabled, merchantHoursEnabled: body.hoursEnabled, merchantOpensAt: body.opensAt, merchantClosesAt: body.closesAt }) }),
            parseRemoteRestaurantResponse,
          )
        : null;
      const [updated] = await db.update(businesses).set({ pickupEnabled: body.pickupEnabled, deliveryEnabled: body.deliveryEnabled, hoursEnabled: body.hoursEnabled, opensAt: body.opensAt, closesAt: body.closesAt, updatedAt: new Date() }).where(eq(businesses.id, business.id)).returning();
      return NextResponse.json({ business: remoteRestaurant ? applyRemoteRestaurant(updated, remoteRestaurant) : updated });
    }
    if (body.action === "location") {
      let location;
      try { location = parseServiceLocation(body); }
      catch (error) { throw invalidDetails("Invalid map location.", error); }
      const remoteRestaurant = linked ? await syncListing(business.id, {
        latitude: location.latitude, longitude: location.longitude, deliveryRadiusMeters: location.deliveryRadiusMeters,
      }) : null;
      const [updated] = await db.update(businesses).set({ ...location, updatedAt: new Date() }).where(eq(businesses.id, business.id)).returning();
      return NextResponse.json({ business: withRemote(updated, remoteRestaurant) });
    }
    if (body.action === "zones") {
      let deliveryZones;
      try { deliveryZones = parseDeliveryZones(body.deliveryZones); }
      catch (error) { throw invalidDetails("Invalid delivery zones.", error); }
      const remoteRestaurant = linked ? await syncListing(business.id, { deliveryZones }) : null;
      const [updated] = await db.update(businesses).set({ deliveryZones, updatedAt: new Date() }).where(eq(businesses.id, business.id)).returning();
      return NextResponse.json({ business: withRemote(updated, remoteRestaurant) });
    }
    if (body.action === "weekly-hours") {
      let weeklyHours;
      try { weeklyHours = parseWeeklyHours(body.weeklyHours); }
      catch (error) { throw invalidDetails("Invalid weekly hours.", error); }
      const remoteRestaurant = linked ? await syncListing(business.id, { weeklyHours }) : null;
      const [updated] = await db.update(businesses).set({ weeklyHours, updatedAt: new Date() }).where(eq(businesses.id, business.id)).returning();
      return NextResponse.json({ business: withRemote(updated, remoteRestaurant) });
    }
    if (body.action === "day-parts") {
      let dayParts;
      try { dayParts = parseDayParts(body.dayParts); }
      catch (error) { throw invalidDetails("Invalid day parts.", error); }
      const remoteRestaurant = linked ? await syncListing(business.id, { dayParts }) : null;
      const [updated] = await db.update(businesses).set({ dayParts, updatedAt: new Date() }).where(eq(businesses.id, business.id)).returning();
      return NextResponse.json({ business: withRemote(updated, remoteRestaurant) });
    }
    throw new ApiError("Unknown action.");
  } catch (error) { return fail(error, request); }
}

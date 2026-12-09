import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { businesses, businessMarketplaceLinks, menuItems, offers, orderEvents, orderItems, orders, referralRewards } from "@/db/schema";
import { isInboxToken } from "@/lib/customer-notification-copy";
import { recordOrderNotification } from "@/lib/customer-notifications";
import { closedNotice, closureState } from "@/lib/closure";
import { feedbackDto } from "@/lib/feedback";
import { spendLoyaltyPoints } from "@/lib/loyalty-service";
import { currentMarketplaceCustomer } from "@/lib/marketplace-customer-auth";
import { calculateDiscount, isOfferLive, publicOfferDto } from "@/lib/offers";
import { attachReferralToOrder, assertRewardRedemption, markRewardRedeemed } from "@/lib/referral-service";
import { isSavourRiderConfigured } from "@/lib/savour-rider";
import { normalizeSavourRiderPhone } from "@/lib/savour-rider-core";
import { menuForDayPart, parseDeliveryPoint, withinServiceArea } from "@/lib/service-config";
import { ApiError, BODY_LIMITS, fail, rateLimit, readJson, sameOrigin, sha256, textValue, withinOperatingHours } from "@/lib/server";
import { isUuid } from "@/lib/validation/primitives";

export const dynamic = "force-dynamic";

/**
 * A closed or out-of-hours listing stays discoverable but becomes offline.
 * Checkout is the enforcement point; this flag only drives the customer badge.
 */
function storefrontStatus(business: typeof businesses.$inferSelect, now = new Date()) {
  const withinHours = withinOperatingHours(business, now);
  const closure = closureState(business, now);
  const accepting = withinHours && !closure.closed;
  return {
    accepting,
    status: accepting ? "open" : "offline",
    notice: withinHours ? closedNotice(closure) : "Outside operating hours. Check back during scheduled hours.",
    reopensAt: closure.source === "pause" ? closure.until : null,
  };
}

export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "marketplace-read", 120);
    const p = request.nextUrl.searchParams, orderId = p.get("orderId"), token = p.get("token"), businessId = p.get("businessId");
    if (orderId && token) {
      if (!isUuid(orderId) || token.length < 32 || token.length > 128) throw new ApiError("Order not found.", 404);
      const [order] = await db.select({ id: orders.id, orderNumber: orders.orderNumber, status: orders.status, total: orders.total, fulfilment: orders.fulfilment, paymentStatus: orders.paymentStatus, prepMinutes: orders.prepMinutes, rejectionReason: orders.rejectionReason, discount: orders.discount, offerCode: orders.offerCode, loyaltyPointsSpent: orders.loyaltyPointsSpent, loyaltyDiscount: orders.loyaltyDiscount, loyaltyPointsEarned: orders.loyaltyPointsEarned, rating: orders.rating, review: orders.review, feedbackAt: orders.feedbackAt, merchantResponse: orders.merchantResponse, merchantRespondedAt: orders.merchantRespondedAt, createdAt: orders.createdAt }).from(orders).where(and(eq(orders.id, orderId), eq(orders.idempotencyHash, sha256(token)))).limit(1);
      if (!order) throw new ApiError("Order not found.", 404);
      const items = await db.select({ id: orderItems.id, name: orderItems.name, quantity: orderItems.quantity, unitPrice: orderItems.unitPrice }).from(orderItems).where(eq(orderItems.orderId, order.id));
      const { rating: _rating, review: _review, feedbackAt: _feedbackAt, merchantResponse: _response, merchantRespondedAt: _respondedAt, ...publicOrder } = order;
      return NextResponse.json({ order: { ...publicOrder, items, feedback: feedbackDto(order) } }, { headers: { "Cache-Control": "no-store" } });
    }
    if (businessId) {
      if (!isUuid(businessId)) throw new ApiError("Business not found.", 404);
      const [business] = await db.select().from(businesses).where(and(eq(businesses.id, businessId), eq(businesses.approvalStatus, "approved"))).limit(1);
      const now = new Date();
      if (!business) throw new ApiError("Business not found.", 404);
      const status = storefrontStatus(business, now);
      const allItems = await db.select().from(menuItems).where(and(eq(menuItems.businessId, business.id), eq(menuItems.available, true), eq(menuItems.archived, false))).orderBy(asc(menuItems.category), asc(menuItems.name)).limit(500);
      const { items, dayPart } = menuForDayPart(allItems, business, now);
      // Friend rewards are private entitlements, not public storefront promotions.
      const rewardOfferIds = db.select({ id: referralRewards.offerId }).from(referralRewards);
      const rows = await db.select({ offer: offers, redemptions: sql<number>`count(${orders.id})::int` })
        .from(offers)
        .leftJoin(orders, eq(orders.offerId, offers.id))
        .where(and(eq(offers.businessId, business.id), eq(offers.active, true), eq(offers.archived, false), notInArray(offers.id, rewardOfferIds)))
        .groupBy(offers.id).orderBy(asc(offers.createdAt)).limit(50);
      const visibleOffers = rows.filter((row) => isOfferLive(row.offer) && (row.offer.usageLimit === null || row.redemptions < row.offer.usageLimit)).map((row) => publicOfferDto(row.offer));
      return NextResponse.json({ business: { id: business.id, name: business.name, category: business.category, address: business.address, latitude: business.latitude, longitude: business.longitude, pickupEnabled: business.pickupEnabled, deliveryEnabled: business.deliveryEnabled, dayPart: dayPart ? { id: dayPart.id, name: dayPart.name, opensAt: dayPart.opensAt, closesAt: dayPart.closesAt } : null, ...status }, items, offers: visibleOffers }, { headers: { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=300" } });
    }
    const rows = await db.select().from(businesses).where(eq(businesses.approvalStatus, "approved")).orderBy(asc(businesses.name)).limit(100);
    const now = new Date();
    return NextResponse.json({ businesses: rows.map((b) => ({ id: b.id, name: b.name, category: b.category, address: b.address, latitude: b.latitude, longitude: b.longitude, type: b.type, ...storefrontStatus(b, now) })) }, { headers: { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=300" } });
  } catch (error) { return fail(error, request); }
}
export async function POST(request: NextRequest) {
  try {
    sameOrigin(request); await rateLimit(request, "marketplace-order", 30);
    const body = await readJson(request, BODY_LIMITS.marketplace);
    const businessId = textValue(body.businessId, 50), token = textValue(body.idempotencyKey, 128), customerName = textValue(body.customerName, 100) || "Guest", customerNote = textValue(body.customerNote, 500), customerPhone = textValue(body.customerPhone, 20), fulfilment = textValue(body.fulfilment, 20), deliveryAddress = textValue(body.deliveryAddress, 300), offerCode = textValue(body.offerCode, 40).toUpperCase();
    const inboxToken = textValue(body.inboxToken, 128);
    const referralCode = textValue(body.referralCode, 64).toLowerCase();
    const emailUpdates = body.emailUpdates === true;
    const customer = emailUpdates ? await currentMarketplaceCustomer() : null;
    if (emailUpdates && !customer?.emailVerified) throw new ApiError("Sign in to get email updates for this order.", 401);
    if (inboxToken && !isInboxToken(inboxToken)) throw new ApiError("Invalid notification token.");
    // Only the requested point count is client-controlled. Paise conversion,
    // caps and the balance check are always recomputed inside the transaction.
    const loyaltyPoints = body.loyaltyPoints === undefined ? 0 : Number(body.loyaltyPoints);
    if (!Number.isSafeInteger(loyaltyPoints) || loyaltyPoints < 0 || loyaltyPoints > 100_000 || (loyaltyPoints > 0 && !inboxToken)) throw new ApiError("Please check your rewards selection and try again.");
    if (!isUuid(businessId) || token.length < 32 || !/^[a-zA-Z0-9-]+$/.test(token) || !["pickup", "delivery"].includes(fulfilment) || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 30) throw new ApiError("Please check your order and try again.");
    const [marketplaceLink] = await db.select({ id: businessMarketplaceLinks.id }).from(businessMarketplaceLinks).where(eq(businessMarketplaceLinks.businessId, businessId)).limit(1);
    if (marketplaceLink) throw new ApiError("This business is connected to Savour Marketplace. Place customer orders through the Marketplace so the merchant receives the single canonical order.", 409);
    if (fulfilment === "delivery" && !deliveryAddress) throw new ApiError("A delivery address is required.");
    let deliveryPoint;
    try { deliveryPoint = parseDeliveryPoint(body); }
    catch (error) { throw new ApiError(error instanceof Error ? error.message : "Invalid delivery location.", 400); }
    const now = new Date();
    const lines: { id: string; quantity: number }[] = body.items.map((line: { id?: unknown; quantity?: unknown }) => ({ id: textValue(line.id, 50), quantity: Number(line.quantity) }));
    if (lines.some((line) => !isUuid(line.id) || !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 20) || new Set(lines.map((line) => line.id)).size !== lines.length) throw new ApiError("Invalid order items.");
    lines.sort((a, b) => a.id.localeCompare(b.id));
    const inboxHash = inboxToken ? sha256(inboxToken) : null;
    const idempotencyHash = sha256(token), requestHash = sha256(JSON.stringify({ businessId, customerName, customerNote, customerPhone, fulfilment, deliveryAddress, deliveryPoint, lines, offerCode, loyaltyPoints, referralCodeHash: referralCode ? sha256(referralCode) : "", emailUpdates }));
    // Allocate the order id before the transaction so the points ledger can use
    // it as a dedupe key even though the order row is written later.
    const orderId = crypto.randomUUID();
    let redeemedRewardId: string | null = null;
    const order = await db.transaction(async (tx) => {
      const [business] = await tx.select().from(businesses).where(eq(businesses.id, businessId)).for("update");
      if (!business) throw new ApiError("Business not found.", 404);
      if (fulfilment === "delivery" && isSavourRiderConfigured()) {
        if (!normalizeSavourRiderPhone(customerPhone)) throw new ApiError("Enter a valid Indian mobile number for rider delivery.");
        if (!deliveryPoint) throw new ApiError("Pin your delivery location on the map for rider dispatch.");
        if (business.latitude === null || business.longitude === null) throw new ApiError("This kitchen needs to set its pickup location before rider delivery can be enabled.", 409);
      }
      const [existing] = await tx.select().from(orders).where(and(eq(orders.businessId, businessId), eq(orders.idempotencyHash, idempotencyHash))).limit(1);
      if (existing) {
        if (existing.requestHash !== requestHash) throw new ApiError("This order key was already used for a different order.", 409);
        return existing;
      }
      const status = storefrontStatus(business, now);
      if (business.approvalStatus !== "approved" || !status.accepting) throw new ApiError(status.notice || "This business is not currently accepting orders.", 409);
      if ((fulfilment === "pickup" && !business.pickupEnabled) || (fulfilment === "delivery" && !business.deliveryEnabled)) throw new ApiError("This fulfilment method is not available.", 409);
      if (fulfilment === "delivery" && deliveryPoint) {
        const area = withinServiceArea(deliveryPoint, business);
        if (!area.allowed) throw new ApiError("This delivery address is outside our service area. Check the pin on the store map and try again.", 409);
      }
      const offered = await tx.select().from(menuItems).where(and(eq(menuItems.businessId, business.id), inArray(menuItems.id, lines.map((line) => line.id)), eq(menuItems.available, true), eq(menuItems.archived, false))).for("update");
      const items = menuForDayPart(offered, business, now).items;
      if (items.length !== lines.length) throw new ApiError("One or more items are no longer available for this time slot. Refresh the menu.", 409);
      const snapshots = lines.map((line) => { const item = items.find((i) => i.id === line.id)!; return { menuItemId: item.id, name: item.name, unitPrice: item.price, quantity: line.quantity }; });
      const subtotal = snapshots.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
      if (!Number.isSafeInteger(subtotal) || subtotal > 2_147_483_647) throw new ApiError("Order total is too large. Please reduce the quantity.");
      let appliedOffer: typeof offers.$inferSelect | null = null;
      let discount = 0;
      if (offerCode) {
        // Lock the offer so a usage-limit change or archive cannot race this redemption.
        const [candidate] = await tx.select().from(offers).where(and(eq(offers.businessId, businessId), eq(offers.code, offerCode), eq(offers.active, true), eq(offers.archived, false))).limit(1).for("update");
        if (!candidate) throw new ApiError("That offer code isn’t available for this business.", 404);
        if (!isOfferLive(candidate)) throw new ApiError("This offer is no longer running.", 409);
        if (subtotal < candidate.minOrder) throw new ApiError(`Add â‚¹${Math.ceil((candidate.minOrder - subtotal) / 100)} more to use ${candidate.code}.`, 409);
        if (candidate.usageLimit !== null) {
          const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(orders).where(eq(orders.offerId, candidate.id));
          if (count >= candidate.usageLimit) throw new ApiError("This offer has reached its usage limit.", 409);
        }
        // A private reward code is only usable by the browser token that earned it.
        const reward = await assertRewardRedemption(tx, { businessId, code: offerCode, inboxHash });
        if (reward) redeemedRewardId = reward.id;
        discount = calculateDiscount(candidate, subtotal);
        appliedOffer = candidate;
      }
      const postOfferPaise = subtotal - discount;
      // Loyalty applies after offers; the server is the only authority for the
      // conversion, caps and the locked member balance.
      const loyalty = await spendLoyaltyPoints(tx, {
        businessId, memberHash: inboxHash!, orderId, requestedPoints: loyaltyPoints, postOfferPaise,
      });
      const total = postOfferPaise - loyalty.discountPaise;
      const [created] = await tx.insert(orders).values({
        id: orderId, businessId, customerName, customerNote, customerPhone: customerPhone || null,
        deliveryLatitude: deliveryPoint?.latitude ?? null, deliveryLongitude: deliveryPoint?.longitude ?? null,
        fulfilment, deliveryAddress,
        total, offerId: appliedOffer?.id ?? null, offerCode: appliedOffer?.code ?? "", discount,
        loyaltyPointsSpent: loyalty.points, loyaltyDiscount: loyalty.discountPaise,
        customerInboxHash: inboxHash, customerEmail: emailUpdates ? customer!.email : null, idempotencyHash, requestHash,
      }).returning();
      await tx.insert(orderItems).values(snapshots.map((item) => ({ ...item, orderId: created.id })));
      await tx.insert(orderEvents).values({ orderId: created.id, fromStatus: "", toStatus: "new" });
      await attachReferralToOrder(tx, { businessId, code: referralCode, inboxHash, orderId: created.id });
      if (redeemedRewardId) await markRewardRedeemed(tx, redeemedRewardId, created.id);
      return created;
    });
    await recordOrderNotification({ orderId: order.id, kind: "order_placed" });
    return NextResponse.json({ order: {
      id: order.id, orderNumber: order.orderNumber, status: order.status, total: order.total,
      discount: order.discount, offerCode: order.offerCode,
      loyaltyPointsSpent: order.loyaltyPointsSpent, loyaltyDiscount: order.loyaltyDiscount,
    }, token }, { status: 201 });
  } catch (error) { return fail(error, request); }
}

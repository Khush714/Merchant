import { and, desc, eq, gte, inArray, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { orderEvents, orders } from "@/db/schema";
import { attemptDeliveryHandoff } from "@/lib/courier-dispatch";
import {
  getMarketplaceLink, marketplaceFetch, marketplaceOrderAction,
  parseMarketplaceResponse, parseRemoteOrderMutation, parseRemoteOrders,
} from "@/lib/marketplace-bridge";
import {
  isDeliveryAction, isFulfilmentChannel, isLegacyDeliveryStatus,
  legacyNextStatusToAction, marketplaceStatusToLocal,
  normalizeExpectedMarketplaceStatus, type DeliveryAction,
} from "@/lib/delivery-workflow.ts";
import { remoteOrderStatusFilter } from "@/lib/order-query";
import { serializeOrderAction } from "@/lib/marketplace-payload.ts";
import { applyLocalOrderAction, loadLocalOrdersForDto } from "@/lib/local-order";
import { ApiError, BODY_LIMITS, fail, rateLimit, readJson, requireBusiness, sameOrigin, textValue } from "@/lib/server";

export const dynamic = "force-dynamic";
const statuses = ["new", "accepted", "preparing", "ready", "out_for_delivery", "completed", "rejected", "cancelled"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeExpectedStatus(value: unknown, action: DeliveryAction): string {
  const normalized = normalizeExpectedMarketplaceStatus(value);
  // Canonical paired OUT_FOR_DELIVERY is a real precondition only when the
  // merchant is closing or cancelling an already picked-up order.
  if (normalized.kind === "legacy") {
    if (action !== "CONFIRM_DELIVERY" && action !== "CANCEL") throw new ApiError("Legacy OUT_FOR_DELIVERY is read-only.", 400);
    return "OUT_FOR_DELIVERY";
  }
  if (normalized.kind === "unknown" || normalized.value === null) throw new ApiError("Invalid expected status.", 400);
  return normalized.value;
}

function parseRequestChannel(value: unknown) {
  if (value === undefined || value === null || value === "") return undefined;
  if (!isFulfilmentChannel(value)) throw new ApiError("Invalid fulfilment channel.", 400);
  if (value === "POS") throw new ApiError("Point-of-sale orders are managed by the POS.", 409);
  return value;
}

export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "orders-read", 180);
    const { business } = await requireBusiness("orders.read");
    const p = request.nextUrl.searchParams, status = p.get("status") || "active", search = (p.get("search") || "").trim().slice(0, 20);
    if (await getMarketplaceLink(business.id)) {
      const remoteStatus = remoteOrderStatusFilter(status);
      const remoteParams = new URLSearchParams({ status: remoteStatus, page: String(Math.max(1, Math.min(1000, Number(p.get("page")) || 1))), limit: String(Math.max(1, Math.min(50, Number(p.get("limit")) || 20))) });
      if (search) remoteParams.set("search", search);
      const from = p.get("from"), to = p.get("to");
      if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) remoteParams.set("from", from);
      if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) remoteParams.set("to", to);
      const remote = await marketplaceFetch(business.id, `/api/integration/merchant/orders?${remoteParams}`);
      const parsed = parseMarketplaceResponse(remote, (payload) => parseRemoteOrders(payload, business.id));
      const mapped = status === "feedback" ? parsed.orders.filter((order) => order.feedbackAt) : parsed.orders;
      return NextResponse.json({ orders: mapped, hasMore: parsed.hasMore, page: parsed.page });
    }
    const page = Math.max(1, Math.min(1000, Number(p.get("page")) || 1));
    const limit = Math.max(1, Math.min(50, Number(p.get("limit")) || 20));
    const filters: SQL[] = [eq(orders.businessId, business.id)];
    if (status === "active") filters.push(inArray(orders.status, ["new", "accepted", "preparing", "ready", "out_for_delivery"]));
    else if (status === "cancelled") filters.push(inArray(orders.status, ["cancelled", "rejected"]));
    else if (status === "feedback") filters.push(isNotNull(orders.feedbackAt));
    else if (status !== "all") { if (!statuses.includes(status)) throw new ApiError("Invalid status."); filters.push(eq(orders.status, status)); }
    if (search) filters.push(sql`${orders.orderNumber}::text LIKE ${`%${search.replace(/[^0-9]/g, "")}%`}`);
    const from = p.get("from"), to = p.get("to");
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) filters.push(gte(orders.createdAt, new Date(`${from}T00:00:00+05:30`)));
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) filters.push(lt(orders.createdAt, new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86400000)));
    const rows = await db.select().from(orders).where(and(...filters)).orderBy(desc(orders.createdAt)).limit(limit + 1).offset((page - 1) * limit);
    const hasMore = rows.length > limit, selected = rows.slice(0, limit);
    return NextResponse.json({ orders: await loadLocalOrdersForDto(business.id, selected), hasMore, page });
  } catch (error) { return fail(error, request); }
}

export async function PATCH(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "orders-write", 60);
    const { user, business } = await requireBusiness("orders.write");
    const body = await readJson(request, BODY_LIMITS.orders);
    if (body.fulfilmentChannel === "POS") throw new ApiError("Point-of-sale orders are managed by the POS.", 409);
    const requestChannel = parseRequestChannel(body.fulfilmentChannel);

    // Fulfilment changes remain a separate seam from order actions. The UI
    // echoes the current channel on every action, so an action field wins.
    const hasActionRequest = body.action !== undefined || body.nextStatus !== undefined || body.expectedStatus !== undefined;
    if (body.fulfilment !== undefined && !hasActionRequest) {
      const fulfilment = body.fulfilment;
      if (fulfilment !== "pickup" && fulfilment !== "delivery") throw new ApiError("Choose pickup or delivery.");
      const addressText = textValue(body.addressText, 500);
      const orderCode = typeof body.orderCode === "string" ? body.orderCode : typeof body.id === "string" ? body.id : "";
      if (await getMarketplaceLink(business.id)) {
        if (!orderCode) throw new ApiError("Order not found.", 404);
        const remote = await marketplaceFetch(business.id, "/api/integration/merchant/orders", {
          method: "PATCH",
          body: JSON.stringify({ orderCode, fulfilment, ...(addressText ? { addressText } : {}) }),
        });
        const order = parseMarketplaceResponse(remote, (payload) => parseRemoteOrderMutation(payload, { id: orderCode, fulfilment, fulfilmentChannel: requestChannel, addressText }));
        return NextResponse.json({ order });
      }
      if (typeof body.id !== "string" || !uuid.test(body.id)) throw new ApiError("Order not found.", 404);
      const updated = await db.transaction(async (tx) => {
        const [current] = await tx.select().from(orders).where(and(eq(orders.id, body.id), eq(orders.businessId, business.id))).limit(1).for("update");
        if (!current) throw new ApiError("Order not found.", 404);
        if (["completed", "rejected", "cancelled"].includes(current.status)) throw new ApiError("This order is closed and its fulfilment can no longer be changed.", 409);
        if (current.status === "out_for_delivery" && fulfilment === "pickup") throw new ApiError("This order has an unverified delivery state and can no longer be changed to pickup.", 409);
        if (fulfilment === "pickup" && !business.pickupEnabled) throw new ApiError("Pickup is turned off in your business settings.", 409);
        if (fulfilment === "delivery" && !business.deliveryEnabled) throw new ApiError("Delivery is turned off in your business settings.", 409);
        const nextAddress = addressText || current.deliveryAddress;
        if (fulfilment === "delivery" && !nextAddress.trim()) throw new ApiError("Add a delivery address before switching to delivery.");
        if (fulfilment === current.fulfilment && !addressText) return current;
        const [result] = await tx.update(orders).set({
          fulfilment,
          ...(fulfilment === "delivery" ? { deliveryAddress: nextAddress } : {}),
          updatedAt: new Date(),
        }).where(and(eq(orders.id, body.id), eq(orders.businessId, business.id), eq(orders.status, current.status), eq(orders.fulfilment, current.fulfilment))).returning();
        if (!result) throw new ApiError("This order changed on another device. Refreshing the latest status.", 409);
        await tx.insert(orderEvents).values({
          orderId: result.id, actorId: user.id, fromStatus: current.status, toStatus: current.status,
          reason: fulfilment === current.fulfilment ? "Delivery address updated by merchant" : `Fulfilment changed from ${current.fulfilment} to ${fulfilment} by merchant`,
        });
        return result;
      });
      return NextResponse.json({ order: updated });
    }

    if (isLegacyDeliveryStatus(body.nextStatus)) throw new ApiError("Legacy OUT_FOR_DELIVERY is read-only.", 400);
    // These are display fallbacks for the paired response only; they are never
    // forwarded in the Marketplace action payload.
    const fallbackAddressText = typeof body.addressText === "string" ? textValue(body.addressText, 500) : undefined;
    const fallbackCustomerPhone = typeof body.customerPhone === "string" ? textValue(body.customerPhone, 30) : undefined;
    const fulfilment = body.fulfilment === "pickup" || body.fulfilment === "delivery" ? body.fulfilment : "pickup";
    const action = isDeliveryAction(body.action)
      ? body.action
      : legacyNextStatusToAction(body.nextStatus, fulfilment);
    if (!action) throw new ApiError("Invalid order action.");
    const payload = serializeOrderAction({
      orderCode: body.orderCode ?? body.id,
      expectedStatus: normalizeExpectedStatus(body.expectedStatus, action),
      action,
      idempotencyKey: body.idempotencyKey,
      reference: body.reference,
      occurredAt: body.occurredAt,
      prepMinutes: body.prepMinutes,
      reason: body.reason,
    });

    if (await getMarketplaceLink(business.id)) {
      // Preserve the Marketplace's conflict status; stale paired actions must stay 409.
      const order = await marketplaceOrderAction({
        businessId: business.id,
        payload,
        fallback: {
          id: payload.orderCode,
          status: marketplaceStatusToLocal(payload.expectedStatus) ?? undefined,
          fulfilment: body.fulfilment === "pickup" || body.fulfilment === "delivery" ? body.fulfilment : undefined,
          fulfilmentChannel: requestChannel,
          addressText: fallbackAddressText,
          customerPhone: fallbackCustomerPhone,
        },
      });
      return NextResponse.json({ order });
    }

    if (typeof body.id !== "string" || !uuid.test(body.id)) throw new ApiError("Order not found.", 404);
    const result = await applyLocalOrderAction({
      businessId: business.id,
      orderId: body.id,
      actorId: user.id,
      fulfilmentChannel: requestChannel,
      input: {
        expectedStatus: payload.expectedStatus,
        action: payload.action,
        idempotencyKey: payload.idempotencyKey,
        ...(payload.reference === undefined ? {} : { reference: payload.reference }),
        ...(payload.occurredAt === undefined ? {} : { occurredAt: payload.occurredAt }),
        ...(payload.prepMinutes === undefined ? {} : { prepMinutes: payload.prepMinutes }),
        ...(payload.reason === undefined ? {} : { reason: payload.reason }),
      },
    });
    if (result.outcome === "conflict") throw new ApiError(result.reason, 409);
    if (result.outcome === "applied" && payload.action === "RECORD_BOOKING" && result.order.fulfilment === "delivery") {
      const handoff = await attemptDeliveryHandoff(request, result.order, result.order.delivery?.reference ?? undefined);
      return NextResponse.json({ order: result.order, handoff });
    }
    return NextResponse.json({ order: result.order, duplicate: result.outcome === "duplicate" });
  } catch (error) { return fail(error, request); }
}

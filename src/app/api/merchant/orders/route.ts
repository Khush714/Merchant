import { and, eq, sql } from "drizzle-orm";
import { after, NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { businesses, orderEvents, orderItems, orders } from "@/db/schema";
import { attemptDeliveryHandoff } from "@/lib/courier-dispatch";
import { getSavourRiderDeliveryOtp } from "@/lib/savour-rider";
import type { SavourRiderDeliveryInput } from "@/lib/savour-rider-core";
import {
  getMarketplaceLink, marketplaceFetch, marketplaceOrderAction,
  parseMarketplaceResponse, parseRemoteOrderMutation,
} from "@/lib/marketplace-bridge";
import {
  isDeliveryAction, isFulfilmentChannel, isLegacyDeliveryStatus,
  legacyNextStatusToAction, marketplaceStatusToLocal,
  normalizeExpectedMarketplaceStatus, type DeliveryAction,
} from "@/lib/delivery-workflow.ts";
import { serializeOrderAction } from "@/lib/marketplace-payload.ts";
import { applyLocalOrderAction } from "@/lib/local-order";
import { loadMerchantOrders } from "@/lib/merchant-orders";
import { enqueueSavourRiderJob, runSavourRiderQueue } from "@/lib/savour-rider-queue";
import { invalidateBusinessReadCachesBestEffort } from "@/lib/cache";
import { ApiError, BODY_LIMITS, fail, rateLimit, readJson, requireBusiness, sameOrigin, textValue } from "@/lib/server";
import type { Business, Order } from "@/lib/types";
import { isUuid } from "@/lib/validation/primitives";

export const dynamic = "force-dynamic";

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
    return NextResponse.json(await loadMerchantOrders(business, request.nextUrl.searchParams));
  } catch (error) { return fail(error, request); }
}

async function loadRiderDeliveryInput(businessId: string, orderId: string): Promise<SavourRiderDeliveryInput | undefined> {
  const [row] = await db.select({
    id: orders.id, orderNumber: orders.orderNumber, businessId: orders.businessId,
    customerName: orders.customerName, customerPhone: orders.customerPhone,
    customerNote: orders.customerNote, deliveryAddress: orders.deliveryAddress,
    deliveryLatitude: orders.deliveryLatitude, deliveryLongitude: orders.deliveryLongitude,
    paymentMethod: orders.paymentMethod, total: orders.total,
    businessName: businesses.name, businessAddress: businesses.address,
    pickupLatitude: businesses.latitude, pickupLongitude: businesses.longitude,
  }).from(orders).innerJoin(businesses, eq(businesses.id, orders.businessId))
    .where(and(eq(orders.id, orderId), eq(orders.businessId, businessId))).limit(1);
  if (!row) return undefined;
  const [items] = await db.select({ count: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int` })
    .from(orderItems).where(eq(orderItems.orderId, row.id));
  return {
    orderId: row.id, orderNumber: row.orderNumber, restaurantId: row.businessId,
    businessName: row.businessName, businessAddress: row.businessAddress,
    pickupLatitude: row.pickupLatitude, pickupLongitude: row.pickupLongitude,
    customerName: row.customerName, customerPhone: row.customerPhone,
    customerNote: row.customerNote, deliveryAddress: row.deliveryAddress,
    deliveryLatitude: row.deliveryLatitude, deliveryLongitude: row.deliveryLongitude,
    paymentMethod: row.paymentMethod, total: row.total, itemCount: items.count,
  };
}

/**
 * Builds the Rider create-delivery payload from the authoritative paired order
 * returned by Marketplace plus this outlet's own pickup pin. The checkout pin is
 * stored upstream so dispatch never invents a dropoff; an order that still lacks
 * one reports `missing_delivery_data` instead of guessing an address.
 *
 * `riderRestaurantId` is the Marketplace listing id, not Merchant's internal
 * business id: Rider stores it as the task owner and every merchant-scoped call
 * is checked against it.
 */
function riderDeliveryFromPairedOrder(
  business: Pick<Business, "id" | "name" | "address" | "latitude" | "longitude">,
  riderRestaurantId: string,
  orderId: string,
  order: Partial<Order>,
): SavourRiderDeliveryInput | undefined {
  if (order.fulfilment !== "delivery") return undefined;
  return {
    orderId,
    // Paired order codes are the stable identity; Rider's orderRef accepts text.
    orderNumber: orderId,
    restaurantId: riderRestaurantId,
    businessName: business.name,
    businessAddress: business.address,
    pickupLatitude: business.latitude ?? null,
    pickupLongitude: business.longitude ?? null,
    customerName: order.customerName ?? "Customer",
    customerPhone: order.customerPhone ?? null,
    customerNote: order.customerNote ?? "",
    deliveryAddress: order.deliveryAddress ?? "",
    deliveryLatitude: order.deliveryLatitude ?? null,
    deliveryLongitude: order.deliveryLongitude ?? null,
    paymentMethod: order.paymentMethod ?? "online",
    total: order.total ?? 0,
    itemCount: order.itemCount ?? 1,
  };
}

export async function PATCH(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "orders-write", 60);
    const { user, business } = await requireBusiness("orders.write");
    const body = await readJson(request, BODY_LIMITS.orders);
    if (body.fulfilmentChannel === "POS") throw new ApiError("Point-of-sale orders are managed by the POS.", 409);
    const requestChannel = parseRequestChannel(body.fulfilmentChannel);
    const marketplaceLink = await getMarketplaceLink(business.id);

    // Fulfilment changes remain a separate seam from order actions.
    if (body.fulfilment !== undefined) {
      const fulfilment = body.fulfilment;
      if (fulfilment !== "pickup" && fulfilment !== "delivery") throw new ApiError("Choose pickup or delivery.");
      const addressText = textValue(body.addressText, 500);
      const orderCode = typeof body.orderCode === "string" ? body.orderCode : typeof body.id === "string" ? body.id : "";
      if (marketplaceLink) {
        if (!orderCode) throw new ApiError("Order not found.", 404);
        const remote = await marketplaceFetch(business.id, "/api/integration/merchant/orders", {
          method: "PATCH",
          body: JSON.stringify({ orderCode, fulfilment, ...(addressText ? { addressText } : {}) }),
        });
        const order = parseMarketplaceResponse(remote, (payload) => parseRemoteOrderMutation(payload, { id: orderCode, fulfilment, fulfilmentChannel: requestChannel, addressText }));
        await invalidateBusinessReadCachesBestEffort(business.id);
        return NextResponse.json({ order });
      }
      if (typeof body.id !== "string" || !isUuid(body.id)) throw new ApiError("Order not found.", 404);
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
        await tx.update(businesses).set({ version: sql`${businesses.version} + 1`, updatedAt: new Date() }).where(eq(businesses.id, business.id));
        await tx.insert(orderEvents).values({
          orderId: result.id, actorId: user.id, fromStatus: current.status, toStatus: current.status,
          reason: fulfilment === current.fulfilment ? "Delivery address updated by merchant" : `Fulfilment changed from ${current.fulfilment} to ${fulfilment} by merchant`,
        });
        return result;
      });
      await invalidateBusinessReadCachesBestEffort(business.id);
      return NextResponse.json({ order: updated });
    }

    if (isLegacyDeliveryStatus(body.nextStatus)) throw new ApiError("Legacy OUT_FOR_DELIVERY is read-only.", 400);
    // These are display fallbacks for the paired response only; they are never
    // forwarded in the Marketplace action payload.
    const fallbackAddressText = typeof body.addressText === "string" ? textValue(body.addressText, 500) : undefined;
    const fallbackCustomerPhone = typeof body.customerPhone === "string" ? textValue(body.customerPhone, 30) : undefined;
    const fulfilment = body.fulfilment === "pickup" || body.fulfilment === "delivery" ? body.fulfilment : "pickup";
    const legacyCurrentStatus = normalizeExpectedMarketplaceStatus(body.expectedStatus).value?.toLowerCase();
    const action = isDeliveryAction(body.action)
      ? body.action
      : legacyNextStatusToAction(body.nextStatus, fulfilment, legacyCurrentStatus);
    if (!action) throw new ApiError("Invalid order action.");
    // For delivery actions after accept, the Rider may already have a rider
    // assigned; fetch the current dropoff OTP so the customer can read it while
    // tracking. Best-effort: absent until a rider is assigned.
    const otpOrderId = body.orderCode ?? body.id;
    const riderOtp = fulfilment === "delivery" && action !== "ACCEPT" && action !== "CANCEL" && typeof otpOrderId === "string"
      ? await getSavourRiderDeliveryOtp(otpOrderId)
      : null;
    const payload = serializeOrderAction({
      orderCode: body.orderCode ?? body.id,
      expectedStatus: normalizeExpectedStatus(body.expectedStatus, action),
      action,
      idempotencyKey: body.idempotencyKey,
      reference: body.reference,
      occurredAt: body.occurredAt,
      prepMinutes: body.prepMinutes,
      reason: body.reason,
      ...(riderOtp ? { deliveryOtp: riderOtp.deliveryOtp, otpExpiresAt: riderOtp.otpExpiresAt } : {}),
    });

    if (marketplaceLink) {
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
      await db.update(businesses).set({ version: sql`${businesses.version} + 1`, updatedAt: new Date() }).where(eq(businesses.id, business.id));
      await invalidateBusinessReadCachesBestEffort(business.id);
      const riderAction = action === "ACCEPT" && order.fulfilment === "delivery"
        ? "dispatch" as const
        : action === "MARK_READY" && order.status === "ready" && order.fulfilment === "delivery"
          ? "ready" as const
          : undefined;

      const riderJob = riderAction
        ? await enqueueSavourRiderJob({
          orderId: payload.orderCode,
          businessId: business.id,
          action: riderAction,
          restaurantId: String(marketplaceLink.marketplaceRestaurantId),
          marketplaceLinked: true,
          delivery: riderDeliveryFromPairedOrder(
            business,
            String(marketplaceLink.marketplaceRestaurantId),
            payload.orderCode,
            order,
          ),
        })
        : undefined;

      if (riderJob) {
        after(async () => {
          try {
            await runSavourRiderQueue(3);
          } catch (error) {
            console.error("[savour-rider-queue] background run failed", error);
          }
        });
      }

      return NextResponse.json({
        order,
        ...(riderJob ? { riderQueued: true, riderJobId: riderJob.jobId } : {}),
      });
    }

    if (typeof body.id !== "string" || !isUuid(body.id)) throw new ApiError("Order not found.", 404);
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
    if (result.outcome === "applied") await invalidateBusinessReadCachesBestEffort(business.id);
    const localRiderAction = action === "ACCEPT" && result.order.status === "preparing" && result.order.fulfilment === "delivery"
      ? "dispatch" as const
      : action === "MARK_READY" && result.order.status === "ready" && result.order.fulfilment === "delivery"
        ? "ready" as const
        : undefined;

    if (localRiderAction) {
      const riderJob = await enqueueSavourRiderJob({
        orderId: result.order.id,
        restaurantId: business.id,
        businessId: business.id,
        action: localRiderAction,
        marketplaceLinked: false,
        delivery: await loadRiderDeliveryInput(business.id, result.order.id),
      });

      after(async () => {
        try {
          await runSavourRiderQueue(3);
        } catch (error) {
          console.error("[savour-rider-queue] background run failed", error);
        }
      });

      return NextResponse.json({
        order: result.order,
        riderQueued: true,
        riderJobId: riderJob.jobId,
      });
    }    if (result.outcome === "applied" && payload.action === "RECORD_BOOKING" && result.order.fulfilment === "delivery") {
      const handoff = await attemptDeliveryHandoff(request, result.order, result.order.delivery?.reference ?? undefined);
      return NextResponse.json({ order: result.order, handoff });
    }
    return NextResponse.json({ order: result.order, duplicate: result.outcome === "duplicate" });
  } catch (error) { return fail(error, request); }
}

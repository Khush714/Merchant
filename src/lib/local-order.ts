import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { businesses, deliveryEvents, orderEvents, orderItems, orders, type orders as ordersTable } from "@/db/schema";
import { notifyOrderState, recordOrderNotification } from "@/lib/customer-notifications";
import { isUniqueViolation } from "@/lib/db-errors";
import { creditLoyaltyCompletion } from "@/lib/loyalty-service";
import { settleReferralForOrder } from "@/lib/referral-service";
import { ApiError } from "@/lib/server";
import {
  actionEventReason, allowedActions, defaultDelivery, isDeliveryAction, isDeliveryState,
  localStatusToMarketplace, nextDeliveryState, nextKitchenStatus, normalizeExpectedMarketplaceStatus,
  type DeliveryAction, type DeliveryEvent, type DeliveryState, type FulfilmentChannel, type OrderDelivery,
} from "@/lib/delivery-workflow.ts";
import type { Order, OrderStatus } from "@/lib/types";

type OrderRow = typeof ordersTable.$inferSelect;
type DeliveryEventRow = typeof deliveryEvents.$inferSelect;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

const DELIVERY_EVENT_ACTIONS = new Set(["LEGACY_MIGRATED", "PROVIDER_EVENT"]);

function localFulfilmentChannel(row: OrderRow): FulfilmentChannel {
  return (row as OrderRow & { fulfilmentChannel?: FulfilmentChannel }).fulfilmentChannel ?? "DIRECT";
}

function expectedMarketplaceStatus(value: unknown): string | null {
  return normalizeExpectedMarketplaceStatus(value).value;
}

async function loadDeliveryEvents(tx: Transaction, orderId: string): Promise<DeliveryEventRow[]> {
  return tx.select().from(deliveryEvents).where(eq(deliveryEvents.orderId, orderId))
    .orderBy(asc(deliveryEvents.createdAt), asc(deliveryEvents.id));
}

export function mapLocalDelivery(row: Pick<OrderRow, "status" | "fulfilment" | "deliveryState" | "deliveryBookingReference" | "deliveryStateUpdatedAt">, eventRows: DeliveryEventRow[] = []): OrderDelivery {
  const status = row.status as OrderStatus;
  const fulfilment = row.fulfilment as "pickup" | "delivery";
  const fallback = defaultDelivery({ status, fulfilment });
  let state = isDeliveryState(row.deliveryState) ? row.deliveryState : fallback.state;
  const events: DeliveryEvent[] = eventRows.map((event) => ({
    id: String(event.id),
    action: isDeliveryAction(event.action) || DELIVERY_EVENT_ACTIONS.has(event.action)
      ? event.action as DeliveryEvent["action"]
      : "PROVIDER_EVENT",
    fromState: isDeliveryState(event.fromState) ? event.fromState : null,
    toState: isDeliveryState(event.toState) ? event.toState : fallback.state,
    reference: event.reference,
    occurredAt: event.occurredAt.toISOString(),
    actorId: event.actorId,
    source: event.source,
    idempotencyKey: event.idempotencyKey,
    reason: event.reason,
  }));

  const stamped = (action: DeliveryAction) => events.findLast((event) => event.action === action)?.occurredAt ?? null;
  const pickupEvent = events.findLast((event) => event.action === "CONFIRM_PICKUP" || (event.action === "PROVIDER_EVENT" && event.toState === "PICKED_UP"));
  const deliveryEvent = events.findLast((event) => event.action === "CONFIRM_DELIVERY" || (event.action === "PROVIDER_EVENT" && event.toState === "DELIVERED"));
  const updatedAt = row.deliveryStateUpdatedAt?.toISOString() ?? null;
  const verifiedDelivery = Boolean(deliveryEvent?.occurredAt || (state === "DELIVERED" && row.deliveryStateUpdatedAt));

  // Legacy rows predate explicit facts. A kitchen `completed` status, an old
  // `out_for_delivery` row, or a bare DELIVERED state without a confirming event
  // or timestamp is never asserted as a confirmed delivery.
  if (fulfilment === "delivery" && (status === "out_for_delivery" || (status === "completed" && !verifiedDelivery))) {
    state = "UNVERIFIED";
  }

  return {
    state,
    reference: row.deliveryBookingReference,
    recordedAt: stamped("RECORD_BOOKING") ?? (state === "BOOKING_RECORDED" ? updatedAt : null),
    pickupConfirmedAt: pickupEvent?.occurredAt ?? (state === "PICKED_UP" || state === "DELIVERED" ? updatedAt : null),
    deliveredAt: deliveryEvent?.occurredAt ?? (state === "DELIVERED" ? updatedAt : null),
    events,
  };
}

const isoOrNull = (value: Date | null): string | null => value ? value.toISOString() : null;

export function mapLocalOrder(row: OrderRow, itemRows: (typeof orderItems.$inferSelect)[], eventRows: DeliveryEventRow[] = []): Order {
  const status = row.status as OrderStatus;
  const fulfilment = row.fulfilment as "pickup" | "delivery";
  const fulfilmentChannel = localFulfilmentChannel(row);
  const delivery = mapLocalDelivery(row, eventRows);
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    businessId: row.businessId,
    customerName: row.customerName,
    customerNote: row.customerNote,
    total: row.total,
    status,
    fulfilment,
    fulfilmentChannel,
    deliveryAddress: row.deliveryAddress,
    customerPhone: row.customerPhone ?? undefined,
    deliveryLatitude: row.deliveryLatitude,
    deliveryLongitude: row.deliveryLongitude,
    paymentStatus: row.paymentStatus,
    paymentMethod: row.paymentMethod,
    prepMinutes: row.prepMinutes,
    rejectionReason: row.rejectionReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    items: itemRows,
    rating: row.rating,
    review: row.review,
    feedbackAt: isoOrNull(row.feedbackAt),
    merchantResponse: row.merchantResponse,
    merchantRespondedAt: isoOrNull(row.merchantRespondedAt),
    offerId: row.offerId,
    offerCode: row.offerCode,
    discount: row.discount,
    loyaltyPointsSpent: row.loyaltyPointsSpent,
    loyaltyDiscount: row.loyaltyDiscount,
    loyaltyPointsEarned: row.loyaltyPointsEarned,
    customerEmail: row.customerEmail ?? undefined,
    courierStatus: row.courierStatus,
    courierTrackingId: row.courierTrackingId,
    courierUpdatedAt: isoOrNull(row.courierUpdatedAt),
    paymentReference: row.paymentReference,
    paymentUpdatedAt: isoOrNull(row.paymentUpdatedAt),
    delivery,
    allowedActions: allowedActions({ status, fulfilment, delivery, fulfilmentChannel }),
  };
}

async function loadOrder(tx: Transaction, businessId: string, orderId: string) {
  const [row] = await tx.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.businessId, businessId))).limit(1).for("update");
  return row;
}

async function orderDto(tx: Transaction, row: OrderRow): Promise<Order> {
  const [items, events] = await Promise.all([
    tx.select().from(orderItems).where(eq(orderItems.orderId, row.id)),
    loadDeliveryEvents(tx, row.id),
  ]);
  return mapLocalOrder(row, items, events);
}

export type LocalActionInput = {
  expectedStatus: string;
  action: DeliveryAction;
  idempotencyKey: string;
  reference?: string;
  occurredAt?: string;
  prepMinutes?: number;
  reason?: string;
};

export type LocalActionResult =
  | { outcome: "applied" | "duplicate"; applied: boolean; order: Order; loyaltyEarned?: number }
  | { outcome: "conflict"; applied: false; reason: string; order: Order; loyaltyEarned?: number };

export type LocalActionTxParams = {
  businessId: string;
  orderId: string;
  actorId: string;
  source?: string;
  input: LocalActionInput;
  /** Reuse an already row-locked load when composing this action into a larger transaction. */
  current?: OrderRow;
  eventRows?: DeliveryEventRow[];
  fulfilmentChannel?: FulfilmentChannel;
};

/**
 * Apply one explicit action inside an existing transaction. The delivery event
 * insert is idempotent, so two devices retrying the same action cannot each
 * confirm a step. Callers that add records (for example cancellation refunds)
 * must use this helper so every write commits or rolls back together.
 */
export async function applyLocalOrderActionInTx(tx: Transaction, params: LocalActionTxParams): Promise<LocalActionResult> {
  const { businessId, orderId, actorId, input } = params;
  const current = params.current ?? await loadOrder(tx, businessId, orderId);
  if (!current) throw new ApiError("Order not found.", 404);

  const [existing] = await tx.select().from(deliveryEvents).where(and(
    eq(deliveryEvents.orderId, orderId), eq(deliveryEvents.idempotencyKey, input.idempotencyKey),
  )).limit(1);
  if (existing) return { outcome: "duplicate", applied: false, order: await orderDto(tx, current) };

  const channel = params.fulfilmentChannel ?? localFulfilmentChannel(current);
  if (channel === "POS") {
    return { outcome: "conflict", applied: false, reason: "Point-of-sale orders are managed by the POS.", order: await orderDto(tx, current) };
  }

  const fulfilment = current.fulfilment as "pickup" | "delivery";
  const events = params.eventRows ?? await loadDeliveryEvents(tx, orderId);
  const delivery = mapLocalDelivery(current, events);
  const requestedExpected = expectedMarketplaceStatus(input.expectedStatus);
  const currentExpected = localStatusToMarketplace(current.status);
  if (!requestedExpected || requestedExpected !== currentExpected) {
    return { outcome: "conflict", applied: false, reason: "This order changed on another device. Refreshing the latest status.", order: await orderDto(tx, current) };
  }
  const advertised = allowedActions({ status: current.status as OrderStatus, fulfilment, delivery, fulfilmentChannel: channel }).includes(input.action);
  // CANCEL stays valid through preparation even though the card intentionally
  // stops advertising it once the kitchen is busy. The explicit cancel route
  // still has to work, and Marketplace applies the same rule.
  const explicitCancel = input.action === "CANCEL"
    && ["new", "accepted", "preparing", "ready"].includes(current.status)
    && !["DELIVERED", "FAILED", "CANCELLED", "UNVERIFIED"].includes(delivery.state);
  if (!advertised && !explicitCancel) {
    return { outcome: "conflict", applied: false, reason: "That action is no longer available for this order.", order: await orderDto(tx, current) };
  }
  const toStatus = nextKitchenStatus(input.action, current.status, fulfilment);
  const nextState: DeliveryState | null = nextDeliveryState(input.action, delivery.state, fulfilment);
  if (!toStatus || !nextState) {
    return { outcome: "conflict", applied: false, reason: "That delivery step is no longer available for this order.", order: await orderDto(tx, current) };
  }
  const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();
  const nextReference = input.action === "RECORD_BOOKING" ? input.reference ?? current.deliveryBookingReference : current.deliveryBookingReference;
  const nextUpdatedAt = nextState === delivery.state ? current.deliveryStateUpdatedAt : occurredAt;
  const nextPrepMinutes = input.action === "ACCEPT" && input.prepMinutes !== undefined ? input.prepMinutes : current.prepMinutes;
  const nextRejectionReason = input.action === "REJECT" ? input.reason ?? current.rejectionReason : current.rejectionReason;
  const reason = input.reason ?? actionEventReason(input.action);
  try {
    await tx.insert(deliveryEvents).values({
      businessId, orderId, action: input.action,
      fromState: delivery.state, toState: nextState,
      fromStatus: current.status, toStatus,
      reference: input.reference ?? null,
      actorId, source: params.source ?? "merchant-app",
      idempotencyKey: input.idempotencyKey, occurredAt, reason,
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return { outcome: "duplicate", applied: false, order: await orderDto(tx, current) };
  }

  const now = new Date();
  const updated: OrderRow = {
    ...current,
    status: toStatus,
    deliveryState: nextState,
    deliveryBookingReference: nextReference,
    deliveryStateUpdatedAt: nextUpdatedAt,
    prepMinutes: nextPrepMinutes,
    rejectionReason: nextRejectionReason,
    updatedAt: now,
  };
  await tx.update(orders).set({
    status: toStatus,
    deliveryState: nextState,
    deliveryBookingReference: nextReference,
    deliveryStateUpdatedAt: nextUpdatedAt,
    prepMinutes: nextPrepMinutes,
    rejectionReason: nextRejectionReason,
    updatedAt: now,
  }).where(eq(orders.id, orderId));
  await tx.update(businesses).set({ version: sql`${businesses.version} + 1`, updatedAt: now }).where(eq(businesses.id, businessId));
  await tx.insert(orderEvents).values({
    orderId, actorId, fromStatus: current.status, toStatus, reason,
  });
  // Reward settlement is part of the same order-state transaction. Paired
  // orders never reach this helper, so their rewards remain Marketplace-owned.
  const loyaltyEarned = toStatus === "completed" ? await creditLoyaltyCompletion(tx, updated) : 0;
  if (loyaltyEarned > 0) updated.loyaltyPointsEarned = loyaltyEarned;
  await settleReferralForOrder(tx, orderId, toStatus);
  return { outcome: "applied", applied: true, order: await orderDto(tx, updated), loyaltyEarned };
}

/** Apply an explicit action to an unpaired local order in its own transaction. */
export async function applyLocalOrderAction(params: Omit<LocalActionTxParams, "current" | "eventRows">): Promise<LocalActionResult> {
  const result = await db.transaction((tx) => applyLocalOrderActionInTx(tx, params));
  if (result.applied) {
    await notifyOrderState(params.orderId, {
      status: result.order.status,
      deliveryState: result.order.delivery?.state,
    });
    if ((result.loyaltyEarned ?? 0) > 0) {
      await recordOrderNotification({ orderId: params.orderId, kind: "loyalty_earned" });
    }
  }
  return result;
}

export async function loadLocalOrdersForDto(businessId: string, rows: OrderRow[]): Promise<Order[]> {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const [items, events] = await Promise.all([
    db.select().from(orderItems).where(inArray(orderItems.orderId, ids)),
    db.select().from(deliveryEvents).where(inArray(deliveryEvents.orderId, ids)).orderBy(asc(deliveryEvents.createdAt), asc(deliveryEvents.id)),
  ]);
  return rows.map((row) => mapLocalOrder(
    row,
    items.filter((item) => item.orderId === row.id),
    events.filter((event) => event.orderId === row.id),
  ));
}

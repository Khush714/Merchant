/**
 * Pure delivery workflow policy shared by paired and unpaired orders.
 *
 * This module deliberately has no server-only imports: the same rules are used
 * by the API, the UI and the Node test scripts. Accepting an order also starts
 * preparation, so there is no intermediate action in the current flow. A kitchen
 * status is never a delivery fact. Booking, pickup and delivery are separate
 * explicit actions.
 */

import type { Order, OrderStatus } from "./types.ts";

export const DELIVERY_STATES = [
  "NOT_STARTED", "BOOKING_RECORDED", "PICKED_UP", "DELIVERED",
  "FAILED", "CANCELLED", "UNVERIFIED", "NOT_APPLICABLE",
] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

export const FULFILMENT_CHANNELS = ["DIRECT", "MERCHANT_APP", "POS"] as const;
export type FulfilmentChannel = (typeof FULFILMENT_CHANNELS)[number];

export const DELIVERY_ACTIONS = [
  "ACCEPT", "START_PREPARING", "MARK_READY", "RECORD_BOOKING",
  "CONFIRM_PICKUP", "CONFIRM_DELIVERY", "COMPLETE_PICKUP", "REJECT", "CANCEL",
] as const;
export type DeliveryAction = (typeof DELIVERY_ACTIONS)[number];

export type DeliveryEvent = {
  id: string;
  action: DeliveryAction | "LEGACY_MIGRATED" | "PROVIDER_EVENT";
  fromState: DeliveryState | null;
  toState: DeliveryState;
  reference: string | null;
  occurredAt: string;
  actorId: string | null;
  source: string;
  idempotencyKey: string;
  reason: string;
};

export type OrderDelivery = {
  state: DeliveryState;
  reference: string | null;
  recordedAt: string | null;
  pickupConfirmedAt: string | null;
  deliveredAt: string | null;
  events: DeliveryEvent[];
};

const KITCHEN_STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "READY", "COMPLETED", "DELIVERED", "REJECTED", "CANCELLED"] as const;

const LOCAL_TO_MARKETPLACE: Record<Exclude<OrderStatus, "out_for_delivery">, string> = {
  new: "PLACED",
  accepted: "ACCEPTED",
  preparing: "PREPARING",
  ready: "READY",
  completed: "COMPLETED",
  rejected: "REJECTED",
  cancelled: "CANCELLED",
};

export function isDeliveryAction(value: unknown): value is DeliveryAction {
  return typeof value === "string" && (DELIVERY_ACTIONS as readonly string[]).includes(value);
}

/** Marketplace keeps these legacy status aliases for old clients; OUT_FOR_DELIVERY is deliberately absent. */
export function legacyNextStatusToAction(
  value: unknown,
  fulfilment: "pickup" | "delivery" = "pickup",
  currentStatus?: unknown,
): DeliveryAction | null {
  const status = typeof value === "string" ? value.toLowerCase() : value;
  const from = typeof currentStatus === "string" ? currentStatus.toLowerCase() : undefined;
  switch (status) {
    case "placed": return null;
    // A legacy client asking for ACCEPTED or PREPARING from a new order means
    // the combined accept action; only old ACCEPTED rows need a separate step.
    case "accepted": return !from || from === "placed" || from === "new" ? "ACCEPT" : null;
    case "preparing": return from === "placed" || from === "new" ? "ACCEPT" : "START_PREPARING";
    case "ready": return "MARK_READY";
    case "completed": return fulfilment === "delivery" ? "CONFIRM_DELIVERY" : "COMPLETE_PICKUP";
    case "rejected": return "REJECT";
    case "cancelled": return "CANCEL";
    default: return null;
  }
}

export function isDeliveryState(value: unknown): value is DeliveryState {
  return typeof value === "string" && (DELIVERY_STATES as readonly string[]).includes(value);
}

export function isMarketplaceKitchenStatus(value: unknown): value is (typeof KITCHEN_STATUSES)[number] {
  return typeof value === "string" && (KITCHEN_STATUSES as readonly string[]).includes(value);
}

/** Legacy local/POS `out_for_delivery` is display-only; it is never a new action precondition. */
export function localStatusToMarketplace(status: unknown): string | null {
  if (typeof status !== "string" || status === "out_for_delivery") return null;
  return LOCAL_TO_MARKETPLACE[status as Exclude<OrderStatus, "out_for_delivery">] ?? null;
}

export type ExpectedMarketplaceStatus =
  | { kind: "marketplace" | "local"; value: string }
  | { kind: "legacy" | "unknown"; value: null };

/**
 * Normalise an expected status supplied by an order-action client.
 *
 * Marketplace kitchen statuses and local statuses are both accepted; legacy
 * `OUT_FOR_DELIVERY` is reported separately so each caller can return its own
 * HTTP error or conflict instead of silently treating it as a fresh claim.
 */
export function normalizeExpectedMarketplaceStatus(value: unknown): ExpectedMarketplaceStatus {
  if (isLegacyDeliveryStatus(value)) return { kind: "legacy", value: null };
  if (isMarketplaceKitchenStatus(value)) return { kind: "marketplace", value };
  const local = localStatusToMarketplace(typeof value === "string" ? value.toLowerCase() : value);
  return local ? { kind: "local", value: local } : { kind: "unknown", value: null };
}

export function marketplaceStatusToLocal(status: unknown): OrderStatus | null {
  switch (status) {
    case "PLACED": return "new";
    case "ACCEPTED": return "accepted";
    case "PREPARING": return "preparing";
    case "READY": return "ready";
    // Legacy upstream rows are display-only. They keep their own status so no
    // fresh kitchen or delivery action can be inferred from them.
    case "OUT_FOR_DELIVERY": return "out_for_delivery";
    case "COMPLETED":
    case "DELIVERED": return "completed";
    case "REJECTED": return "rejected";
    case "CANCELLED": return "cancelled";
    default: return null;
  }
}

/** Legacy `out_for_delivery` is never a fresh delivery claim. */
export function isLegacyDeliveryStatus(value: unknown): boolean {
  return value === "OUT_FOR_DELIVERY" || value === "out_for_delivery";
}

export function isFulfilmentChannel(value: unknown): value is FulfilmentChannel {
  return typeof value === "string" && (FULFILMENT_CHANNELS as readonly string[]).includes(value);
}

export function emptyDelivery(): OrderDelivery {
  return { state: "NOT_STARTED", reference: null, recordedAt: null, pickupConfirmedAt: null, deliveredAt: null, events: [] };
}

/** Honest default for rows that predate explicit delivery facts. */
export function defaultDelivery(order: Pick<Order, "status" | "fulfilment">): OrderDelivery {
  if (order.fulfilment === "pickup") return { ...emptyDelivery(), state: "NOT_APPLICABLE" };
  // A kitchen `completed` status is not a delivery confirmation. Callers with an
  // explicit event/timestamp can promote this to DELIVERED; the default cannot.
  if (order.status === "completed" || order.status === "out_for_delivery") {
    return { ...emptyDelivery(), state: "UNVERIFIED" };
  }
  return emptyDelivery();
}

export function isTerminalKitchenStatus(status: string): boolean {
  return ["completed", "rejected", "cancelled"].includes(status);
}

export function isTerminalDeliveryState(state: DeliveryState): boolean {
  return ["DELIVERED", "FAILED", "CANCELLED", "UNVERIFIED", "NOT_APPLICABLE"].includes(state);
}

export function nextKitchenStatus(action: DeliveryAction, currentStatus: string, fulfilment: "pickup" | "delivery"): OrderStatus | null {
  const readyAction: DeliveryAction[] = ["RECORD_BOOKING", "CONFIRM_PICKUP"];
  if (action === "ACCEPT") return currentStatus === "new" ? "preparing" : null;
  // Internal alias for rows written before ACCEPT started preparation; the UI
  // never offers it, but old API clients can still reconcile an ACCEPTED row.
  if (action === "START_PREPARING") return currentStatus === "accepted" ? "preparing" : null;
  // An old ACCEPTED row skips the redundant preparation step and goes straight
  // to ready, matching the current accept → mark ready kitchen flow.
  if (action === "MARK_READY") return ["preparing", "accepted"].includes(currentStatus) ? "ready" : null;
  if (action === "COMPLETE_PICKUP") return fulfilment === "pickup" && currentStatus === "ready" ? "completed" : null;
  // A paired Marketplace row can still carry legacy OUT_FOR_DELIVERY after the
  // food has left the kitchen. Closing or cancelling it is allowed; nothing here
  // creates a new transition INTO OUT_FOR_DELIVERY.
  if (action === "CONFIRM_DELIVERY") return fulfilment === "delivery" && ["ready", "out_for_delivery"].includes(currentStatus) ? "completed" : null;
  if (readyAction.includes(action)) return fulfilment === "delivery" && currentStatus === "ready" ? "ready" : null;
  if (action === "REJECT") return currentStatus === "new" ? "rejected" : null;
  if (action === "CANCEL") return ["new", "accepted", "preparing", "ready", "out_for_delivery"].includes(currentStatus) ? "cancelled" : null;
  return null;
}

export function nextDeliveryState(action: DeliveryAction, currentState: DeliveryState, fulfilment: "pickup" | "delivery"): DeliveryState | null {
  if (fulfilment === "pickup") return "NOT_APPLICABLE";
  if (isTerminalDeliveryState(currentState)) return null;
  if (action === "RECORD_BOOKING") return currentState === "NOT_STARTED" ? "BOOKING_RECORDED" : null;
  if (action === "CONFIRM_PICKUP") return currentState === "BOOKING_RECORDED" ? "PICKED_UP" : null;
  if (action === "CONFIRM_DELIVERY") return currentState === "PICKED_UP" ? "DELIVERED" : null;
  if (action === "CANCEL") return ["BOOKING_RECORDED", "PICKED_UP"].includes(currentState) ? "CANCELLED" : currentState;
  return currentState;
}

/** Signed provider facts are verification, never an assignment claim. */
export function nextProviderDeliveryState(currentState: DeliveryState, type: string): DeliveryState | null {
  if (type === "assigned" || type === "out_for_delivery") return null;
  if (currentState === "NOT_APPLICABLE" || currentState === "CANCELLED" || currentState === "DELIVERED") return null;
  if (type === "picked_up") return currentState === "FAILED" ? "FAILED" : "PICKED_UP";
  // A bare delivery claim never invents a pickup. Require verified PICKED_UP first.
  if (type === "delivered") return currentState === "PICKED_UP" ? "DELIVERED" : null;
  if (type === "failed") return "FAILED";
  return null;
}

export type OrderActionContext = Pick<Order, "status" | "fulfilment"> & {
  delivery?: OrderDelivery;
  fulfilmentChannel?: FulfilmentChannel;
};

/**
 * Only a paired MERCHANT_APP row whose delivery facts put it in PICKED_UP is a
 * canonical "out for delivery" order. A local legacy row with the same status
 * stays UNVERIFIED and is never treated as a fresh pickup claim.
 */
export function isCanonicalPickedUp(order: OrderActionContext): boolean {
  return order.status === "out_for_delivery" && order.fulfilment === "delivery"
    && order.fulfilmentChannel === "MERCHANT_APP" && order.delivery?.state === "PICKED_UP";
}

/** The upstream precondition for closing or cancelling a canonical paired row. */
export function expectedStatusForAction(order: OrderActionContext, action: DeliveryAction): string | null {
  if (isCanonicalPickedUp(order) && (action === "CONFIRM_DELIVERY" || action === "CANCEL")) return "OUT_FOR_DELIVERY";
  return localStatusToMarketplace(order.status);
}

export function allowedActions(order: OrderActionContext): DeliveryAction[] {
  // POS orders are owned by the point-of-sale; local kitchen/delivery controls
  // are never offered, even if an upstream response claims otherwise.
  if (order.fulfilmentChannel === "POS") return [];
  // CANCEL is only offered on a canonical picked-up row when the paired parser
  // relays it from Marketplace; local/unverified legacy rows stay display-only.
  if (order.status === "out_for_delivery") return isCanonicalPickedUp(order) ? ["CONFIRM_DELIVERY"] : [];
  if (isTerminalKitchenStatus(order.status)) return [];
  const state = order.delivery?.state;
  // A completed/failed/cancelled/unverified delivery has no useful CANCEL action.
  if (state === "DELIVERED" || state === "FAILED" || state === "CANCELLED" || state === "UNVERIFIED") return [];
  if (order.status === "new") return ["ACCEPT", "REJECT", "CANCEL"];
  // Legacy ACCEPTED rows skip the redundant start step and continue at ready.
  if (order.status === "accepted") return ["MARK_READY", "CANCEL"];
  // Once preparation has started, kitchen work continues; details stay available but cancellation is not offered.
  if (order.status === "preparing") return ["MARK_READY"];
  if (order.status !== "ready") return [];
  if (order.fulfilment === "pickup") return ["COMPLETE_PICKUP", "CANCEL"];
  if (state === "NOT_STARTED" || state === undefined) return ["RECORD_BOOKING", "CANCEL"];
  if (state === "BOOKING_RECORDED") return ["CONFIRM_PICKUP", "CANCEL"];
  if (state === "PICKED_UP") return ["CONFIRM_DELIVERY", "CANCEL"];
  return [];
}

export function deliveryLabel(order: OrderActionContext): string | null {
  if (order.fulfilment === "pickup") return null;
  // Paired parsers promote OUT_FOR_DELIVERY to PICKED_UP; local legacy rows keep
  // UNVERIFIED. Never override an explicit delivery fact with a kitchen status.
  const state = order.delivery?.state ?? defaultDelivery(order).state;
  switch (state) {
    case "BOOKING_RECORDED": return "Rapido booked · awaiting pickup";
    case "PICKED_UP": return "Picked up · on the way";
    case "DELIVERED": return "Delivered";
    case "UNVERIFIED": return "Delivery status unavailable";
    case "FAILED": return "Delivery failed";
    case "CANCELLED": return "Delivery cancelled";
    default: return null;
  }
}

/** Kitchen event copy is factual; delivery progress is recorded only by delivery events. */
export function actionEventReason(action: DeliveryAction): string {
  switch (action) {
    case "ACCEPT": return "Order accepted and preparation started by merchant";
    case "START_PREPARING": return "Preparation started by merchant";
    case "MARK_READY": return "Order marked ready by merchant";
    case "RECORD_BOOKING": return "Delivery booking recorded by merchant";
    case "CONFIRM_PICKUP": return "Delivery pickup confirmed by merchant";
    case "CONFIRM_DELIVERY": return "Delivery confirmed by merchant";
    case "COMPLETE_PICKUP": return "Counter collection confirmed by merchant";
    case "REJECT": return "Order rejected by merchant";
    case "CANCEL": return "Order cancelled by merchant";
  }
}

/** A stable per-user-action key must be generated once and resent on retry. */
export function newIdempotencyKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `idk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

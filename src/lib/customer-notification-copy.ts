/**
 * Pure, shared rules for the browser-scoped customer notification inbox.
 * No database or server imports here so the browser and the tests can use the same rules.
 */

export type CustomerNotificationKind = "order_placed" | "order_status" | "delivery" | "payment" | "feedback_reply";

/** High-entropy, URL-safe anonymous inbox token. Only its SHA-256 hash is stored server-side. */
export const INBOX_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export function isInboxToken(value: unknown): value is string {
  return typeof value === "string" && INBOX_TOKEN_PATTERN.test(value);
}

/** Two UUIDs give 64 hex characters of browser-side entropy. */
export function newInboxToken(): string {
  return crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
}

export type NotificationCopy = { title: string; body: string };

const STATUS_COPY: Record<string, NotificationCopy> = {
  new: { title: "Order received", body: "Your order is with the kitchen." },
  accepted: { title: "Order accepted", body: "The kitchen has accepted your order." },
  preparing: { title: "Preparing your food", body: "Your order is being prepared now." },
  ready: { title: "Your order is ready", body: "The kitchen has finished preparing your order." },
  out_for_delivery: { title: "Out for delivery", body: "Your order is on its way." },
  completed: { title: "Order completed", body: "Thanks for ordering. Enjoy your food!" },
  cancelled: { title: "Order cancelled", body: "Your order was cancelled. Check your order for details." },
  rejected: { title: "Order couldn't be accepted", body: "The kitchen couldn't accept this order. Check your order for details." },
};

const DELIVERY_COPY: Record<string, NotificationCopy> = {
  NOT_STARTED: { title: "Delivery not started", body: "No delivery has been booked for this order yet." },
  BOOKING_RECORDED: { title: "Delivery booking recorded", body: "A delivery has been booked for your order." },
  PICKED_UP: { title: "Order collected", body: "Your order has been picked up for delivery." },
  DELIVERED: { title: "Delivery confirmed", body: "Your order has been delivered. Enjoy!" },
  UNVERIFIED: { title: "Delivery status unavailable", body: "We couldn't verify the latest delivery update. Please check with the kitchen." },
};

const PAYMENT_COPY: Record<string, NotificationCopy> = {
  paid: { title: "Payment confirmed", body: "We've received your payment." },
  authorized: { title: "Payment authorised", body: "Your payment has been authorised." },
  failed: { title: "Payment failed", body: "We couldn't confirm your payment. You can retry from your order." },
  refunded: { title: "Refund recorded", body: "A refund has been recorded for your order." },
};

export function notificationCopy(kind: CustomerNotificationKind, detail = ""): NotificationCopy {
  if (kind === "order_placed") return { title: "Order placed", body: "We've sent your order to the kitchen." };
  if (kind === "feedback_reply") return { title: "The kitchen replied", body: "The kitchen replied to your review. Open your order to read it." };
  if (kind === "order_status") return STATUS_COPY[detail] ?? { title: "Order update", body: `Your order is now ${detail.replaceAll("_", " ")}.` };
  if (kind === "delivery") return DELIVERY_COPY[detail] ?? { title: "Delivery update", body: `Delivery status: ${detail.replaceAll("_", " ")}.` };
  return PAYMENT_COPY[detail] ?? { title: "Payment update", body: `Payment status: ${detail.replaceAll("_", " ")}.` };
}

/**
 * Stable per-order key. Replayed webhooks and repeated status writes collapse into
 * one notification per kind/detail without needing a distributed lock.
 */
export function notificationDedupeKey(orderId: string, kind: CustomerNotificationKind, detail = ""): string {
  return `${orderId}:${kind}:${detail || "default"}`;
}

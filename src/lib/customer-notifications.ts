import "server-only";

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { customerNotifications, orders } from "@/db/schema";
import {
  notificationCopy, notificationDedupeKey, type CustomerNotificationKind,
} from "@/lib/customer-notification-copy";
import { logError } from "@/lib/telemetry";
import { isUuid } from "./validation/primitives.ts";


/**
 * Best-effort customer notification. Notification delivery must never fail an
 * order, payment or review write, so failures are logged and swallowed.
 * Orders without a device inbox token (paired or pre-feature) are skipped.
 */
export async function recordOrderNotification(input: {
  orderId: string;
  kind: CustomerNotificationKind;
  detail?: string;
}): Promise<void> {
  const { orderId, kind, detail = "" } = input;
  if (!isUuid(orderId)) return;
  try {
    const [order] = await db.select({
      id: orders.id, businessId: orders.businessId, inboxHash: orders.customerInboxHash,
    }).from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order?.inboxHash) return;
    const copy = notificationCopy(kind, detail);
    await db.insert(customerNotifications).values({
      businessId: order.businessId,
      orderId: order.id,
      inboxHash: order.inboxHash,
      kind,
      title: copy.title,
      body: copy.body,
      dedupeKey: notificationDedupeKey(order.id, kind, detail),
    }).onConflictDoNothing();
  } catch (error) {
    logError("customer_notification.record_failed", error, { orderId, kind });
  }
}

/** Convenience hook for writers that know the resulting order facts. */
export async function notifyOrderState(orderId: string, state: {
  status?: string;
  deliveryState?: string;
  paymentStatus?: string;
}): Promise<void> {
  const writes: Promise<void>[] = [];
  if (state.status) writes.push(recordOrderNotification({ orderId, kind: "order_status", detail: state.status }));
  if (state.deliveryState && state.deliveryState !== "NOT_STARTED") {
    writes.push(recordOrderNotification({ orderId, kind: "delivery", detail: state.deliveryState }));
  }
  if (state.paymentStatus && state.paymentStatus !== "unpaid") {
    writes.push(recordOrderNotification({ orderId, kind: "payment", detail: state.paymentStatus }));
  }
  await Promise.all(writes);
}

export type CustomerNotificationDto = {
  id: string;
  orderId: string;
  orderNumber: number;
  kind: string;
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
};

/** A token-scoped inbox: only rows for this browser's hashed token are returned. */
export async function listCustomerNotifications(inboxHash: string, limit = 50): Promise<{
  notifications: CustomerNotificationDto[];
  unreadCount: number;
}> {
  const [rows, [unread]] = await Promise.all([
    db.select({
      id: customerNotifications.id,
      orderId: customerNotifications.orderId,
      orderNumber: orders.orderNumber,
      kind: customerNotifications.kind,
      title: customerNotifications.title,
      body: customerNotifications.body,
      readAt: customerNotifications.readAt,
      createdAt: customerNotifications.createdAt,
    }).from(customerNotifications)
      .innerJoin(orders, eq(customerNotifications.orderId, orders.id))
      .where(eq(customerNotifications.inboxHash, inboxHash))
      .orderBy(desc(customerNotifications.createdAt), desc(customerNotifications.id))
      .limit(limit),
    db.select({ count: sql<number>`count(*)::int` }).from(customerNotifications)
      .where(and(eq(customerNotifications.inboxHash, inboxHash), isNull(customerNotifications.readAt))),
  ]);
  return {
    notifications: rows.map((row) => ({
      ...row,
      readAt: row.readAt ? row.readAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    })),
    unreadCount: unread?.count ?? 0,
  };
}

/** Mark one, several, or every unread notification in this token-scoped inbox as read. */
export async function markCustomerNotificationsRead(inboxHash: string, ids: string[] | "all"): Promise<number> {
  const conditions = [eq(customerNotifications.inboxHash, inboxHash), isNull(customerNotifications.readAt)];
  if (ids !== "all") {
    const validIds = ids.filter((id) => isUuid(id));
    if (!validIds.length) return 0;
    conditions.push(inArray(customerNotifications.id, validIds));
  }
  const updated = await db.update(customerNotifications)
    .set({ readAt: new Date() })
    .where(and(...conditions))
    .returning({ id: customerNotifications.id });
  return updated.length;
}

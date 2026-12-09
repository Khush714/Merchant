import "server-only";

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { businesses, customerNotifications, orders } from "@/db/schema";
import {
  notificationCopy, notificationDedupeKey, orderStatusNotificationDetail, type CustomerNotificationKind,
} from "@/lib/customer-notification-copy";
import { sendOrderStatusEmail } from "@/lib/email";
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
      id: orders.id,
      orderNumber: orders.orderNumber,
      businessId: orders.businessId,
      businessName: businesses.name,
      inboxHash: orders.customerInboxHash,
      customerEmail: orders.customerEmail,
    }).from(orders)
      .innerJoin(businesses, eq(orders.businessId, businesses.id))
      .where(eq(orders.id, orderId)).limit(1);
    if (!order) return;
    const copy = notificationCopy(kind, detail);
    if (order.inboxHash) {
      await db.insert(customerNotifications).values({
        businessId: order.businessId,
        orderId: order.id,
        inboxHash: order.inboxHash,
        kind,
        title: copy.title,
        body: copy.body,
        dedupeKey: notificationDedupeKey(order.id, kind, detail),
      }).onConflictDoNothing();
    }
    if (order.customerEmail) {
      await sendOrderStatusEmail({
        to: order.customerEmail,
        orderNumber: order.orderNumber,
        businessName: order.businessName,
        title: copy.title,
        body: copy.body,
      }).catch((error) => logError("customer_notification.email_failed", error, { orderId, kind, detail }));
    }
  } catch (error) {
    // Include the copy detail so a signed auto-resolution replay can recreate the
    // exact dedupe key instead of inserting a generic "default" notification.
    logError("customer_notification.record_failed", error, { orderId, kind, detail });
  }
}

/** Convenience hook for writers that know the resulting order facts. */
export async function notifyOrderState(orderId: string, state: {
  status?: string;
  deliveryState?: string;
  paymentStatus?: string;
}): Promise<void> {
  const writes: Promise<void>[] = [];
  // A legacy out_for_delivery status is not a verified pickup. The delivery fact,
  // when present, publishes the accurate copy; otherwise say nothing rather than
  // inventing an "on the way" claim from the status alone.
  const statusDetail = orderStatusNotificationDetail(state.status);
  if (statusDetail) writes.push(recordOrderNotification({ orderId, kind: "order_status", detail: statusDetail }));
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

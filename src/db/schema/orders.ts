import { doublePrecision, index, integer, pgTable, serial, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { businesses } from "./business.ts";
import { menuItems, offers } from "./catalog.ts";
import { users } from "./identity.ts";

export const orders = pgTable("orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderNumber: serial("order_number").notNull().unique(),
  businessId: uuid("business_id").notNull().references(() => businesses.id),
  customerName: text("customer_name").notNull().default("Guest"),
  customerNote: text("customer_note").notNull().default(""),
  total: integer("total").notNull(),
  offerId: uuid("offer_id").references(() => offers.id),
  offerCode: text("offer_code").notNull().default(""),
  discount: integer("discount").notNull().default(0),
  /** Points spent and the resulting paise discount are recalculated by the server at checkout. */
  loyaltyPointsSpent: integer("loyalty_points_spent").notNull().default(0),
  loyaltyDiscount: integer("loyalty_discount").notNull().default(0),
  loyaltyPointsEarned: integer("loyalty_points_earned").notNull().default(0),
  status: text("status").notNull().default("new"),
  fulfilment: text("fulfilment").notNull().default("pickup"),
  deliveryAddress: text("delivery_address").notNull().default(""),
  customerPhone: text("customer_phone"),
  deliveryLatitude: doublePrecision("delivery_latitude"),
  deliveryLongitude: doublePrecision("delivery_longitude"),
  paymentStatus: text("payment_status").notNull().default("unpaid"),
  paymentMethod: text("payment_method").notNull().default("cash"),
  /** Provider-sourced verification from signed webhooks; blank until an event arrives. */
  courierStatus: text("courier_status").notNull().default(""),
  courierTrackingId: text("courier_tracking_id").notNull().default(""),
  courierUpdatedAt: timestamp("courier_updated_at", { withTimezone: true }),
  /** Explicit delivery facts. Kitchen status alone never implies booking, pickup or delivery. */
  deliveryState: text("delivery_state").notNull().default("NOT_STARTED"),
  deliveryBookingReference: text("delivery_booking_reference"),
  deliveryStateUpdatedAt: timestamp("delivery_state_updated_at", { withTimezone: true }),
  paymentReference: text("payment_reference").notNull().default(""),
  paymentUpdatedAt: timestamp("payment_updated_at", { withTimezone: true }),
  prepMinutes: integer("prep_minutes"),
  rejectionReason: text("rejection_reason").notNull().default(""),
  /** Customer feedback comes from the first-party marketplace; paired listings keep it in Marketplace. */
  rating: integer("rating"),
  review: text("review").notNull().default(""),
  feedbackAt: timestamp("feedback_at", { withTimezone: true }),
  merchantResponse: text("merchant_response").notNull().default(""),
  merchantRespondedAt: timestamp("merchant_responded_at", { withTimezone: true }),
  /** SHA-256 of the browser's anonymous inbox token; null for paired/legacy orders. */
  customerInboxHash: text("customer_inbox_hash"),
  /** Verified marketplace customer email, when the customer signed in and opted in to email updates. */
  customerEmail: text("customer_email"),
  /** Invite attribution only; the FK to referral_invites is declared in the migration to avoid a schema import cycle. */
  referralInviteId: uuid("referral_invite_id"),
  idempotencyHash: text("idempotency_hash").notNull(),
  requestHash: text("request_hash").notNull(),
  commission: integer("commission"),
  refund: integer("refund"),
  adjustment: integer("adjustment"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("orders_business_status_idx").on(table.businessId, table.status, table.createdAt),
  index("orders_business_feedback_idx").on(table.businessId, table.feedbackAt),
  index("orders_business_updated_idx").on(table.businessId, table.updatedAt),
  uniqueIndex("orders_business_idempotency_idx").on(table.businessId, table.idempotencyHash),
  index("orders_business_referral_idx").on(table.businessId, table.referralInviteId),
]);

export const orderItems = pgTable("order_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: uuid("order_id").notNull().references(() => orders.id),
  menuItemId: uuid("menu_item_id").references(() => menuItems.id),
  name: text("name").notNull(),
  quantity: integer("quantity").notNull(),
  unitPrice: integer("unit_price").notNull(),
}, (table) => [index("order_items_order_idx").on(table.orderId)]);

export const orderEvents = pgTable("order_events", {
  id: serial("id").primaryKey(),
  orderId: uuid("order_id").notNull().references(() => orders.id),
  actorId: uuid("actor_id").references(() => users.id),
  fromStatus: text("from_status").notNull(),
  toStatus: text("to_status").notNull(),
  reason: text("reason").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("order_events_order_idx").on(table.orderId)]);

/** Customer-facing inbox. Rows are addressed by a hashed, browser-held token, never a customer identity. */
export const customerNotifications = pgTable("customer_notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  inboxHash: text("inbox_hash").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  dedupeKey: text("dedupe_key").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("customer_notifications_dedupe_idx").on(table.inboxHash, table.dedupeKey),
  index("customer_notifications_inbox_created_idx").on(table.inboxHash, table.createdAt),
]);

/** Append-only, idempotent audit of the merchant's explicit delivery facts. */
export const deliveryEvents = pgTable("delivery_events", {
  id: serial("id").primaryKey(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  action: text("action").notNull(),
  fromState: text("from_state"),
  toState: text("to_state").notNull(),
  fromStatus: text("from_status").notNull(),
  toStatus: text("to_status").notNull(),
  reference: text("reference"),
  actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
  source: text("source").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  reason: text("reason").notNull().default(""),
}, (table) => [
  uniqueIndex("delivery_events_order_idempotency_idx").on(table.orderId, table.idempotencyKey),
  index("delivery_events_business_created_idx").on(table.businessId, table.createdAt),
  index("delivery_events_order_created_idx").on(table.orderId, table.createdAt),
]);

/** Durable, idempotent log of signed courier/payment events. Event ids dedupe provider retries. */
export const providerEvents = pgTable("provider_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  orderId: uuid("order_id").references(() => orders.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  eventId: text("event_id").notNull(),
  eventType: text("event_type").notNull(),
  outcome: text("outcome").notNull().default("applied"),
  reason: text("reason").notNull().default(""),
  payloadHash: text("payload_hash").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** Set for payment events so the attempt ledger and the event trail stay linked. */
  paymentAttemptId: uuid("payment_attempt_id"),
  amountPaise: integer("amount_paise"),
  failureCode: text("failure_code").notNull().default(""),
  failureMessage: text("failure_message").notNull().default(""),
}, (table) => [
  uniqueIndex("provider_events_provider_event_idx").on(table.provider, table.eventId),
  index("provider_events_business_idx").on(table.businessId, table.createdAt),
  index("provider_events_order_idx").on(table.orderId),
  index("provider_events_attempt_idx").on(table.paymentAttemptId),
]);

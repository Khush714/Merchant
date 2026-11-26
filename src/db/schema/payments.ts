import { index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { businesses } from "./business.ts";
import { users } from "./identity.ts";
import { orders } from "./orders.ts";

/**
 * One local/unpaired payment attempt per order and provider reference. Paired outlets never
 * create rows here: Marketplace owns their payment state. Money is always integer paise.
 */
export const paymentAttempts = pgTable("payment_attempts", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  provider: text("provider").notNull().default("savour"),
  providerReference: text("provider_reference").notNull().default(""),
  amountPaise: integer("amount_paise").notNull().default(0),
  currency: text("currency").notNull().default("INR"),
  status: text("status").notNull().default("created"),
  failureCode: text("failure_code").notNull().default(""),
  failureMessage: text("failure_message").notNull().default(""),
  firstEventId: text("first_event_id").notNull().default(""),
  lastEventId: text("last_event_id").notNull().default(""),
  lastEventAt: timestamp("last_event_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("payment_attempts_order_reference_idx").on(table.businessId, table.orderId, table.providerReference),
  index("payment_attempts_business_created_idx").on(table.businessId, table.createdAt),
  index("payment_attempts_business_status_idx").on(table.businessId, table.status, table.createdAt),
]);

/** Refund requests and their provider-confirmed outcome. Amounts are integer paise. */
export const refunds = pgTable("refunds", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  paymentAttemptId: uuid("payment_attempt_id").references(() => paymentAttempts.id, { onDelete: "set null" }),
  amountPaise: integer("amount_paise").notNull(),
  reason: text("reason").notNull().default(""),
  status: text("status").notNull().default("requested"),
  providerRefundId: text("provider_refund_id").notNull().default(""),
  requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
  reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
  note: text("note").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  settledAt: timestamp("settled_at", { withTimezone: true }),
}, (table) => [
  index("refunds_business_created_idx").on(table.businessId, table.createdAt),
  index("refunds_order_idx").on(table.orderId),
  uniqueIndex("refunds_provider_idx").on(table.businessId, table.providerRefundId),
]);

/** A cancellation is a deliberate order-level decision, optionally linked to a refund. */
export const cancellations = pgTable("cancellations", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  refundId: uuid("refund_id").references(() => refunds.id, { onDelete: "set null" }),
  reason: text("reason").notNull().default(""),
  actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("cancellations_order_idx").on(table.businessId, table.orderId)]);

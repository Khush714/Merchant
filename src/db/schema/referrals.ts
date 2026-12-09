import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { businesses } from "./business.ts";
import { offers } from "./catalog.ts";
import { orders } from "./orders.ts";

/** Hashed invite tokens for the bundled storefront; the raw token is never persisted. */
export const referralInvites = pgTable("referral_invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  inviterInboxHash: text("inviter_inbox_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("referral_invites_code_hash_idx").on(table.codeHash),
  uniqueIndex("referral_invites_active_inviter_idx").on(table.businessId, table.inviterInboxHash)
    .where(sql`revoked_at is null`),
  index("referral_invites_business_created_idx").on(table.businessId, table.createdAt),
]);

/** One pending conversion per referred browser/outlet; only a completed order earns. */
export const referralConversions = pgTable("referral_conversions", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  inviteId: uuid("invite_id").notNull().references(() => referralInvites.id, { onDelete: "cascade" }),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  inviterInboxHash: text("inviter_inbox_hash").notNull(),
  referredInboxHash: text("referred_inbox_hash").notNull(),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("referral_conversions_order_idx").on(table.orderId),
  uniqueIndex("referral_conversions_friend_active_idx").on(table.businessId, table.referredInboxHash)
    .where(sql`status <> 'void'`),
  index("referral_conversions_business_status_idx").on(table.businessId, table.status, table.createdAt),
  index("referral_conversions_invite_idx").on(table.inviteId),
]);

/** Reward entitlements mirrored from a normal, single-use `offers` row. */
export const referralRewards = pgTable("referral_rewards", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  conversionId: uuid("conversion_id").notNull().references(() => referralConversions.id, { onDelete: "cascade" }),
  offerId: uuid("offer_id").notNull().references(() => offers.id, { onDelete: "cascade" }),
  inviterInboxHash: text("inviter_inbox_hash").notNull(),
  code: text("code").notNull(),
  amountPaise: integer("amount_paise").notNull(),
  minOrderPaise: integer("min_order_paise").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("active"),
  redeemedOrderId: uuid("redeemed_order_id").references(() => orders.id, { onDelete: "set null" }),
  redeemedAt: timestamp("redeemed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("referral_rewards_conversion_idx").on(table.conversionId),
  uniqueIndex("referral_rewards_offer_idx").on(table.offerId),
  index("referral_rewards_inbox_created_idx").on(table.inviterInboxHash, table.createdAt),
  index("referral_rewards_business_status_idx").on(table.businessId, table.status),
]);

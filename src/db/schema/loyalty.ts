import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { businesses } from "./business.ts";
import { orders } from "./orders.ts";

/** Per-outlet rewards configuration. Missing row means the disabled default program. */
export const loyaltyPrograms = pgTable("loyalty_programs", {
  businessId: uuid("business_id").primaryKey().references(() => businesses.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  earnPaisePerPoint: integer("earn_paise_per_point").notNull().default(10_000),
  redeemPaisePerPoint: integer("redeem_paise_per_point").notNull().default(100),
  minRedeemPoints: integer("min_redeem_points").notNull().default(10),
  maxRedeemPaise: integer("max_redeem_paise").notNull().default(20_000),
  maxRedeemPercent: integer("max_redeem_percent").notNull().default(50),
  maxEarnPerOrder: integer("max_earn_per_order").notNull().default(200),
  dailyEarnCap: integer("daily_earn_cap").notNull().default(1_000),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One anonymous, browser-scoped member per outlet. Only the token hash is stored. */
export const loyaltyAccounts = pgTable("loyalty_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  memberHash: text("member_hash").notNull(),
  balance: integer("balance").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("loyalty_accounts_member_idx").on(table.businessId, table.memberHash),
  index("loyalty_accounts_business_idx").on(table.businessId),
]);

/** Append-only points history. Unique dedupe keys make earns and redemptions replay-safe. */
export const loyaltyLedgerEntries = pgTable("loyalty_ledger_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").notNull().references(() => loyaltyAccounts.id, { onDelete: "cascade" }),
  orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
  kind: text("kind").notNull(),
  points: integer("points").notNull(),
  balanceAfter: integer("balance_after").notNull(),
  dedupeKey: text("dedupe_key").notNull(),
  detail: text("detail").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("loyalty_ledger_dedupe_idx").on(table.businessId, table.dedupeKey),
  index("loyalty_ledger_account_created_idx").on(table.accountId, table.createdAt),
  index("loyalty_ledger_business_kind_idx").on(table.businessId, table.kind, table.createdAt),
]);

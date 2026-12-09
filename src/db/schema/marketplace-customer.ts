import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Marketplace customer identity. Separate from merchant `users`; verified by email OTP. */
export const marketplaceCustomers = pgTable("marketplace_customers", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Browser session for a signed-in marketplace customer. Raw token never stored. */
export const marketplaceCustomerSessions = pgTable("marketplace_customer_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  customerId: uuid("customer_id").notNull().references(() => marketplaceCustomers.id, { onDelete: "cascade" }),
  /** Browser inbox token hash at sign-in; used to merge anonymous inbox activity. */
  inboxHash: text("inbox_hash").notNull().default(""),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("marketplace_customer_sessions_customer_idx").on(table.customerId),
  index("marketplace_customer_sessions_expires_idx").on(table.expiresAt),
]);

/** Hashed, expiring, single-use OTPs for marketplace customer sign-in. */
export const marketplaceCustomerOtpTokens = pgTable("marketplace_customer_otp_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  email: text("email").notNull(),
  purpose: text("purpose").notNull().default("sign_in"),
  attempts: text("attempts").notNull().default("0"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
}, (table) => [
  index("marketplace_customer_otp_email_purpose_idx").on(table.email, table.purpose),
  index("marketplace_customer_otp_expires_idx").on(table.expiresAt),
]);

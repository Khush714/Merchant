import { index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { businesses } from "./business.ts";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** Outlet selected for this browser session; NULL means resolve the account's first available outlet. */
  activeBusinessId: uuid("active_business_id").references(() => businesses.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("sessions_user_idx").on(table.userId)]);

/** Hashed, expiring, single-use links for email verification and password reset. Raw tokens are never stored. */
export const accountTokens = pgTable("account_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  purpose: text("purpose").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
}, (table) => [index("account_tokens_user_purpose_idx").on(table.userId, table.purpose)]);

/**
 * Append-only security audit trail. Actors, emails, IPs and user agents are stored as hashes so the
 * table can be retained for investigations without becoming a second copy of personal data. No
 * application path updates or deletes these rows; pruning is a separate retention job.
 */
export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  event: text("event").notNull(),
  outcome: text("outcome").notNull(),
  requestId: text("request_id"),
  actorUserId: uuid("actor_user_id"),
  actorEmailHash: text("actor_email_hash"),
  businessId: uuid("business_id"),
  ipHash: text("ip_hash"),
  userAgentHash: text("user_agent_hash"),
  detail: jsonb("detail").$type<Record<string, string | number | boolean | null>>().notNull().default({}),
}, (table) => [
  index("audit_logs_created_at_idx").on(table.createdAt),
  index("audit_logs_event_created_at_idx").on(table.event, table.createdAt),
]);

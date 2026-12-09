import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/**
 * Deduplicated incident state for the signed auto-remediation webhook. Only safe,
 * allowlisted playbooks write here; unknown events are ignored before persistence.
 * The row is an audit of attempts and outcomes, never a queue of arbitrary work.
 */
export const autoResolutionIncidents = pgTable("auto_resolution_incidents", {
  id: uuid("id").primaryKey().defaultRandom(),
  fingerprint: text("fingerprint").notNull(),
  event: text("event").notNull(),
  playbook: text("playbook").notNull(),
  status: text("status").notNull().default("open"),
  attempts: integer("attempts").notNull().default(0),
  lastOutcome: text("last_outcome").notNull().default(""),
  // Intentionally not FKs: an incident is an audit of a past log event and must
  // survive deletion of the business/order it described.
  businessId: uuid("business_id"),
  orderId: uuid("order_id"),
  requestId: text("request_id"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }),
  detail: jsonb("detail").$type<Record<string, string | number | boolean | null>>().notNull().default({}),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("auto_resolution_incidents_status_next_idx").on(table.status, table.nextAttemptAt),
  index("auto_resolution_incidents_event_created_idx").on(table.event, table.createdAt),
  uniqueIndex("auto_resolution_incidents_fingerprint_idx").on(table.fingerprint),
]);

// Durable background jobs for Savour Rider dispatch and ready handshakes.
// Delivery payloads are server-only and must never be exposed through client queries.
export const savourRiderJobs = pgTable("savour_rider_jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  dedupeKey: text("dedupe_key").notNull(),
  orderId: text("order_id").notNull(),
  businessId: uuid("business_id").notNull(),
  action: text("action").notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(8),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  lastError: text("last_error"),
  marketplaceMarkerStatus: text("marketplace_marker_status").notNull().default("not_required"),
  marketplaceMarkerAttempts: integer("marketplace_marker_attempts").notNull().default(0),
  marketplaceMarkerMaxAttempts: integer("marketplace_marker_max_attempts").notNull().default(8),
  marketplaceMarkerNextAttemptAt: timestamp("marketplace_marker_next_attempt_at", { withTimezone: true }),
  marketplaceMarkerLastError: text("marketplace_marker_last_error"),
  marketplaceDeliveryTaskId: text("marketplace_delivery_task_id"),
  marketplaceMarkerLockedAt: timestamp("marketplace_marker_locked_at", { withTimezone: true }),
  marketplaceMarkerLockedBy: text("marketplace_marker_locked_by"),
  marketplaceMarkerCompletedAt: timestamp("marketplace_marker_completed_at", { withTimezone: true }),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  lockedBy: text("locked_by"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("savour_rider_jobs_dedupe_unique").on(table.dedupeKey),
  index("savour_rider_jobs_status_next_idx").on(table.status, table.nextAttemptAt),
  index("savour_rider_jobs_order_created_idx").on(table.orderId, table.createdAt),
]);


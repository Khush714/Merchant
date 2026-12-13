import { boolean, doublePrecision, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { MenuImportApplyResponse, MenuImportPayload, MenuImportSummary } from "@/lib/menu-import-core";
import type { DayPart, DeliveryZone, WeeklyDayHours } from "@/lib/service-config";
import type { SettlementLineSnapshot } from "@/lib/types";
import { DEFAULT_DELIVERY_RADIUS_METERS } from "@/lib/service-config";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A one-to-one link to the canonical Marketplace restaurant. The access token is encrypted at rest. */
export const businessMarketplaceLinks = pgTable("business_marketplace_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().unique().references(() => businesses.id, { onDelete: "cascade" }),
  marketplaceRestaurantId: integer("marketplace_restaurant_id").notNull(),
  marketplaceRestaurantName: text("marketplace_restaurant_name").notNull(),
  marketplaceRestaurantSlug: text("marketplace_restaurant_slug").notNull(),
  accessTokenEncrypted: text("access_token_encrypted").notNull(),
  settlementSyncAttemptedAt: timestamp("settlement_sync_attempted_at", { withTimezone: true }),
  settlementsSyncedAt: timestamp("settlements_synced_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  uniqueMarketplaceRestaurant: uniqueIndex("unique_marketplace_restaurant_idx").on(table.marketplaceRestaurantId),
}));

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

export const businesses = pgTable("businesses", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id),
  type: text("type").notNull().default("restaurant"),
  name: text("name").notNull().default(""),
  ownerName: text("owner_name").notNull().default(""),
  phone: text("phone").notNull().default(""),
  address: text("address").notNull().default(""),
  category: text("category").notNull().default(""),
  registrationDetails: text("registration_details").notNull().default(""),
  approvalStatus: text("approval_status").notNull().default("draft"),
  isOpen: boolean("is_open").notNull().default(false),
  pickupEnabled: boolean("pickup_enabled").notNull().default(true),
  deliveryEnabled: boolean("delivery_enabled").notNull().default(false),
  hoursEnabled: boolean("hours_enabled").notNull().default(false),
  opensAt: text("opens_at").notNull().default("09:00"),
  closesAt: text("closes_at").notNull().default("22:00"),
  /** Overlays on `isOpen`; a timed closure expires on its own and leave days use IST dates. */
  closureReason: text("closure_reason").notNull().default(""),
  closureUntil: timestamp("closure_until", { withTimezone: true }),
  scheduledLeaves: jsonb("scheduled_leaves").$type<{ date: string; reason: string }[]>().notNull().default([]),
  /** Map pin and default delivery circle; map tiles are rendered client-side, no provider key is stored. */
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  deliveryRadiusMeters: integer("delivery_radius_meters").notNull().default(DEFAULT_DELIVERY_RADIUS_METERS),
  /** Extra named circles for areas outside the default radius. */
  deliveryZones: jsonb("delivery_zones").$type<DeliveryZone[]>().notNull().default([]),
  /** All seven weekdays when configured; empty keeps the legacy single daily window. */
  weeklyHours: jsonb("weekly_hours").$type<WeeklyDayHours[]>().notNull().default([]),
  /** Active time-window menus; an empty item list means the full menu. */
  dayParts: jsonb("day_parts").$type<DayPart[]>().notNull().default([]),
  /** Optimistic guard for full menu replacements. Paired outlets take this from Marketplace. */
  menuRevision: integer("menu_revision").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("businesses_public_idx").on(table.approvalStatus, table.isOpen),
  index("businesses_owner_idx").on(table.ownerId),
]);

/** Non-owner team members. Removal is a soft delete so history and re-invites stay simple. */
export const staffMembers = pgTable("staff_members", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("server"),
  status: text("status").notNull().default("active"),
  invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("staff_business_user_idx").on(table.businessId, table.userId),
  index("staff_user_idx").on(table.userId),
]);

export const menuItems = pgTable("menu_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id),
  /** Stable key supplied by a full menu import. Legacy rows are backfilled with their id. */
  externalId: text("external_id"),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  price: integer("price").notNull(),
  category: text("category").notNull().default("Other"),
  imageUrl: text("image_url").notNull().default(""),
  dietary: text("dietary").notNull().default("unspecified"),
  available: boolean("available").notNull().default(true),
  /** Null = untracked; zero = sold out. Paired listings ignore this local copy. */
  stockQuantity: integer("stock_quantity"),
  archived: boolean("archived").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("menu_business_idx").on(table.businessId, table.archived),
  uniqueIndex("menu_items_business_external_id_idx").on(table.businessId, table.externalId),
]);

/** Local/demo modifier groups. Paired listings use the Marketplace copies instead. */
export const menuModifierGroups = pgTable("menu_modifier_groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  externalId: text("external_id"),
  name: text("name").notNull(),
  minSelect: integer("min_select").notNull().default(0),
  maxSelect: integer("max_select").notNull().default(1),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("menu_mod_groups_business_idx").on(table.businessId),
  uniqueIndex("menu_mod_groups_business_external_id_idx").on(table.businessId, table.externalId),
]);

export const menuModifierOptions = pgTable("menu_modifier_options", {
  id: uuid("id").primaryKey().defaultRandom(),
  groupId: uuid("group_id").notNull().references(() => menuModifierGroups.id, { onDelete: "cascade" }),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  externalId: text("external_id"),
  name: text("name").notNull(),
  priceCents: integer("price_cents").notNull().default(0),
  isVeg: boolean("is_veg").notNull().default(true),
  available: boolean("available").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("menu_mod_options_group_idx").on(table.groupId),
  uniqueIndex("menu_mod_options_group_external_id_idx").on(table.groupId, table.externalId),
]);

export const menuItemModifierGroups = pgTable("menu_item_modifier_groups", {
  menuItemId: uuid("menu_item_id").notNull().references(() => menuItems.id, { onDelete: "cascade" }),
  modifierGroupId: uuid("modifier_group_id").notNull().references(() => menuModifierGroups.id, { onDelete: "cascade" }),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
}, (table) => [
  primaryKey({ columns: [table.menuItemId, table.modifierGroupId] }),
  index("menu_item_mod_groups_business_idx").on(table.businessId),
]);

/**
 * Previewed full menu replacements. The normalised payload is stored server-side
 * so a browser cannot swap it between preview and owner confirmation. Raw CSV
 * bytes are never retained; content_hash is enough to detect retries.
 */
export const menuImports = pgTable("menu_imports", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  contentHash: text("content_hash").notNull(),
  fileName: text("file_name").notNull().default(""),
  source: text("source").notNull().default("local"),
  status: text("status").notNull().default("previewed"),
  expectedRevision: integer("expected_revision").notNull().default(0),
  resultRevision: integer("result_revision"),
  payload: jsonb("payload").$type<MenuImportPayload>().notNull(),
  summary: jsonb("summary").$type<MenuImportSummary>().notNull(),
  warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
  result: jsonb("result").$type<MenuImportApplyResponse>(),
  error: text("error"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("menu_imports_business_created_idx").on(table.businessId, table.createdAt),
  index("menu_imports_business_status_idx").on(table.businessId, table.status, table.expiresAt),
]);

/** Merchant-created promotions. Paired listings keep offers in Marketplace; these rows stay local. */
export const offers = pgTable("offers", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  code: text("code").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  discountType: text("discount_type").notNull(),
  value: integer("value").notNull(),
  minOrder: integer("min_order").notNull().default(0),
  maxDiscount: integer("max_discount"),
  startsAt: timestamp("starts_at", { withTimezone: true }),
  endsAt: timestamp("ends_at", { withTimezone: true }),
  usageLimit: integer("usage_limit"),
  active: boolean("active").notNull().default(true),
  archived: boolean("archived").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("offers_business_code_idx").on(table.businessId, table.code),
  index("offers_business_active_idx").on(table.businessId, table.active, table.archived),
]);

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
  status: text("status").notNull().default("new"),
  fulfilment: text("fulfilment").notNull().default("pickup"),
  deliveryAddress: text("delivery_address").notNull().default(""),
  /** Explicit delivery facts are separate from kitchen status; legacy rows stay UNVERIFIED. */
  deliveryState: text("delivery_state").notNull().default("NOT_STARTED"),
  deliveryBookingReference: text("delivery_booking_reference"),
  deliveryStateUpdatedAt: timestamp("delivery_state_updated_at", { withTimezone: true }),
  paymentStatus: text("payment_status").notNull().default("unpaid"),
  paymentMethod: text("payment_method").notNull().default("cash"),
  /** Provider-sourced state from signed courier/payment webhooks; blank until an event arrives. */
  courierStatus: text("courier_status").notNull().default(""),
  courierTrackingId: text("courier_tracking_id").notNull().default(""),
  courierUpdatedAt: timestamp("courier_updated_at", { withTimezone: true }),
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
  idempotencyHash: text("idempotency_hash").notNull(),
  requestHash: text("request_hash").notNull(),
  commission: integer("commission"),
  refund: integer("refund"),
  adjustment: integer("adjustment"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("orders_business_status_idx").on(table.businessId, table.status, table.createdAt),
  index("orders_business_created_idx").on(table.businessId, table.createdAt),
  index("orders_business_feedback_idx").on(table.businessId, table.feedbackAt),
  uniqueIndex("orders_business_idempotency_idx").on(table.businessId, table.idempotencyHash),
]);

export const orderItems = pgTable("order_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: uuid("order_id").notNull().references(() => orders.id),
  menuItemId: uuid("menu_item_id").references(() => menuItems.id),
  name: text("name").notNull(),
  quantity: integer("quantity").notNull(),
  unitPrice: integer("unit_price").notNull(),
});

export const orderEvents = pgTable("order_events", {
  id: serial("id").primaryKey(),
  orderId: uuid("order_id").notNull().references(() => orders.id),
  actorId: uuid("actor_id").references(() => users.id),
  fromStatus: text("from_status").notNull(),
  toStatus: text("to_status").notNull(),
  reason: text("reason").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("order_events_order_idx").on(table.orderId)]);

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

/** Versioned, per-outlet fee rules. Basis points avoid floating-point money. */
export const feeSchedules = pgTable("fee_schedules", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").references(() => businesses.id, { onDelete: "cascade" }),
  effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
  commissionBps: integer("commission_bps").notNull().default(0),
  platformFixedPaise: integer("platform_fixed_paise").notNull().default(0),
  gatewayBps: integer("gateway_bps").notNull().default(0),
  gatewayFixedPaise: integer("gateway_fixed_paise").notNull().default(0),
  gstBps: integer("gst_bps").notNull().default(0),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("fee_schedules_business_effective_idx").on(table.businessId, table.effectiveFrom)]);

/** The gross-to-net bridge for one settlement row, split into named components. */
export const settlementLines = pgTable("settlement_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  settlementId: uuid("settlement_id").notNull().references(() => settlements.id, { onDelete: "cascade" }),
  orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
  paymentAttemptId: uuid("payment_attempt_id").references(() => paymentAttempts.id, { onDelete: "set null" }),
  grossPaise: integer("gross_paise").notNull().default(0),
  commissionPaise: integer("commission_paise").notNull().default(0),
  gatewayFeePaise: integer("gateway_fee_paise").notNull().default(0),
  taxPaise: integer("tax_paise").notNull().default(0),
  refundPaise: integer("refund_paise").notNull().default(0),
  adjustmentPaise: integer("adjustment_paise").notNull().default(0),
  netPaise: integer("net_paise").notNull().default(0),
  source: text("source").notNull().default("marketplace"),
  /** Capture/settlement time from the source, not the time this derived row was built. */
  sourceAt: timestamp("source_at", { withTimezone: true }),
  /** Version of the derivation logic and fee schedule that produced this split. */
  lineVersion: text("line_version").notNull().default("legacy"),
  feeScheduleId: uuid("fee_schedule_id").references(() => feeSchedules.id, { onDelete: "set null" }),
  sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
  rebuiltAt: timestamp("rebuilt_at", { withTimezone: true }),
  expectedNetPaise: integer("expected_net_paise").notNull().default(0),
  matchesAuthoritative: boolean("matches_authoritative").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("settlement_lines_business_idx").on(table.businessId, table.createdAt),
  uniqueIndex("settlement_lines_settlement_idx").on(table.settlementId),
  index("settlement_lines_order_idx").on(table.orderId),
]);

/** A payout is money moving to a bank/UPI account, distinct from provider capture. */
export const payouts = pgTable("payouts", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  reference: text("reference").notNull(),
  methodLabel: text("method_label").notNull().default(""),
  status: text("status").notNull().default("scheduled"),
  amountPaise: integer("amount_paise").notNull().default(0),
  currency: text("currency").notNull().default("INR"),
  source: text("source").notNull().default("marketplace"),
  initiatedAt: timestamp("initiated_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("payouts_business_reference_idx").on(table.businessId, table.reference),
  index("payouts_business_created_idx").on(table.businessId, table.createdAt),
]);

/** Which settlements a payout actually paid. The reconciliation join between money and orders. */
export const payoutAllocations = pgTable("payout_allocations", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  payoutId: uuid("payout_id").notNull().references(() => payouts.id, { onDelete: "cascade" }),
  settlementId: uuid("settlement_id").references(() => settlements.id, { onDelete: "set null" }),
  amountPaise: integer("amount_paise").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("payout_allocations_payout_settlement_idx").on(table.payoutId, table.settlementId)]);

/** Immutable, per-outlet financial statement for a closed period. */
export const settlementStatements = pgTable("settlement_statements", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  number: text("number").notNull(),
  periodFrom: text("period_from").notNull(),
  periodTo: text("period_to").notNull(),
  grossPaise: integer("gross_paise").notNull().default(0),
  commissionPaise: integer("commission_paise").notNull().default(0),
  gatewayFeePaise: integer("gateway_fee_paise").notNull().default(0),
  taxPaise: integer("tax_paise").notNull().default(0),
  refundPaise: integer("refund_paise").notNull().default(0),
  adjustmentPaise: integer("adjustment_paise").notNull().default(0),
  netPaise: integer("net_paise").notNull().default(0),
  lineCount: integer("line_count").notNull().default(0),
  status: text("status").notNull().default("closed"),
  checksum: text("checksum").notNull().default(""),
  /** Immutable snapshot of the derived line ids; keeps a regenerated statement identical. */
  lineIds: jsonb("line_ids").$type<string[]>().notNull().default([]),
  /** Frozen line amounts for new statements; older statements fall back to lineIds/date range. */
  lineSnapshot: jsonb("line_snapshot").$type<SettlementLineSnapshot[]>(),
  generatedBy: uuid("generated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("settlement_statements_business_number_idx").on(table.businessId, table.number)]);

/** One reconciliation execution and its counts. */
export const reconciliationRuns = pgTable("reconciliation_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  status: text("status").notNull().default("running"),
  orderCount: integer("order_count").notNull().default(0),
  paymentCount: integer("payment_count").notNull().default(0),
  settlementCount: integer("settlement_count").notNull().default(0),
  payoutCount: integer("payout_count").notNull().default(0),
  exceptionCount: integer("exception_count").notNull().default(0),
  triggeredBy: uuid("triggered_by").references(() => users.id, { onDelete: "set null" }),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
});

/** A typed mismatch surfaced by reconciliation, with an explicit resolution workflow. */
export const reconciliationExceptions = pgTable("reconciliation_exceptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  runId: uuid("run_id").notNull().references(() => reconciliationRuns.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  severity: text("severity").notNull().default("warning"),
  orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
  paymentAttemptId: uuid("payment_attempt_id").references(() => paymentAttempts.id, { onDelete: "set null" }),
  settlementId: uuid("settlement_id").references(() => settlements.id, { onDelete: "set null" }),
  payoutId: uuid("payout_id").references(() => payouts.id, { onDelete: "set null" }),
  expectedPaise: integer("expected_paise").notNull().default(0),
  actualPaise: integer("actual_paise").notNull().default(0),
  detail: text("detail").notNull().default(""),
  status: text("status").notNull().default("open"),
  resolutionNote: text("resolution_note").notNull().default(""),
  resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
}, (table) => [
  index("reconciliation_exceptions_business_idx").on(table.businessId, table.status, table.createdAt),
  index("reconciliation_exceptions_run_idx").on(table.runId),
]);

/**
 * Authoritative net settlement records mirrored from Marketplace. One row represents one completed order's
 * Marketplace-reported net result. `amount` is a reporting receivable, not money held or moved by Merchant.
 * Re-syncing replaces a row only when Marketplace supplies a newer `sourceUpdatedAt`, so retries and replays
 * cannot duplicate or roll back money.
 */
export const settlements = pgTable("settlements", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id),
  netAmount: integer("amount").notNull(),
  externalId: text("external_id").notNull().default(""),
  marketplaceOrderId: text("marketplace_order_id").notNull().default(""),
  orderNumber: integer("order_number"),
  grossAmount: integer("gross_amount").notNull().default(0),
  commissionAmount: integer("commission_amount").notNull().default(0),
  refundAmount: integer("refund_amount").notNull().default(0),
  adjustmentAmount: integer("adjustment_amount").notNull().default(0),
  currency: text("currency").notNull().default("INR"),
  status: text("status").notNull(),
  reference: text("reference").notNull().default(""),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("settlements_business_idx").on(table.businessId, table.createdAt),
  index("settlements_business_status_paid_idx").on(table.businessId, table.status, table.paidAt),
  uniqueIndex("settlements_business_external_idx").on(table.businessId, table.externalId),
  uniqueIndex("settlements_business_order_idx").on(table.businessId, table.marketplaceOrderId),
]);


/**
 * Outlet-scoped compliance metadata. Statuses describe submission state only;
 * verification and payout setup remain authoritative in Marketplace.
 */
export const businessCompliance = pgTable("business_compliance", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  legalName: text("legal_name").notNull().default(""),
  entityType: text("entity_type").notNull().default(""),
  gstin: text("gstin").notNull().default(""),
  pan: text("pan").notNull().default(""),
  taxRegime: text("tax_regime").notNull().default("unregistered"),
  taxInclusive: boolean("tax_inclusive").notNull().default(true),
  defaultTaxRateBps: integer("default_tax_rate_bps").notNull().default(0),
  fssaiNumber: text("fssai_number").notNull().default(""),
  fssaiExpiresAt: timestamp("fssai_expires_at", { withTimezone: true }),
  kycStatus: text("kyc_status").notNull().default("not_submitted"),
  fssaiStatus: text("fssai_status").notNull().default("not_submitted"),
  taxStatus: text("tax_status").notNull().default("not_submitted"),
  payoutStatus: text("payout_status").notNull().default("not_configured"),
  // Masked label and Marketplace reference only; no raw bank or UPI details are stored here.
  payoutMethodLabel: text("payout_method_label").notNull().default(""),
  payoutReference: text("payout_reference").notNull().default(""),
  payoutSyncedAt: timestamp("payout_synced_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("business_compliance_business_idx").on(table.businessId),
]);

/** Private document vault. The file bytes live in a private Supabase Storage bucket. */
export const complianceDocuments = pgTable("compliance_documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  byteSize: integer("byte_size").notNull(),
  sha256: text("sha256").notNull(),
  storageBucket: text("storage_bucket").notNull().default("merchant-compliance"),
  storageKey: text("storage_key").notNull(),
  status: text("status").notNull().default("active"),
  uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("compliance_documents_business_idx").on(table.businessId),
  index("compliance_documents_business_kind_idx").on(table.businessId, table.kind),
]);

/** Versioned, append-only agreement copy. Existing versions are never edited. */
export const complianceAgreements = pgTable("compliance_agreements", {
  id: uuid("id").primaryKey().defaultRandom(),
  version: text("version").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  contentHash: text("content_hash").notNull(),
  effectiveAt: timestamp("effective_at", { withTimezone: true }).notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("compliance_agreements_version_idx").on(table.version),
]);

/** One acceptance per outlet and agreement version; a new version requires a new acceptance. */
export const complianceAgreementAcceptances = pgTable("compliance_agreement_acceptances", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  agreementId: uuid("agreement_id").notNull().references(() => complianceAgreements.id),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull().defaultNow(),
  ipHash: text("ip_hash").notNull().default(""),
  userAgentHash: text("user_agent_hash").notNull().default(""),
}, (table) => [
  uniqueIndex("compliance_agreement_acceptances_business_agreement_idx").on(table.businessId, table.agreementId),
  index("compliance_agreement_acceptances_business_idx").on(table.businessId),
]);

/** Marketplace-issued invoices are mirrored; local documents are explicitly pro forma. */
export const taxInvoices = pgTable("tax_invoices", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
  invoiceNumber: text("invoice_number").notNull(),
  source: text("source").notNull(),
  externalId: text("external_id").notNull().default(""),
  orderId: text("order_id").notNull().default(""),
  settlementId: uuid("settlement_id").references(() => settlements.id, { onDelete: "set null" }),
  recipientName: text("recipient_name").notNull().default(""),
  recipientGstin: text("recipient_gstin").notNull().default(""),
  taxableAmount: integer("taxable_amount").notNull().default(0),
  cgstAmount: integer("cgst_amount").notNull().default(0),
  sgstAmount: integer("sgst_amount").notNull().default(0),
  igstAmount: integer("igst_amount").notNull().default(0),
  totalAmount: integer("total_amount").notNull().default(0),
  currency: text("currency").notNull().default("INR"),
  status: text("status").notNull().default("issued"),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
  storageBucket: text("storage_bucket").notNull().default("merchant-compliance"),
  storageKey: text("storage_key").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("tax_invoices_business_issued_idx").on(table.businessId, table.issuedAt),
  index("tax_invoices_business_external_idx").on(table.businessId, table.source, table.externalId),
  uniqueIndex("tax_invoices_business_invoice_idx").on(table.businessId, table.invoiceNumber),
]);

/**
 * One execution record per outlet for the Savour Restaurant Partner Agreement.
 * The signed PDF bytes live in PostgreSQL (bytea) — no paid private storage.
 * Status flow: unsigned -> reviewed -> signed -> activated.
 */
export const restaurantAgreements = pgTable("restaurant_agreements", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().unique().references(() => businesses.id, { onDelete: "cascade" }),
  agreementId: uuid("agreement_id").notNull().references(() => complianceAgreements.id),
  /** unsigned | reviewed | signed | activated */
  status: text("status").notNull().default("unsigned"),
  /** Contracting party — the actual person/entity, never an unregistered company. */
  ownerName: text("owner_name").notNull().default(""),
  restaurantName: text("restaurant_name").notNull().default(""),
  tradingName: text("trading_name").notNull().default(""),
  businessAddress: text("business_address").notNull().default(""),
  pan: text("pan").notNull().default(""),
  gstin: text("gstin").notNull().default(""),
  fssaiNumber: text("fssai_number").notNull().default(""),
  email: text("email").notNull().default(""),
  mobile: text("mobile").notNull().default(""),
  bankAccountHolder: text("bank_account_holder").notNull().default(""),
  bankAccountNumber: text("bank_account_number").notNull().default(""),
  ifsc: text("ifsc").notNull().default(""),
  /** Schedule A commercial terms, snapshot at signing. Amounts in paise/basis points. */
  commissionRateBps: integer("commission_rate_bps").notNull().default(0),
  subscriptionFeePaise: integer("subscription_fee_paise").notNull().default(0),
  settlementCycle: text("settlement_cycle").notNull().default(""),
  settlementMethod: text("settlement_method").notNull().default(""),
  deliveryModel: text("delivery_model").notNull().default(""),
  agreementContentHash: text("agreement_content_hash").notNull().default(""),
  signedPdf: bytea("signed_pdf"),
  signedPdfHash: text("signed_pdf_hash").notNull().default(""),
  esignReference: text("esign_reference").notNull().default(""),
  signedAt: timestamp("signed_at", { withTimezone: true }),
  activatedAt: timestamp("activated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("restaurant_agreements_business_idx").on(table.businessId),
  index("restaurant_agreements_status_idx").on(table.status),
]);

/**
 * Append-only e-sign audit trail. Every execution step (generated, reviewed,
 * signed, activated, viewed, downloaded) is recorded with actor, IP hash and
 * user-agent hash. Existing rows are never updated or deleted by the application.
 */
export const agreementEvents = pgTable("agreement_events", {
  id: serial("id").primaryKey(),
  restaurantAgreementId: uuid("restaurant_agreement_id").notNull().references(() => restaurantAgreements.id, { onDelete: "cascade" }),
  /** generated | reviewed | signed | activated | viewed | downloaded */
  event: text("event").notNull(),
  actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  actorEmailHash: text("actor_email_hash"),
  ipHash: text("ip_hash").notNull().default(""),
  userAgentHash: text("user_agent_hash").notNull().default(""),
  reason: text("reason").notNull().default(""),
  metadata: jsonb("metadata").$type<Record<string, string | number | boolean | null>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("agreement_events_agreement_idx").on(table.restaurantAgreementId, table.createdAt),
  index("agreement_events_event_idx").on(table.event, table.createdAt),
]);

/**
 * One execution record per outlet for the Savour Restaurant Partner Agreement.
 * The signed PDF is stored as base64 in a PostgreSQL text column (zero-cost, no paid private storage).
 * Status flow: unsigned -> reviewed -> signed -> activated.
 */
export const restaurantAgreements = pgTable("restaurant_agreements", {
  id: uuid("id").primaryKey().defaultRandom(),
  businessId: uuid("business_id").notNull().unique().references(() => businesses.id, { onDelete: "cascade" }),
  agreementId: uuid("agreement_id").notNull().references(() => complianceAgreements.id),
  /** unsigned | reviewed | signed | activated */
  status: text("status").notNull().default("unsigned"),
  /** Contracting party — the actual person/entity, never an unregistered company. */
  ownerName: text("owner_name").notNull().default(""),
  restaurantName: text("restaurant_name").notNull().default(""),
  tradingName: text("trading_name").notNull().default(""),
  businessAddress: text("business_address").notNull().default(""),
  pan: text("pan").notNull().default(""),
  gstin: text("gstin").notNull().default(""),
  fssaiNumber: text("fssai_number").notNull().default(""),
  email: text("email").notNull().default(""),
  mobile: text("mobile").notNull().default(""),
  bankAccountHolder: text("bank_account_holder").notNull().default(""),
  bankAccountNumber: text("bank_account_number").notNull().default(""),
  ifsc: text("ifsc").notNull().default(""),
  /** Schedule A commercial terms, snapshot at signing. Amounts in paise/basis points. */
  commissionRateBps: integer("commission_rate_bps").notNull().default(0),
  subscriptionFeePaise: integer("subscription_fee_paise").notNull().default(0),
  settlementCycle: text("settlement_cycle").notNull().default(""),
  settlementMethod: text("settlement_method").notNull().default(""),
  deliveryModel: text("delivery_model").notNull().default(""),
  agreementContentHash: text("agreement_content_hash").notNull().default(""),
  /** Base64-encoded signed PDF bytes stored in PostgreSQL. */
  signedPdf: text("signed_pdf"),
  signedPdfHash: text("signed_pdf_hash").notNull().default(""),
  esignReference: text("esign_reference").notNull().default(""),
  signedAt: timestamp("signed_at", { withTimezone: true }),
  activatedAt: timestamp("activated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("restaurant_agreements_business_idx").on(table.businessId),
  index("restaurant_agreements_status_idx").on(table.status),
]);

/**
 * Append-only e-sign audit trail. Every execution step (generated, reviewed,
 * signed, activated, viewed, downloaded) is recorded with actor, IP hash and
 * user-agent hash. Existing rows are never updated or deleted by the application.
 */
export const agreementEvents = pgTable("agreement_events", {
  id: serial("id").primaryKey(),
  restaurantAgreementId: uuid("restaurant_agreement_id").notNull().references(() => restaurantAgreements.id, { onDelete: "cascade" }),
  /** generated | reviewed | signed | activated | viewed | downloaded */
  event: text("event").notNull(),
  actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  actorEmailHash: text("actor_email_hash"),
  ipHash: text("ip_hash").notNull().default(""),
  userAgentHash: text("user_agent_hash").notNull().default(""),
  reason: text("reason").notNull().default(""),
  metadata: jsonb("metadata").$type<Record<string, string | number | boolean | null>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("agreement_events_agreement_idx").on(table.restaurantAgreementId, table.createdAt),
  index("agreement_events_event_idx").on(table.event, table.createdAt),
]);

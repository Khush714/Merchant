import { boolean, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { DEFAULT_DELIVERY_RADIUS_METERS } from "@/lib/service-config";
import type { DayPart, DeliveryZone, WeeklyDayHours } from "@/lib/service-config";
import { users } from "./identity.ts";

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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  /** Monotonically increasing counter bumped on every order change for cheap change detection. */
  version: integer("version").notNull().default(0),
}, (table) => [
  index("businesses_public_idx").on(table.approvalStatus, table.isOpen),
  index("businesses_owner_idx").on(table.ownerId),
]);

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

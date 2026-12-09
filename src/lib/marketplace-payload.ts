/**
 * Pure validation and normalization for paired Marketplace responses.
 *
 * The Marketplace is authoritative for the data itself, but Merchant must not
 * trust its transport shape. Every parser here either returns a complete local
 * DTO or throws `MarketplacePayloadError`; callers turn that into a 502. Keeping
 * this module free of `server-only` imports lets the same rules run in tests.
 */

import {
  DELIVERY_ACTIONS, FULFILMENT_CHANNELS, allowedActions, defaultDelivery, isDeliveryAction,
  isDeliveryState, isLegacyDeliveryStatus, isMarketplaceKitchenStatus, marketplaceStatusToLocal,
  type DeliveryAction, type DeliveryEvent, type DeliveryState, type FulfilmentChannel, type OrderDelivery,
} from "./delivery-workflow.ts";
import { optionalDayParts, optionalDeliveryZones, optionalWeeklyHours, MAX_DELIVERY_RADIUS_METERS, MIN_DELIVERY_RADIUS_METERS } from "./service-config.ts";
import type { Business, FeedbackSummary, ItemAnalytics, ItemAnalyticsRow, MenuItem, MenuModifierGroup, MenuModifierOption, Offer, Order, OrderStatus, Review, ReviewInbox, ReviewTheme, RevenueSummary } from "@/lib/types";
import { isoTimestamp, isSafeIntegerInRange, NON_WHITESPACE_CONTROL_CHARS, UUID_PATTERN } from "./validation/primitives.ts";

export const FEEDBACK_WINDOW_DAYS = 30;
export const MAX_REVIEW_CHARS = 500;

const UUID = UUID_PATTERN;
const OFFER_CODE = /^[A-Z0-9_-]{3,40}$/;
const ORDER_CODE = /^[A-Za-z0-9_-]{4,64}$/;
const NUMERIC_ID = /^\d{1,12}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const CLOSURE_DATE = /^\d{4}-\d{2}-\d{2}$/;
// Preserve ordinary multiline customer input; reject only real control characters.
const CONTROL = NON_WHITESPACE_CONTROL_CHARS;
const MARKETPLACE_STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "READY", "OUT_FOR_DELIVERY", "COMPLETED", "DELIVERED", "REJECTED", "CANCELLED"] as const;

export class MarketplacePayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketplacePayloadError";
  }
}

function fail(message: string): never {
  throw new MarketplacePayloadError(message);
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function array(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value)) fail(`${label} must be an array.`);
  if (value.length > max) fail(`${label} contains too many records.`);
  return value;
}

function text(value: unknown, label: string, max: number, pattern?: RegExp): string {
  if (typeof value !== "string" || value.length > max) fail(`${label} is invalid.`);
  if (CONTROL.test(value) || (pattern && !pattern.test(value))) fail(`${label} is invalid.`);
  return value;
}

function optionalText(value: unknown, label: string, max: number, fallback = ""): string {
  if (value === undefined || value === null) return fallback;
  return text(value, label, max);
}

/** Display/copy-only phone from paired Marketplace DTOs. Never invent one. */
function optionalCustomerPhone(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return text(value, label, 30).trim() || undefined;
}

function integer(value: unknown, label: string, min: number, max: number): number {
  if (!isSafeIntegerInRange(value, min, max)) fail(`${label} is invalid.`);
  return value;
}

function nullableInteger(value: unknown, label: string, min: number, max: number): number | null {
  if (value === undefined || value === null) return null;
  return integer(value, label, min, max);
}

function bool(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") fail(`${label} is invalid.`);
  return value;
}

function iso(value: unknown, label: string, nullable = false): string | null {
  if (value === undefined || value === null) {
    if (nullable) return null;
    fail(`${label} is missing.`);
  }
  const parsed = isoTimestamp(value);
  if (!parsed) fail(`${label} must be an ISO timestamp.`);
  return parsed;
}

/** Lenient feedback extraction for order lists; malformed feedback is ignored, not invented. */
export function normalizeRemoteFeedback(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const root = value as Record<string, unknown>;
  const nested = root.feedback;
  const source = nested && typeof nested === "object" && !Array.isArray(nested) ? nested as Record<string, unknown> : root;
  const clean = (input: unknown) => typeof input === "string" ? input.trim().slice(0, MAX_REVIEW_CHARS) : "";
  const stamp = (input: unknown) => typeof input === "string" && Number.isFinite(Date.parse(input)) ? new Date(input).toISOString() : null;
  const rawRating = source.rating ?? source.customerRating;
  const rating = typeof rawRating === "number" && Number.isInteger(rawRating) && rawRating >= 1 && rawRating <= 5 ? rawRating : null;
  const review = clean(source.review ?? source.customerReview ?? source.comment);
  const merchantResponse = clean(source.merchantResponse ?? source.sellerResponse ?? source.reply);
  if (rating === null && !review && !merchantResponse) return null;
  return {
    rating,
    review,
    feedbackAt: stamp(source.feedbackAt ?? source.reviewedAt),
    merchantResponse,
    merchantRespondedAt: stamp(source.merchantRespondedAt ?? source.repliedAt),
  };
}

/** Strict version of the feedback reply written back from the Merchant App. */
export function parseRemoteFeedbackReply(payload: unknown) {
  const root = object(payload, "Marketplace response");
  const candidate = root.order ?? root.feedback ?? root;
  const source = object(candidate, "Feedback reply");
  const merchantResponse = text(source.merchantResponse ?? source.sellerResponse ?? source.reply ?? source.response, "merchantResponse", MAX_REVIEW_CHARS);
  if (!merchantResponse.trim()) fail("Marketplace returned an empty review reply.");
  const feedback = normalizeRemoteFeedback(source);
  return {
    rating: feedback?.rating ?? null,
    review: feedback?.review ?? "",
    feedbackAt: feedback?.feedbackAt ?? null,
    merchantResponse: merchantResponse.trim(),
    merchantRespondedAt: iso(source.merchantRespondedAt ?? source.repliedAt, "merchantRespondedAt", true),
  };
}

export function parseRemoteFeedbackSummary(value: unknown): FeedbackSummary {
  if (value === undefined || value === null) {
    return { available: false, windowDays: FEEDBACK_WINDOW_DAYS, averageRating: null, reviewCount: 0, badOrders: 0, pendingReplies: 0 };
  }
  const row = object(value, "Marketplace feedback summary");
  if (row.available === false) {
    return { available: false, windowDays: FEEDBACK_WINDOW_DAYS, averageRating: null, reviewCount: 0, badOrders: 0, pendingReplies: 0 };
  }
  const rawAverage = row.averageRating;
  const average = rawAverage === undefined || rawAverage === null || rawAverage === ""
    ? null
    : integer(Math.round(Number(rawAverage) * 10), "averageRating", 0, 50) / 10;
  return {
    available: true,
    windowDays: nullableInteger(row.windowDays, "windowDays", 1, 365) ?? FEEDBACK_WINDOW_DAYS,
    averageRating: average,
    reviewCount: integer(row.reviewCount, "reviewCount", 0, 10_000_000),
    badOrders: integer(row.badOrders, "badOrders", 0, 10_000_000),
    pendingReplies: integer(row.pendingReplies, "pendingReplies", 0, 10_000_000),
  };
}

/** Strict inbox parser: a paired response is either complete or treated as a bad upstream shape. */
export function parseRemoteFeedbackInbox(payload: unknown): ReviewInbox {
  const root = object(payload, "Marketplace response");
  if (root.ok !== true) fail("Marketplace review request failed.");
  const reviews = array(root.reviews, "Marketplace reviews", 100).map((value): Review => {
    const row = object(value, "Marketplace review");
    return {
      orderCode: text(row.orderCode, "review orderCode", 100, ORDER_CODE),
      rating: nullableInteger(row.rating, "review rating", 1, 5),
      review: optionalText(row.review, "review text", MAX_REVIEW_CHARS),
      feedbackAt: iso(row.feedbackAt, "review feedbackAt", true),
      merchantResponse: optionalText(row.merchantResponse, "review reply", MAX_REVIEW_CHARS),
      merchantRespondedAt: iso(row.merchantRespondedAt, "review merchantRespondedAt", true),
    };
  });
  const themes = array(root.themes, "Marketplace review themes", 10).map((value): ReviewTheme => {
    const row = object(value, "Marketplace review theme");
    const rawAverage = row.averageRating;
    return {
      key: text(row.key, "theme key", 40, /^[a-z0-9_-]{1,40}$/),
      label: text(row.label, "theme label", 60),
      count: integer(row.count, "theme count", 0, 10_000_000),
      averageRating: rawAverage === undefined || rawAverage === null || rawAverage === ""
        ? null
        : integer(Math.round(Number(rawAverage) * 10), "theme averageRating", 0, 50) / 10,
    };
  });
  return { reviews, summary: parseRemoteFeedbackSummary(object(root.summary, "Marketplace feedback summary")), themes };
}

/** Tiny change signal. Opaque tokens are compared, never interpreted. */
export function parseRemoteSyncVersion(payload: unknown): { ok: true; orders: string; feedback: string } {
  const root = object(payload, "Marketplace change signal response");
  if (root.ok !== true) fail("Marketplace change signal request failed.");
  return {
    ok: true,
    orders: text(root.orders, "orders change token", 512, /^[^\u0000-\u001f|]*(\|[^\u0000-\u001f|]*)*$/),
    feedback: text(root.feedback, "feedback change token", 512, /^[^\u0000-\u001f|]*(\|[^\u0000-\u001f|]*)*$/),
  };
}

/** Minimal acknowledgement parser for link checks, deletes and other write proxies. */
export function parseRemoteOk(payload: unknown): { ok: true } {
  const root = object(payload, "Marketplace response");
  if (root.ok !== true) fail("Marketplace did not acknowledge the request.");
  return { ok: true };
}

export type RemoteRestaurant = {
  name: string;
  isActive: boolean;
  merchantHoursEnabled: boolean;
  merchantOpensAt: string;
  merchantClosesAt: string;
  merchantPickupEnabled: boolean;
  merchantDeliveryEnabled: boolean;
  /** Optional overlays: an older Marketplace may not publish them, so they must
   * never clear a local pause/leave when absent from the response. */
  closureReason?: string;
  closureUntil?: string | null;
  scheduledLeaves?: { date: string; reason: string }[];
  /** Optional service-config fields. Absent or invalid values keep the local copy. */
  latitude?: number;
  longitude?: number;
  deliveryRadiusMeters?: number;
  deliveryZones?: NonNullable<Business["deliveryZones"]>;
  weeklyHours?: NonNullable<Business["weeklyHours"]>;
  dayParts?: NonNullable<Business["dayParts"]>;
};

function optionalCoordinate(value: unknown, min: number, max: number): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : undefined;
}
function optionalRadius(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= MIN_DELIVERY_RADIUS_METERS && value <= MAX_DELIVERY_RADIUS_METERS ? value : undefined;
}

export function parseRemoteRestaurant(value: unknown): RemoteRestaurant {
  const row = object(value, "Marketplace listing");
  return {
    name: text(row.name, "listing name", 120),
    isActive: bool(row.isActive, "listing isActive"),
    merchantHoursEnabled: bool(row.merchantHoursEnabled, "listing merchantHoursEnabled"),
    merchantOpensAt: text(row.merchantOpensAt, "opening time", 5, TIME),
    merchantClosesAt: text(row.merchantClosesAt, "closing time", 5, TIME),
    merchantPickupEnabled: bool(row.merchantPickupEnabled, "listing merchantPickupEnabled"),
    merchantDeliveryEnabled: bool(row.merchantDeliveryEnabled, "listing merchantDeliveryEnabled"),
    closureReason: row.closureReason === undefined ? undefined : optionalText(row.closureReason, "closure reason", 120),
    closureUntil: row.closureUntil === undefined ? undefined : iso(row.closureUntil, "closure until", true),
    scheduledLeaves: (row.scheduledLeaves === undefined || row.scheduledLeaves === null
      ? undefined
      : array(row.scheduledLeaves, "scheduled leaves", 60).map((entry, index) => {
          const leave = object(entry, `scheduled leave ${index + 1}`);
          return {
            date: text(leave.date, `scheduled leave ${index + 1} date`, 10, CLOSURE_DATE),
            reason: optionalText(leave.reason, `scheduled leave ${index + 1} reason`, 80),
          };
        })),
    latitude: optionalCoordinate(row.latitude ?? row.merchantLatitude, -90, 90),
    longitude: optionalCoordinate(row.longitude ?? row.merchantLongitude, -180, 180),
    deliveryRadiusMeters: optionalRadius(row.deliveryRadiusMeters ?? row.merchantDeliveryRadiusMeters),
    deliveryZones: optionalDeliveryZones(row.deliveryZones ?? row.merchantDeliveryZones),
    weeklyHours: optionalWeeklyHours(row.weeklyHours ?? row.merchantWeeklyHours),
    dayParts: optionalDayParts(row.dayParts ?? row.merchantDayParts),
  };
}

/** Listing writes return the authoritative restaurant under `restaurant`. */
export function parseRemoteRestaurantResponse(payload: unknown): RemoteRestaurant {
  const root = object(payload, "Marketplace listing response");
  if (root.ok !== true) fail("Marketplace did not acknowledge the listing change.");
  return parseRemoteRestaurant(root.restaurant);
}

type RemoteOwnedBusinessFields = Pick<Business, "name" | "approvalStatus" | "isOpen" | "hoursEnabled" | "opensAt" | "closesAt" | "pickupEnabled" | "deliveryEnabled">
  & Partial<Pick<Business, "closureReason" | "closureUntil" | "scheduledLeaves" | "latitude" | "longitude" | "deliveryRadiusMeters" | "deliveryZones" | "weeklyHours" | "dayParts">>;

/** Local business fields always come from Merchant; only authoritative listing fields are overwritten. */
export function applyRemoteRestaurant<T extends object>(business: T, value: unknown): T & RemoteOwnedBusinessFields {
  const remote = parseRemoteRestaurant(value);
  const local = business as T & { isOpen?: boolean; closureUntil?: string | Date | null };
  const until = local.closureUntil ? new Date(local.closureUntil) : null;
  const paused = until !== null && !Number.isNaN(until.getTime()) && until.getTime() > Date.now();
  return {
    ...business,
    name: remote.name,
    // A linked business already has a live Marketplace listing; the local
    // approval flag is a legacy setup field and must not mark it as pending.
    approvalStatus: "approved",
    // A timed pause is a local overlay. Pausing sends isActive:false upstream as
    // a hard stop, so the remote switch must not overwrite the merchant's base
    // switch until the pause actually expires.
    isOpen: paused && typeof local.isOpen === "boolean" ? local.isOpen : remote.isActive,
    hoursEnabled: remote.merchantHoursEnabled,
    opensAt: remote.merchantOpensAt,
    closesAt: remote.merchantClosesAt,
    pickupEnabled: remote.merchantPickupEnabled,
    deliveryEnabled: remote.merchantDeliveryEnabled,
    ...(remote.closureReason !== undefined ? { closureReason: remote.closureReason } : {}),
    ...(remote.closureUntil !== undefined ? { closureUntil: remote.closureUntil } : {}),
    ...(remote.scheduledLeaves !== undefined ? { scheduledLeaves: remote.scheduledLeaves } : {}),
    // A connected Marketplace may not publish these newer fields yet; keep the
    // local configuration until it does instead of silently clearing it.
    ...(remote.latitude !== undefined && remote.longitude !== undefined
      ? { latitude: remote.latitude, longitude: remote.longitude }
      : {}),
    ...(remote.deliveryRadiusMeters !== undefined ? { deliveryRadiusMeters: remote.deliveryRadiusMeters } : {}),
    ...(remote.deliveryZones !== undefined ? { deliveryZones: remote.deliveryZones } : {}),
    ...(remote.weeklyHours !== undefined ? { weeklyHours: remote.weeklyHours } : {}),
    ...(remote.dayParts !== undefined ? { dayParts: remote.dayParts } : {}),
  };
}

const COUNT_KEYS: readonly OrderStatus[] = ["new", "accepted", "preparing", "ready", "out_for_delivery", "completed", "rejected", "cancelled"];

export function parseRemoteOverview(payload: unknown): {
  restaurant: RemoteRestaurant;
  overview: {
    counts: Record<OrderStatus, number>;
    todaySales: number;
    todayOrders: number;
    completedToday: number;
    latestNewOrderId: string | null;
    feedback: FeedbackSummary;
  };
} {
  const root = object(payload, "Marketplace overview response");
  if (root.ok !== true) fail("Marketplace overview request failed.");
  const restaurant = parseRemoteRestaurant(root.restaurant);
  const source = object(root.overview, "Marketplace overview metrics");
  const counts = object(source.counts, "Marketplace overview counts");
  const parsedCounts = {} as Record<OrderStatus, number>;
  for (const key of COUNT_KEYS) parsedCounts[key] = integer(counts[key], `count ${key}`, 0, 10_000_000);
  const latest = source.latestNewOrderId;
  if (latest !== undefined && latest !== null && typeof latest !== "string") fail("latestNewOrderId is invalid.");
  return {
    restaurant,
    overview: {
      counts: parsedCounts,
      todaySales: integer(source.todaySales, "todaySales", 0, 2_147_483_647),
      todayOrders: integer(source.todayOrders, "todayOrders", 0, 10_000_000),
      completedToday: integer(source.completedToday, "completedToday", 0, 10_000_000),
      latestNewOrderId: typeof latest === "string" ? text(latest, "latestNewOrderId", 128) : null,
      feedback: parseRemoteFeedbackSummary(source.feedback),
    },
  };
}

const REVENUE_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Revenue totals are calculated by Marketplace; this only guards the transport shape. */
export function parseRemoteRevenue(payload: unknown): RevenueSummary {
  const root = object(payload, "Marketplace revenue response");
  if (root.ok !== true) fail("Marketplace revenue request failed.");
  const source = object(root.revenue, "Marketplace revenue totals");
  const from = source.from === null ? null : text(source.from, "revenue from date", 10, REVENUE_DATE);
  const to = source.to === null ? null : text(source.to, "revenue to date", 10, REVENUE_DATE);
  if ((from === null) !== (to === null)) fail("Marketplace revenue range is incomplete.");
  if (source.currency !== "INR") fail("Marketplace revenue currency is unsupported.");
  return {
    from,
    to,
    grossSales: integer(source.grossSales, "grossSales", 0, Number.MAX_SAFE_INTEGER),
    netPaid: integer(source.netPaid, "netPaid", -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    completedOrders: integer(source.completedOrders, "completedOrders", 0, 100_000_000),
    paidSettlements: integer(source.paidSettlements, "paidSettlements", 0, 100_000_000),
    currency: "INR",
  };
}

/** Item sales are calculated by Marketplace; this only guards the transport shape. */
export function parseRemoteItemAnalytics(payload: unknown): ItemAnalytics {
  const root = object(payload, "Marketplace item analytics response");
  if (root.ok !== true) fail("Marketplace item analytics request failed.");
  const source = object(root.analytics, "Marketplace item analytics");
  const from = source.from === null ? null : text(source.from, "item analytics from date", 10, REVENUE_DATE);
  const to = source.to === null ? null : text(source.to, "item analytics to date", 10, REVENUE_DATE);
  if ((from === null) !== (to === null)) fail("Marketplace item analytics range is incomplete.");
  if (source.currency !== "INR") fail("Marketplace item analytics currency is unsupported.");
  const items = array(source.items, "Marketplace item analytics rows", 100).map((value): ItemAnalyticsRow => {
    const row = object(value, "Marketplace item analytics row");
    const rawId = row.itemId;
    if (rawId !== null && typeof rawId !== "string") fail("item analytics itemId is invalid.");
    return {
      itemId: rawId === null ? null : text(rawId, "item analytics itemId", 40, /^\d{1,12}$/),
      name: text(row.name, "item analytics name", 120),
      unitsSold: integer(row.unitsSold, "item analytics unitsSold", 0, 100_000_000),
      grossSales: integer(row.grossSales, "item analytics grossSales", 0, Number.MAX_SAFE_INTEGER),
      orders: integer(row.orders, "item analytics orders", 0, 100_000_000),
    };
  });
  return {
    from,
    to,
    items,
    unitsSold: integer(source.unitsSold, "item analytics total unitsSold", 0, Number.MAX_SAFE_INTEGER),
    grossSales: integer(source.grossSales, "item analytics total grossSales", 0, Number.MAX_SAFE_INTEGER),
    itemsSold: integer(source.itemsSold, "item analytics itemsSold", 0, 100_000_000),
    currency: "INR",
  };
}

function parseRemoteOfferRow(value: unknown, businessId: string): Offer {
  const row = object(value, "Marketplace offer");
  const discountType = row.discountType === "flat" ? "flat" : row.discountType === "percent" ? "percent" : fail("Offer discountType is invalid.");
  return {
    id: text(row.id, "offer id", 50, UUID),
    businessId,
    code: text(row.code, "offer code", 40, OFFER_CODE),
    title: text(row.title, "offer title", 80),
    description: optionalText(row.description, "offer description", 300),
    discountType,
    value: integer(row.value, "offer value", 1, 10_000_000),
    minOrder: integer(row.minOrder, "offer minOrder", 0, 10_000_000),
    maxDiscount: nullableInteger(row.maxDiscount, "offer maxDiscount", 100, 10_000_000),
    startsAt: iso(row.startsAt, "offer startsAt", true),
    endsAt: iso(row.endsAt, "offer endsAt", true),
    usageLimit: nullableInteger(row.usageLimit, "offer usageLimit", 1, 1_000_000),
    active: bool(row.active, "offer active"),
    archived: bool(row.archived, "offer archived"),
    createdAt: iso(row.createdAt, "offer createdAt")!,
    updatedAt: iso(row.updatedAt, "offer updatedAt")!,
    redemptions: integer(row.redemptions ?? 0, "offer redemptions", 0, 10_000_000),
    discountGiven: integer(row.discountGiven ?? 0, "offer discountGiven", 0, 2_147_483_647),
    influencedGross: integer(row.influencedGross ?? 0, "offer influencedGross", 0, 2_147_483_647),
  };
}

export function parseRemoteOffers(payload: unknown, businessId: string): Offer[] {
  const root = object(payload, "Marketplace offers response");
  return array(root.offers, "Marketplace offers", 500).map((value) => parseRemoteOfferRow(value, businessId));
}

export function parseRemoteOffer(payload: unknown, businessId: string): Offer {
  const root = object(payload, "Marketplace offer response");
  return parseRemoteOfferRow(root.offer, businessId);
}

function numericId(value: unknown, label: string): string {
  return String(integer(value, label, 1, 2_147_483_647));
}

/** One modifier option. Paired option prices are integer paise, never rupee floats. */
export function parseRemoteMenuModifierOption(value: unknown): MenuModifierOption {
  const row = object(value, "Marketplace modifier option");
  return {
    id: numericId(row.id, "modifier option id"),
    name: text(row.name, "modifier option name", 60),
    priceCents: integer(row.priceCents, "modifier option priceCents", 0, 1_000_000),
    isVeg: bool(row.isVeg, "modifier option isVeg"),
    available: bool(row.available, "modifier option available"),
    posSynced: bool(row.posSynced, "modifier option posSynced"),
  };
}

/** A group is also how the Merchant App expresses a one-of variant such as size. */
export function parseRemoteMenuModifierGroup(value: unknown): MenuModifierGroup {
  const row = object(value, "Marketplace modifier group");
  const options = array(row.options, "modifier group options", 30).map(parseRemoteMenuModifierOption);
  const minSelect = integer(row.minSelect, "modifier group minSelect", 0, 20);
  const maxSelect = integer(row.maxSelect, "modifier group maxSelect", 1, 20);
  if (maxSelect < minSelect) fail("modifier group maxSelect is invalid.");
  return {
    id: numericId(row.id, "modifier group id"),
    name: text(row.name, "modifier group name", 60),
    minSelect,
    maxSelect,
    isActive: bool(row.isActive, "modifier group isActive"),
    options,
    itemCount: row.itemCount === undefined ? undefined : integer(row.itemCount, "modifier group itemCount", 0, 100_000),
    posSynced: bool(row.posSynced, "modifier group posSynced"),
  };
}

export function parseRemoteMenuModifierGroups(payload: unknown): MenuModifierGroup[] {
  const root = object(payload, "Marketplace modifier groups response");
  const groups = root.modifierGroups === undefined ? [] : array(root.modifierGroups, "Marketplace modifier groups", 500);
  return groups.map(parseRemoteMenuModifierGroup);
}

export function parseRemoteMenuModifierGroupResponse(payload: unknown): MenuModifierGroup {
  const root = object(payload, "Marketplace modifier group response");
  return parseRemoteMenuModifierGroup(root.group);
}

function parseRemoteMenuItem(value: unknown, businessId: string): MenuItem {
  const row = object(value, "Marketplace menu item");
  const dietary = optionalText(row.dietary, "menu dietary", 20, "unspecified");
  if (!["veg", "nonveg", "unspecified"].includes(dietary)) fail("menu dietary is invalid.");
  const imageUrl = optionalText(row.imageUrl, "menu imageUrl", 1000);
  if (imageUrl) {
    try {
      if (new URL(imageUrl).protocol !== "https:") throw new Error();
    } catch { fail("menu imageUrl is invalid."); }
  }
  return {
    id: text(row.id, "menu item id", 12, NUMERIC_ID),
    businessId,
    name: text(row.name, "menu item name", 120),
    description: optionalText(row.description, "menu item description", 500),
    price: integer(row.price, "menu item price", 0, 10_000_000),
    category: optionalText(row.category, "menu item category", 80, "Other") || "Other",
    imageUrl,
    dietary,
    available: bool(row.available, "menu item available"),
    archived: bool(row.archived, "menu item archived"),
    stockQuantity: nullableInteger(row.stockQuantity, "menu item stockQuantity", 0, 100_000),
    modifierGroupIds: (row.modifierGroupIds === undefined ? [] : array(row.modifierGroupIds, "menu modifierGroupIds", 50))
      .map((id) => numericId(id, "menu modifier group id")),
    posSynced: row.posSynced === undefined ? undefined : bool(row.posSynced, "menu item posSynced"),
  };
}

export function parseRemoteMenuItems(payload: unknown, businessId: string): MenuItem[] {
  const root = object(payload, "Marketplace menu response");
  return array(root.items, "Marketplace menu items", 500).map((value) => parseRemoteMenuItem(value, businessId));
}

export function parseRemoteMenu(payload: unknown, businessId: string): MenuItem {
  const root = object(payload, "Marketplace menu item response");
  return parseRemoteMenuItem(root.item, businessId);
}

function remoteStatus(value: unknown): OrderStatus {
  if (typeof value !== "string" || !(MARKETPLACE_STATUSES as readonly string[]).includes(value)) fail("Order status is invalid.");
  return marketplaceStatusToLocal(value)!;
}

function remoteDeliveryEventType(value: unknown): DeliveryEvent["action"] {
  if (isDeliveryAction(value)) return value;
  switch (value) {
    case "LEGACY_MIGRATED": return "LEGACY_MIGRATED";
    case "PROVIDER_EVENT": return "PROVIDER_EVENT";
    case "BOOKING_RECORDED": return "RECORD_BOOKING";
    case "PICKUP_CONFIRMED": return "CONFIRM_PICKUP";
    case "DELIVERY_CONFIRMED": return "CONFIRM_DELIVERY";
    case "BOOKING_CANCELLED": return "CANCEL";
    default: return "PROVIDER_EVENT";
  }
}

type RemoteDeliveryFacts = {
  reference?: unknown;
  recordedAt?: unknown;
  pickupConfirmedAt?: unknown;
  deliveredAt?: unknown;
};

function nullableIso(value: unknown, label: string): string | null {
  return value === undefined || value === null || value === "" ? null : iso(value, label, true);
}

/** Derive progress only from facts that are actually present upstream. */
function deliveryFactState(facts: RemoteDeliveryFacts): DeliveryState | null {
  if (facts.deliveredAt !== undefined && facts.deliveredAt !== null && facts.deliveredAt !== "") return "DELIVERED";
  if (facts.pickupConfirmedAt !== undefined && facts.pickupConfirmedAt !== null && facts.pickupConfirmedAt !== "") return "PICKED_UP";
  if (facts.reference !== undefined && facts.reference !== null && facts.reference !== "") return "BOOKING_RECORDED";
  if (facts.recordedAt !== undefined && facts.recordedAt !== null && facts.recordedAt !== "") return "BOOKING_RECORDED";
  return null;
}

/** Delivery facts are parsed independently of kitchen status; missing fields never invent progress. */
function parseRemoteDelivery(
  value: unknown,
  order: Pick<Order, "status" | "fulfilment"> & { fulfilmentChannel?: FulfilmentChannel },
  facts: RemoteDeliveryFacts = {},
): OrderDelivery {
  const fallback = defaultDelivery(order);
  if (value === undefined || value === null) {
    const reference = nullableText(facts.reference, "delivery booking reference");
    const recordedAt = nullableIso(facts.recordedAt, "delivery recordedAt");
    const pickupConfirmedAt = nullableIso(facts.pickupConfirmedAt, "delivery pickupConfirmedAt");
    const deliveredAt = nullableIso(facts.deliveredAt, "delivery deliveredAt");
    const factState = deliveryFactState({ reference, recordedAt, pickupConfirmedAt, deliveredAt });
    const state = factState && ["NOT_STARTED", "UNVERIFIED"].includes(fallback.state) ? factState : fallback.state;
    return { state, reference, recordedAt, pickupConfirmedAt, deliveredAt, events: [] };
  }
  const row = object(value, "Marketplace order delivery");
  const rowState = row.state === undefined ? fallback.state : row.state;
  if (!isDeliveryState(rowState)) fail("Order delivery state is invalid.");
  const events = row.events === undefined || row.events === null
    ? []
    : array(row.events, "Marketplace delivery events", 100).map((entry, index): DeliveryEvent => {
        const event = object(entry, `Marketplace delivery event ${index + 1}`);
        const from = event.fromState;
        if (from !== undefined && from !== null && from !== "" && !isDeliveryState(from)) fail("Delivery event fromState is invalid.");
        return {
          id: text(event.id, "delivery event id", 64),
          action: remoteDeliveryEventType(event.action ?? event.eventType ?? event.type),
          fromState: typeof from === "string" && from ? from : null,
          toState: isDeliveryState(event.toState) ? event.toState : fail("Delivery event toState is invalid."),
          reference: event.reference === undefined || event.reference === null ? null : text(event.reference, "delivery event reference", 128),
          occurredAt: iso(event.occurredAt, "delivery event occurredAt")!,
          actorId: event.actorId === undefined || event.actorId === null ? null : text(event.actorId, "delivery event actorId", 64),
          source: optionalText(event.source, "delivery event source", 100, "marketplace"),
          idempotencyKey: text(event.idempotencyKey, "delivery event idempotencyKey", 128),
          reason: optionalText(event.reason, "delivery event reason", 250),
        };
      });
  const reference = facts.reference !== undefined ? nullableText(facts.reference, "delivery booking reference") : row.reference === undefined || row.reference === null ? null : text(row.reference, "delivery booking reference", 128);
  const recordedAt = facts.recordedAt !== undefined ? nullableIso(facts.recordedAt, "delivery recordedAt") : iso(row.recordedAt, "delivery recordedAt", true);
  const pickupConfirmedAt = facts.pickupConfirmedAt !== undefined ? nullableIso(facts.pickupConfirmedAt, "delivery pickupConfirmedAt") : iso(row.pickupConfirmedAt, "delivery pickupConfirmedAt", true);
  const deliveredAt = facts.deliveredAt !== undefined ? nullableIso(facts.deliveredAt, "delivery deliveredAt") : iso(row.deliveredAt, "delivery deliveredAt", true);
  const factState = deliveryFactState({ reference, recordedAt, pickupConfirmedAt, deliveredAt });
  const state = factState && ["NOT_STARTED", "UNVERIFIED"].includes(rowState) ? factState : rowState;
  const delivery: OrderDelivery = { state, reference, recordedAt, pickupConfirmedAt, deliveredAt, events };
  // A canonical paired OUT_FOR_DELIVERY row means the food has left the kitchen:
  // that is a real pickup fact. Delivery stays unconfirmed until CONFIRM_DELIVERY.
  // POS and pickup rows keep the honest fallback; no rider, ETA or live location
  // is ever invented.
  if (order.status === "out_for_delivery") {
    if (order.fulfilment === "delivery" && order.fulfilmentChannel === "MERCHANT_APP") return { ...delivery, state: "PICKED_UP" };
    if (order.fulfilment !== "delivery" || order.fulfilmentChannel !== "MERCHANT_APP") return { ...delivery, state: "UNVERIFIED" };
  }
  return delivery;
}

function nullableText(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  return text(value, label, 128);
}

function parseRemoteAllowedActions(value: unknown): DeliveryAction[] | undefined {
  if (value === undefined || value === null) return undefined;
  return array(value, "Marketplace allowed actions", DELIVERY_ACTIONS.length)
    .map((entry, index) => {
      if (!isDeliveryAction(entry)) fail(`Marketplace allowed action ${index + 1} is invalid.`);
      return entry;
    });
}

/**
 * Canonical paired MERCHANT_APP OUT_FOR_DELIVERY rows are picked up.
 * CONFIRM_DELIVERY is always valid; CANCEL is added only when upstream
 * explicitly publishes it. Stale actions such as RECORD_BOOKING/CONFIRM_PICKUP
 * are ignored, and legacy/DIRECT rows stay display-only. POS stays ignored.
 *
 * Rider-managed deliveries are advanced by signed rider events, so the merchant
 * never sees (or can send) the manual pickup/delivery actions even if an older
 * upstream still advertises them.
 */
const RIDER_OWNED_DELIVERY_ACTIONS: readonly DeliveryAction[] = ["RECORD_BOOKING", "CONFIRM_PICKUP", "CONFIRM_DELIVERY"];

function pairedDeliveryActions(
  status: OrderStatus,
  fulfilment: "pickup" | "delivery",
  delivery: OrderDelivery,
  channel: FulfilmentChannel,
  remoteAllowed: DeliveryAction[] | undefined,
  riderManaged = false,
): DeliveryAction[] {
  if (channel === "POS") return [];
  if (riderManaged) {
    const upstream = remoteAllowed ?? [];
    return upstream.filter((action) => !RIDER_OWNED_DELIVERY_ACTIONS.includes(action));
  }
  if (status === "out_for_delivery") {
    if (fulfilment !== "delivery" || channel !== "MERCHANT_APP") return [];
    const actions: DeliveryAction[] = ["CONFIRM_DELIVERY"];
    if (remoteAllowed?.includes("CANCEL")) actions.push("CANCEL");
    return actions;
  }
  return remoteAllowed ?? allowedActions({ status, fulfilment, delivery, fulfilmentChannel: channel });
}

export function parseRemoteFulfilmentChannel(value: unknown): FulfilmentChannel | undefined {
  if (value === undefined || value === null) return undefined;
  if (!(FULFILMENT_CHANNELS as readonly string[]).includes(String(value))) fail("Marketplace fulfilment channel is invalid.");
  return value as FulfilmentChannel;
}

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

type RemoteOrderFallback = {
  id?: string;
  status?: OrderStatus;
  fulfilment?: "pickup" | "delivery";
  fulfilmentChannel?: FulfilmentChannel;
  addressText?: string;
  customerPhone?: string;
};

/** Empty/null top-level fields are absent, so a nested `delivery` value can still be used. */
function presentFact(value: unknown): unknown {
  return value === undefined || value === null || value === "" ? undefined : value;
}

/** Top-level delivery facts standardized on the Marketplace paired order DTO. */
function remoteDeliveryFacts(row: Record<string, unknown>): RemoteDeliveryFacts {
  return {
    reference: presentFact(row.deliveryBookingReference),
    recordedAt: presentFact(row.deliveryRecordedAt),
    pickupConfirmedAt: presentFact(row.deliveryPickupConfirmedAt),
    deliveredAt: presentFact(row.deliveryDeliveredAt),
  };
}

function preserveCustomerPhone(result: Partial<Order>, row: Record<string, unknown>, fallback: RemoteOrderFallback) {
  if (fallback.customerPhone !== undefined) result.customerPhone = fallback.customerPhone;
  if ("phone" in row || "customerPhone" in row) {
    const phone = optionalCustomerPhone(row.phone ?? row.customerPhone, "customer phone");
    if (phone) result.customerPhone = phone;
    else delete result.customerPhone;
  }
}

/** The only fields Merchant is allowed to send to a paired order action. */
export function serializeOrderAction(input: {
  orderCode: unknown; expectedStatus: unknown; action: unknown;
  idempotencyKey?: unknown; reference?: unknown; occurredAt?: unknown;
  prepMinutes?: unknown; reason?: unknown;
  deliveryOtp?: unknown; otpExpiresAt?: unknown;
}) {
  const forbidden = ["paymentStatus", "amount", "amountPaise", "total", "totalCents", "trackingTokenHash", "restaurantId", "businessId", "phone", "customerPhone"];
  if (forbidden.some((key) => key in input)) fail("Marketplace order actions cannot change payment or tenant fields.");
  const orderCode = text(input.orderCode, "orderCode", 64, ORDER_CODE);
  const legacyExpected = isLegacyDeliveryStatus(input.expectedStatus);
  if (legacyExpected && input.action !== "CONFIRM_DELIVERY" && input.action !== "CANCEL") {
    fail("expectedStatus OUT_FOR_DELIVERY is legacy and read-only.");
  }
  let expectedStatus: string;
  if (legacyExpected) expectedStatus = "OUT_FOR_DELIVERY";
  else {
    if (!isMarketplaceKitchenStatus(input.expectedStatus)) fail("expectedStatus is invalid.");
    expectedStatus = input.expectedStatus;
  }
  if (!isDeliveryAction(input.action)) fail("action is invalid.");
  const idempotencyKey = text(input.idempotencyKey, "idempotencyKey", 128, IDEMPOTENCY_KEY);
  const reference = input.reference === undefined || input.reference === null || input.reference === ""
    ? undefined
    : text(input.reference, "reference", 128);
  const occurredAt = input.occurredAt === undefined || input.occurredAt === null ? undefined : iso(input.occurredAt, "occurredAt")!;
  const prepMinutes = input.action === "ACCEPT" ? integer(input.prepMinutes, "prepMinutes", 5, 180) : undefined;
  const reason = input.reason === undefined || input.reason === null || input.reason === ""
    ? undefined
    : text(input.reason, "reason", 250);
  // The current Rider dropoff OTP, when the task already has a rider. The
  // customer reads it on the Marketplace tracking page and tells it to the
  // rider. Absent until a rider is assigned; never blocks the order action.
  const deliveryOtp = input.deliveryOtp === undefined || input.deliveryOtp === null
    ? undefined
    : text(input.deliveryOtp, "deliveryOtp", 6, /^\d{6}$/);
  const otpExpiresAt = input.otpExpiresAt === undefined || input.otpExpiresAt === null
    ? undefined
    : iso(input.otpExpiresAt, "otpExpiresAt")!;
  return {
    orderCode,
    expectedStatus,
    action: input.action,
    idempotencyKey,
    ...(reference === undefined ? {} : { reference }),
    ...(occurredAt === undefined ? {} : { occurredAt }),
    ...(prepMinutes === undefined ? {} : { prepMinutes }),
    ...(reason === undefined ? {} : { reason }),
    ...(deliveryOtp === undefined ? {} : { deliveryOtp }),
    ...(otpExpiresAt === undefined ? {} : { otpExpiresAt }),
  };
}

/** Small mutation responses are parsed with the same delivery rules as the full list. */
export function parseRemoteOrderAction(payload: unknown, fallback: RemoteOrderFallback = {}): Partial<Order> {
  const root = object(payload, "Marketplace order action response");
  const row = object(root.order, "updated order");
  const code = text(row.code ?? fallback.id, "order code", 64, ORDER_CODE);
  const status = row.status === undefined ? fallback.status : remoteStatus(row.status);
  if (!status) fail("updated order is missing its status.");
  const fulfilment = row.fulfilment === undefined
    ? fallback.fulfilment
    : row.fulfilment === "pickup" || row.fulfilment === "delivery" ? row.fulfilment : fail("fulfilment is invalid.");
  const result: Partial<Order> = {
    id: code,
    status,
    updatedAt: iso(row.statusUpdatedAt, "order statusUpdatedAt")!,
  };
  if (fulfilment) result.fulfilment = fulfilment;
  if (row.prepMinutes !== undefined && row.prepMinutes !== null) result.prepMinutes = integer(row.prepMinutes, "prepMinutes", 0, 180);
  if (typeof row.rejectionReason === "string") result.rejectionReason = text(row.rejectionReason, "rejectionReason", 250);
  if (row.addressText !== undefined) result.deliveryAddress = optionalText(row.addressText, "addressText", 500);
  else if (fallback.addressText !== undefined) result.deliveryAddress = fallback.addressText;
  const channel = parseRemoteFulfilmentChannel(row.fulfilmentChannel) ?? fallback.fulfilmentChannel ?? "MERCHANT_APP";
  result.fulfilmentChannel = channel;
  result.delivery = parseRemoteDelivery(row.delivery, { status, fulfilment: fulfilment ?? "delivery", fulfilmentChannel: channel }, remoteDeliveryFacts(row));
  const remoteAllowed = parseRemoteAllowedActions(row.allowedActions);
  if (typeof row.riderManaged === "boolean") result.riderManaged = row.riderManaged;
  result.allowedActions = pairedDeliveryActions(status, fulfilment ?? "delivery", result.delivery, channel, remoteAllowed, row.riderManaged === true);
  // The paired mutation response carries the authoritative delivery facts the
  // Merchant server needs to register a Rider task at accept time.
  if (row.customerName !== undefined) result.customerName = optionalText(row.customerName, "customer name", 120, "Guest") || "Guest";
  if (row.instructions !== undefined) result.customerNote = optionalText(row.instructions, "customer note", 500);
  if (row.paymentMethod !== undefined) result.paymentMethod = optionalText(row.paymentMethod, "payment method", 40, "online").toLowerCase();
  if (row.totalCents !== undefined) result.total = integer(row.totalCents, "order total", 0, 2_147_483_647);
  // Item count only shapes Rider's display and is clamped by the payload
  // builder. Ignore a malformed value instead of failing a committed accept.
  if (typeof row.itemCount === "number" && Number.isFinite(row.itemCount)) {
    result.itemCount = Math.max(1, Math.min(200, Math.trunc(row.itemCount)));
  }
  const dropoffLatitude = optionalCoordinate(row.deliveryLatitude, -90, 90);
  const dropoffLongitude = optionalCoordinate(row.deliveryLongitude, -180, 180);
  if (dropoffLatitude !== undefined && dropoffLongitude !== undefined) {
    result.deliveryLatitude = dropoffLatitude;
    result.deliveryLongitude = dropoffLongitude;
  }
  preserveCustomerPhone(result, row, fallback);
  return result;
}

function parseRemoteOrder(value: unknown, businessId: string): Order {
  const row = object(value, "Marketplace order");
  const code = text(row.code, "order code", 64, ORDER_CODE);
  const feedback = normalizeRemoteFeedback(row);
  const items = array(row.items, "order items", 100).map((entry, index) => {
    const item = object(entry, `order item ${index + 1}`);
    const quantity = integer(item.quantity, `order item ${index + 1} quantity`, 1, 1000);
    const unitPrice = integer(item.priceCents, `order item ${index + 1} priceCents`, 0, 10_000_000);
    const modifiers = item.modifiers === undefined ? [] : array(item.modifiers, "order modifiers", 50).map((entry, modifierIndex) => {
      const modifier = object(entry, `modifier ${modifierIndex + 1}`);
      return {
        name: text(modifier.name, "modifier name", 120),
        quantity: integer(modifier.quantity, "modifier quantity", 1, 100),
        priceCents: integer(modifier.priceCents, "modifier priceCents", -10_000_000, 10_000_000),
      };
    });
    const lineTotal = unitPrice * quantity + modifiers.reduce((sum, modifier) => sum + modifier.priceCents * modifier.quantity, 0);
    return { id: `${code}-${index}`, name: text(item.name, "order item name", 120), quantity, unitPrice, lineTotal, modifiers };
  });
  const fulfilment = row.fulfilment === "pickup" || row.fulfilment === "delivery" ? row.fulfilment : fail("Order fulfilment is invalid.");
  const status = remoteStatus(row.status);
  const channel = parseRemoteFulfilmentChannel(row.fulfilmentChannel) ?? "MERCHANT_APP";
  const delivery = parseRemoteDelivery(row.delivery, { status, fulfilment, fulfilmentChannel: channel }, remoteDeliveryFacts(row));
  const remoteAllowed = parseRemoteAllowedActions(row.allowedActions);
  const riderManaged = row.riderManaged === true;
  const order: Order = {
    // Paired order codes are alphanumeric; the UI renders orderNumber verbatim.
    id: code, orderNumber: code as unknown as number, businessId,
    customerName: optionalText(row.customerName, "customer name", 120, "Guest") || "Guest",
    customerNote: optionalText(row.instructions, "customer note", 500),
    total: integer(row.totalCents, "order total", 0, 2_147_483_647),
    status,
    fulfilment,
    delivery,
    allowedActions: pairedDeliveryActions(status, fulfilment, delivery, channel, remoteAllowed, riderManaged),
    riderManaged,
    fulfilmentChannel: channel,
    deliveryAddress: optionalText(row.addressText, "delivery address", 500),
    deliveryLatitude: optionalCoordinate(row.deliveryLatitude, -90, 90) ?? null,
    deliveryLongitude: optionalCoordinate(row.deliveryLongitude, -180, 180) ?? null,
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    paymentStatus: optionalText(row.paymentStatus, "payment status", 40, "unpaid").toLowerCase(),
    paymentMethod: optionalText(row.paymentMethod, "payment method", 40, "online").toLowerCase(),
    prepMinutes: nullableInteger(row.prepMinutes, "prepMinutes", 0, 180),
    rejectionReason: row.rejectionReason === undefined || row.rejectionReason === null ? "" : text(row.rejectionReason, "rejectionReason", 250),
    createdAt: iso(row.createdAt, "order createdAt")!,
    updatedAt: iso(row.statusUpdatedAt, "order statusUpdatedAt")!,
    items,
    offerId: null,
    offerCode: optionalText(row.offerCode ?? row.promoCode, "offer code", 40),
    discount: integer(row.discountCents ?? 0, "order discount", 0, 2_147_483_647),
    rating: feedback?.rating ?? null,
    review: feedback?.review ?? "",
    feedbackAt: feedback?.feedbackAt ?? null,
    merchantResponse: feedback?.merchantResponse ?? "",
    merchantRespondedAt: feedback?.merchantRespondedAt ?? null,
  };
  preserveCustomerPhone(order, row, {});
  return order;
}

export function parseRemoteOrders(payload: unknown, businessId: string): { orders: Order[]; hasMore: boolean; page: number } {
  const root = object(payload, "Marketplace orders response");
  if (root.ok !== true) fail("Marketplace order list request failed.");
  const orders = array(root.orders, "Marketplace orders", 50).map((value) => parseRemoteOrder(value, businessId));
  const hasMore = bool(root.hasMore, "hasMore");
  return { orders, hasMore, page: integer(root.page ?? 1, "page", 1, 1000) };
}

/** Normalize the small `order` object returned by Marketplace status/fulfilment PATCHes. */
export function parseRemoteOrderMutation(payload: unknown, fallback: RemoteOrderFallback = {}): Partial<Order> {
  const root = object(payload, "Marketplace order response");
  const row = object(root.order, "updated order");
  const code = text(row.code ?? fallback.id, "order code", 64, ORDER_CODE);
  const result: Partial<Order> = {
    id: code,
    status: row.status === undefined ? fallback.status : remoteStatus(row.status),
    updatedAt: iso(row.statusUpdatedAt, "order statusUpdatedAt")!,
  };
  if (row.prepMinutes !== undefined && row.prepMinutes !== null) result.prepMinutes = integer(row.prepMinutes, "prepMinutes", 0, 180);
  if (typeof row.rejectionReason === "string") result.rejectionReason = text(row.rejectionReason, "rejectionReason", 250);
  if (row.fulfilment !== undefined) result.fulfilment = row.fulfilment === "pickup" || row.fulfilment === "delivery" ? row.fulfilment : fail("fulfilment is invalid.");
  if (row.addressText !== undefined) result.deliveryAddress = optionalText(row.addressText, "addressText", 500);
  else if (fallback.addressText !== undefined) result.deliveryAddress = fallback.addressText;
  if (!result.status) fail("updated order is missing its status.");
  const channel = parseRemoteFulfilmentChannel(row.fulfilmentChannel) ?? fallback.fulfilmentChannel ?? "MERCHANT_APP";
  result.fulfilmentChannel = channel;
  const fulfilment = result.fulfilment ?? "delivery";
  result.delivery = parseRemoteDelivery(row.delivery, { status: result.status, fulfilment, fulfilmentChannel: channel }, remoteDeliveryFacts(row));
  const remoteAllowed = parseRemoteAllowedActions(row.allowedActions);
  if (typeof row.riderManaged === "boolean") result.riderManaged = row.riderManaged;
  result.allowedActions = pairedDeliveryActions(result.status, fulfilment, result.delivery, channel, remoteAllowed, row.riderManaged === true);
  preserveCustomerPhone(result, row, fallback);
  return result;
}

export function parseRemotePairing(payload: unknown): { accessToken: string; restaurant: { id: number; name: string; slug: string } } {
  const root = object(payload, "Marketplace pairing response");
  if (root.ok !== true) fail("Marketplace pairing failed.");
  return {
    accessToken: text(root.accessToken, "accessToken", 500),
    restaurant: {
      id: integer(root.restaurant && (root.restaurant as Record<string, unknown>).id, "restaurant id", 1, 2_147_483_647),
      name: text((root.restaurant as Record<string, unknown>).name, "restaurant name", 120),
      slug: text((root.restaurant as Record<string, unknown>).slug, "restaurant slug", 120, /^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    },
  };
}

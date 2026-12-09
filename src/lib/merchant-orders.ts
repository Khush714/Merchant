/**
 * Shared order-list loader for the standalone `/orders` route and the combined
 * `/workspace` route. Keep auth, rate limiting and query parsing expectations
 * aligned: both callers pass the resolved business and the URL search params.
 */
import { and, desc, eq, gte, inArray, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { localStatusToMarketplace } from "@/lib/delivery-workflow.ts";
import {
  getMarketplaceLink, marketplaceFetch, parseMarketplaceResponse, parseRemoteOrders,
} from "@/lib/marketplace-bridge";
import { loadLocalOrdersForDto } from "@/lib/local-order";
import { ApiError } from "@/lib/server";
import type { Order } from "@/lib/types";

const statuses = ["new", "accepted", "preparing", "ready", "out_for_delivery", "completed", "rejected", "cancelled"];

export type MerchantOrdersPayload = { orders: Order[]; hasMore: boolean; page: number };

export async function loadMerchantOrders(
  business: Pick<import("@/lib/types").Business, "id">,
  params: URLSearchParams,
): Promise<MerchantOrdersPayload> {
  const status = params.get("status") || "active";
  const search = (params.get("search") || "").trim().slice(0, 20);
  const marketplaceLink = await getMarketplaceLink(business.id);
  if (marketplaceLink) {
    const remoteStatus = status === "feedback" ? "all"
      : status === "new" ? "PLACED"
      : status === "cancelled" ? "cancelled"
      : status === "active" || status === "all" ? status
      : localStatusToMarketplace(status) ?? status;
    const remoteParams = new URLSearchParams({ status: remoteStatus, page: String(Math.max(1, Math.min(1000, Number(params.get("page")) || 1))), limit: String(Math.max(1, Math.min(50, Number(params.get("limit")) || 20))) });
    if (search) remoteParams.set("search", search);
    const from = params.get("from"), to = params.get("to");
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) remoteParams.set("from", from);
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) remoteParams.set("to", to);
    const remote = await marketplaceFetch(business.id, `/api/integration/merchant/orders?${remoteParams}`);
    const parsed = parseMarketplaceResponse(remote, (payload) => parseRemoteOrders(payload, business.id));
    const mapped = status === "feedback" ? parsed.orders.filter((order) => order.feedbackAt) : parsed.orders;
    return { orders: mapped, hasMore: parsed.hasMore, page: parsed.page };
  }
  const page = Math.max(1, Math.min(1000, Number(params.get("page")) || 1));
  const limit = Math.max(1, Math.min(50, Number(params.get("limit")) || 20));
  const filters: SQL[] = [eq(orders.businessId, business.id)];
  if (status === "active") filters.push(inArray(orders.status, ["new", "accepted", "preparing", "ready", "out_for_delivery"]));
  else if (status === "cancelled") filters.push(inArray(orders.status, ["cancelled", "rejected"]));
  else if (status === "feedback") filters.push(isNotNull(orders.feedbackAt));
  else if (status !== "all") { if (!statuses.includes(status)) throw new ApiError("Invalid status."); filters.push(eq(orders.status, status)); }
  if (search) filters.push(sql`${orders.orderNumber}::text LIKE ${`%${search.replace(/[^0-9]/g, "")}%`}`);
  const from = params.get("from"), to = params.get("to");
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) filters.push(gte(orders.createdAt, new Date(`${from}T00:00:00+05:30`)));
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) filters.push(lt(orders.createdAt, new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86400000)));
  const rows = await db.select().from(orders).where(and(...filters)).orderBy(desc(orders.createdAt)).limit(limit + 1).offset((page - 1) * limit);
  const hasMore = rows.length > limit, selected = rows.slice(0, limit);
  return { orders: await loadLocalOrdersForDto(business.id, selected), hasMore, page };
}

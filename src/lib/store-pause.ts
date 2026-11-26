/**
 * One implementation of "stop taking new orders, keep the existing ones".
 *
 * The quick pause and the richer closure form share these helpers so a paired
 * outlet always sends the same upstream payload, whichever control was used.
 * `isOpen` is deliberately left alone when pausing: a timed pause expires on
 * its own without a cron and restores the merchant's base switch.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { businesses } from "@/db/schema";
import { cleanClosureReason, parseClosureUntil, parseQuickPauseMinutes } from "@/lib/closure";
import { getMarketplaceLink, marketplaceFetch, parseMarketplaceResponse } from "@/lib/marketplace-bridge";
import { applyRemoteRestaurant, parseRemoteRestaurantResponse } from "@/lib/marketplace-payload";
import { ApiError } from "@/lib/server";
import { logError } from "@/lib/telemetry";

type BusinessRow = typeof businesses.$inferSelect;
export type PauseInput = { closed: boolean; reason?: unknown; minutes?: unknown; until?: unknown };

/** Pure validation shared by the settings form and the quick-pause endpoint. */
export function parseStorePause(input: PauseInput, now = new Date()): { reason: string; until: string | null } {
  let reason = "";
  let until: string | null = null;
  try {
    reason = cleanClosureReason(input.reason);
    if (input.closed) {
      until = input.minutes !== undefined && input.minutes !== null && input.minutes !== ""
        ? parseQuickPauseMinutes(input.minutes, now)
        : parseClosureUntil(input.until, now);
    }
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : "Invalid pause details.");
  }
  if (input.closed && !until && !reason) throw new ApiError("Add a reason or choose how long to pause.");
  return { reason, until };
}

/** Paired writes go upstream first; a failed proxy must leave the local outlet untouched. */
export async function applyStorePause(business: BusinessRow, closed: boolean, reason: string, until: string | null) {
  const link = await getMarketplaceLink(business.id);
  // Pausing must stop the canonical Marketplace from creating orders, even if
  // that deployment does not understand closureUntil. isActive is the one hard
  // stop it always honours. The base switch is never rewritten: resuming a
  // merchant who had already closed the store must keep isActive false.
  const isOpen = business.isOpen;
  const upstreamActive = closed ? false : isOpen;
  if (isOpen && business.approvalStatus !== "approved" && !link) {
    throw new ApiError("Your listing must be approved before it can accept orders.", 403);
  }
  const remote = link
    ? parseMarketplaceResponse(
      await marketplaceFetch(business.id, "/api/integration/merchant/business", {
        method: "PATCH",
        body: JSON.stringify({
          isActive: upstreamActive,
          closureReason: reason,
          closureUntil: until,
          scheduledLeaves: business.scheduledLeaves ?? [],
        }),
      }),
      parseRemoteRestaurantResponse,
    )
    : null;
  const [updated] = await db.update(businesses).set({
    isOpen,
    closureReason: reason,
    closureUntil: until ? new Date(until) : null,
    updatedAt: new Date(),
  }).where(eq(businesses.id, business.id)).returning();
  return remote ? applyRemoteRestaurant(updated, remote) : updated;
}

/**
 * Lazy auto-resume, so no cron is needed. Merchant reads call this: once a timed
 * pause has elapsed, the base switch is already online locally, so we push the
 * matching "accepting orders" state to the canonical Marketplace and clear the
 * overlay. A failed upstream call leaves the overlay for the next poll to retry.
 */
export async function reconcileExpiredPause(business: BusinessRow): Promise<BusinessRow> {
  if (!business.closureUntil) return business;
  const until = new Date(business.closureUntil).getTime();
  if (!Number.isFinite(until) || until > Date.now()) return business;
  if (await getMarketplaceLink(business.id)) {
    try {
      await parseMarketplaceResponse(
        await marketplaceFetch(business.id, "/api/integration/merchant/business", {
          method: "PATCH",
          body: JSON.stringify({
            isActive: business.isOpen,
            closureReason: "",
            closureUntil: null,
            scheduledLeaves: business.scheduledLeaves ?? [],
          }),
        }),
        parseRemoteRestaurantResponse,
      );
    } catch (error) {
      logError("store_pause.auto_resume_failed", error, { businessId: business.id });
      return business;
    }
  }
  const [updated] = await db.update(businesses).set({
    closureReason: "", closureUntil: null, updatedAt: new Date(),
  }).where(eq(businesses.id, business.id)).returning();
  return updated;
}

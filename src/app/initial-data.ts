import type { Business, BusinessType } from "@/lib/types";
import { cookies } from "next/headers";
import { db } from "@/db";
import { businesses, orders, sessions, staffMembers, users } from "@/db/schema";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { sha256 } from "@/lib/server";
import { getMarketplaceLink } from "@/lib/marketplace-bridge";
import { loadMerchantOverview } from "@/lib/merchant-overview";
import { loadMerchantOrders } from "@/lib/merchant-orders";
import { reconcileExpiredPause } from "@/lib/store-pause";
import { can, isStaffRole, type AppRole } from "@/lib/roles";
import { cacheGet, cacheSet, merchantCacheKey } from "@/lib/cache";
import { FEEDBACK_WINDOW_DAYS } from "@/lib/feedback";

const COOKIE = "savour_session";
const SESSION_IDLE_SECONDS = 60 * 60 * 24 * 30;
const SESSION_ABSOLUTE_SECONDS = 60 * 60 * 24 * 90;
const SESSION_RENEW_AFTER_SECONDS = 60 * 60 * 24;

type SessionRecord = {
  tokenHash: string;
  activeBusinessId: string | null;
  user: { id: string; email: string; emailVerified: boolean };
};

type BusinessAccess = { business: typeof businesses.$inferSelect; role: AppRole };

async function resolveSession(): Promise<SessionRecord | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const tokenHash = sha256(token);

  const sessionCacheKey = `session:${tokenHash}`;
  const cached = await cacheGet<SessionRecord>(sessionCacheKey, { memoryTtlSeconds: 5 });
  if (cached) return cached;

  const now = new Date();
  const [result] = await db.select({
    id: users.id,
    email: users.email,
    emailVerifiedAt: users.emailVerifiedAt,
    createdAt: sessions.createdAt,
    expiresAt: sessions.expiresAt,
    activeBusinessId: sessions.activeBusinessId,
  }).from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.tokenHash, tokenHash)).limit(1);
  if (!result) return null;
  const absoluteExpiry = result.createdAt.getTime() + SESSION_ABSOLUTE_SECONDS * 1000;
  if (result.expiresAt <= now || absoluteExpiry <= now.getTime()) {
    await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
    return null;
  }
  if (result.expiresAt.getTime() < now.getTime() + (SESSION_IDLE_SECONDS - SESSION_RENEW_AFTER_SECONDS) * 1000) {
    const expiresAt = new Date(Math.min(now.getTime() + SESSION_IDLE_SECONDS * 1000, absoluteExpiry));
    await db.update(sessions).set({ expiresAt }).where(eq(sessions.tokenHash, tokenHash));
  }
  const sessionRecord: SessionRecord = {
    tokenHash,
    activeBusinessId: result.activeBusinessId,
    user: { id: result.id, email: result.email, emailVerified: result.emailVerifiedAt !== null },
  };
  await cacheSet(sessionCacheKey, sessionRecord, { ttlSeconds: 5, shared: true }).catch(() => {});
  return sessionRecord;
}

function verificationRequired() {
  const raw = (process.env.REQUIRE_EMAIL_VERIFICATION ?? "").trim().toLowerCase();
  if (raw === "true") return true;
  if (raw === "false") return false;
  const emailConfigured = Boolean((process.env.RESEND_API_KEY ?? "").trim() && (process.env.EMAIL_FROM ?? "").trim());
  return process.env.NODE_ENV === "production" && emailConfigured;
}

async function businessForUserOptimized(userId: string, activeBusinessId: string | null): Promise<BusinessAccess | null> {
  if (activeBusinessId) {
    const [owned] = await db.select({ business: businesses, role: sql<AppRole>`'owner'` })
      .from(businesses)
      .where(and(eq(businesses.id, activeBusinessId), eq(businesses.ownerId, userId)))
      .limit(1);
    if (owned) return { business: owned.business, role: owned.role };

    const [staff] = await db.select({ business: businesses, role: staffMembers.role })
      .from(staffMembers)
      .innerJoin(businesses, eq(staffMembers.businessId, businesses.id))
      .where(and(eq(staffMembers.userId, userId), eq(staffMembers.businessId, activeBusinessId), eq(staffMembers.status, "active")))
      .limit(1);
    if (staff) return { business: staff.business, role: isStaffRole(staff.role) ? staff.role : "server" };
  }

  const [ownedFirst] = await db.select({ business: businesses, role: sql<AppRole>`'owner'` })
    .from(businesses)
    .where(eq(businesses.ownerId, userId))
    .orderBy(asc(businesses.createdAt))
    .limit(1);
  if (ownedFirst) return { business: ownedFirst.business, role: ownedFirst.role };

  const [staffFirst] = await db.select({ business: businesses, role: staffMembers.role })
    .from(staffMembers)
    .innerJoin(businesses, eq(staffMembers.businessId, businesses.id))
    .where(and(eq(staffMembers.userId, userId), eq(staffMembers.status, "active")))
    .orderBy(asc(businesses.createdAt))
    .limit(1);
  if (staffFirst) return { business: staffFirst.business, role: isStaffRole(staffFirst.role) ? staffFirst.role : "server" };

  return null;
}

async function businessesForUser(userId: string): Promise<BusinessAccess[]> {
  const owned = await db.select().from(businesses)
    .where(eq(businesses.ownerId, userId)).orderBy(asc(businesses.createdAt));
  const memberships = await db.select({ staff: staffMembers, business: businesses })
    .from(staffMembers)
    .innerJoin(businesses, eq(staffMembers.businessId, businesses.id))
    .where(and(eq(staffMembers.userId, userId), eq(staffMembers.status, "active")))
    .orderBy(asc(businesses.createdAt));
  const access = new Map<string, BusinessAccess>();
  for (const business of owned) access.set(business.id, { business, role: "owner" });
  for (const membership of memberships) {
    if (!access.has(membership.business.id)) {
      access.set(membership.business.id, {
        business: membership.business,
        role: isStaffRole(membership.staff.role) ? membership.staff.role : "server",
      });
    }
  }
  return [...access.values()];
}

async function listingFor(userId: string, activeBusinessId: string | null = null) {
  const [active, available] = await Promise.all([
    businessForUserOptimized(userId, activeBusinessId),
    businessesForUser(userId),
  ]);
  const options: BusinessOption[] = await Promise.all(available.map(async ({ business, role }) => {
    const linked = Boolean(await getMarketplaceLink(business.id));
    return {
      id: business.id,
      name: business.name,
      type: business.type as BusinessOption["type"],
      approvalStatus: linked ? "approved" : business.approvalStatus as BusinessOption["approvalStatus"],
      isOpen: business.isOpen,
      role,
      linked,
    };
  }));
  const business = active
    ? { ...active.business, type: active.business.type as BusinessType, approvalStatus: (options.find((option) => option.id === active.business.id)?.linked ? "approved" : active.business.approvalStatus) as Business["approvalStatus"], closureUntil: active.business.closureUntil?.toISOString() ?? null, createdAt: active.business.createdAt.toISOString(), updatedAt: active.business.updatedAt.toISOString() }
    : null;
  return { business, role: active?.role ?? null, businesses: options };
}

type BusinessOption = {
  id: string;
  name: string;
  type: "restaurant" | "vendor";
  approvalStatus: "draft" | "pending" | "approved" | "rejected";
  isOpen: boolean;
  role: AppRole;
  linked: boolean;
};


export type InitialData = {
  user: { id: string; email: string; emailVerified: boolean } | null;
  business: Business | null;
  role: AppRole | null;
  businesses: BusinessOption[];
  verificationRequired: boolean;
  overview: Awaited<ReturnType<typeof loadMerchantOverview>>["overview"] | null;
  orders: Awaited<ReturnType<typeof loadMerchantOrders>>["orders"] | null;
};

export async function getInitialData(): Promise<InitialData> {
  const session = await resolveSession();
  if (!session) {
    return { user: null, business: null, role: null, businesses: [], verificationRequired: verificationRequired(), overview: null, orders: null };
  }

  const user = session.user;
  if (verificationRequired() && !user.emailVerified) {
    return { user, business: null, role: null, businesses: [], verificationRequired: true, overview: null, orders: null };
  }

  const found = await businessForUserOptimized(user.id, session.activeBusinessId);
  if (!found) {
    return { user, business: null, role: null, businesses: [], verificationRequired: false, overview: null, orders: null };
  }

  const { business, role } = found;
  const listing = await listingFor(user.id, session.activeBusinessId);

  const [overviewPayload, ordersPayload] = await Promise.all([
    loadMerchantOverview(
      { nextUrl: { searchParams: new URLSearchParams() } } as any,
      business,
      role,
      { fresh: true }
    ).catch(() => null),
    loadMerchantOrders(
      business,
      new URLSearchParams({ status: "active", page: "1", limit: "20" })
    ).catch(() => null),
  ]);

  return {
    user,
    business: listing.business,
    role: listing.role,
    businesses: listing.businesses,
    verificationRequired: false,
    overview: overviewPayload?.overview ?? null,
    orders: ordersPayload?.orders ?? null,
  };
}
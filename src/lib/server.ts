import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { cache } from "react";
import { AsyncLocalStorage } from "node:async_hooks";
import { isIP } from "node:net";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { and, asc, desc, eq, lt, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, businesses, sessions, staffMembers, users } from "@/db/schema";
import { can, isStaffRole, type AppRole, type Permission } from "@/lib/roles";
import { isWithinBusinessHours } from "@/lib/service-config";
import { logError, registerLogContextProvider, sanitizeMessage, warn } from "@/lib/telemetry";
import { cacheGet, cacheSet, cacheDelete, merchantCacheKey } from "@/lib/cache";

const scrypt = promisify(scryptCallback);
const COOKIE = "savour_session";
const SESSION_IDLE_SECONDS = 60 * 60 * 24 * 30;
const SESSION_ABSOLUTE_SECONDS = 60 * 60 * 24 * 90;
const SESSION_RENEW_AFTER_SECONDS = 60 * 60 * 24;
const MAX_SESSIONS = 10;

export const BODY_LIMITS = {
  auth: 16 * 1024,
  admin: 8 * 1024,
  business: 32 * 1024,
  menu: 64 * 1024,
  orders: 16 * 1024,
  marketplace: 128 * 1024,
  marketplaceLink: 8 * 1024,
  feedback: 4 * 1024,
  referral: 4 * 1024,
  loyalty: 8 * 1024,
  offers: 16 * 1024,
  staff: 4 * 1024,
  providerEvent: 8 * 1024,
  autoResolve: 8 * 1024,
  compliance: 16 * 1024,
  complianceDocument: 12 * 1024 * 1024,
} as const;

export function sha256(value: string) { return createHash("sha256").update(value).digest("hex"); }
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const hash = await scrypt(password, salt, 64) as Buffer;
  return `${salt}:${hash.toString("hex")}`;
}
export async function verifyPassword(password: string, stored: string) {
  const [salt, hex] = stored.split(":");
  if (!salt || !hex || !/^[a-f0-9]{128}$/.test(hex)) return false;
  const hash = await scrypt(password, salt, 64) as Buffer;
  return timingSafeEqual(hash, Buffer.from(hex, "hex"));
}
function clearSessionCookie(response: NextResponse) {
  response.cookies.set(COOKIE, "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0 });
}
/** Drop expired tokens and keep only the newest sessions so one account cannot accumulate unlimited live sessions. */
async function trimSessions(userId: string) {
  await db.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, new Date())));
  const newest = await db.select({ tokenHash: sessions.tokenHash }).from(sessions)
    .where(eq(sessions.userId, userId)).orderBy(desc(sessions.createdAt)).limit(MAX_SESSIONS);
  if (newest.length < MAX_SESSIONS) return;
  await db.delete(sessions).where(and(eq(sessions.userId, userId), notInArray(sessions.tokenHash, newest.map((session) => session.tokenHash))));
}
export async function createSession(userId: string, response: NextResponse) {
  const token = randomBytes(32).toString("hex");
  // Rotate any token already present in this browser so it cannot survive a fresh sign-in.
  const previous = (await cookies()).get(COOKIE)?.value;
  if (previous) await db.delete(sessions).where(eq(sessions.tokenHash, sha256(previous)));
  await db.insert(sessions).values({ tokenHash: sha256(token), userId, expiresAt: new Date(Date.now() + SESSION_IDLE_SECONDS * 1000) });
  await trimSessions(userId);
  response.cookies.set(COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: SESSION_ABSOLUTE_SECONDS });
}
export async function deleteSession(response: NextResponse) {
  const token = (await cookies()).get(COOKIE)?.value;
  if (token) await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  clearSessionCookie(response);
}
/** Sign out every browser for the current account. */
export async function deleteAllSessions(response: NextResponse) {
  const user = await currentUser();
  if (user) await db.delete(sessions).where(eq(sessions.userId, user.id));
  clearSessionCookie(response);
}
/** Replace the password hash, revoke every existing session and issue a fresh session for this browser. */
export async function changePassword(userId: string, passwordHash: string, response: NextResponse) {
  await db.update(users).set({ passwordHash }).where(eq(users.id, userId));
  await db.delete(sessions).where(eq(sessions.userId, userId));
  await createSession(userId, response);
}
type SessionRecord = {
  tokenHash: string;
  activeBusinessId: string | null;
  user: { id: string; email: string; emailVerified: boolean };
};

const resolveSession = cache(async (): Promise<SessionRecord | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const tokenHash = sha256(token);

  // Try cached session first (short TTL for cross-request reuse)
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
});

export async function currentUser() {
  const session = await resolveSession();
  return session?.user ?? null;
}
export class ApiError extends Error { constructor(message: string, public status = 400, public code?: string) { super(message); } }
/** Marks session-expiry 401s so clients can distinguish them from upstream 401s (e.g. a revoked Marketplace token). */
export const AUTH_REQUIRED_HEADER = "x-savour-auth-required";
/**
 * Verification is required in production whenever email delivery is configured,
 * so an unverified account cannot use the workspace if it can actually verify.
 * An explicit `REQUIRE_EMAIL_VERIFICATION=false` remains an operator escape
 * hatch for local/controlled environments; without Resend the gate stays off
 * by default so accounts are not locked out of a link they cannot receive.
 */
export function verificationRequired() {
  const raw = (process.env.REQUIRE_EMAIL_VERIFICATION ?? "").trim().toLowerCase();
  if (raw === "true") return true;
  if (raw === "false") return false;
  const emailConfigured = Boolean((process.env.RESEND_API_KEY ?? "").trim() && (process.env.EMAIL_FROM ?? "").trim());
  return process.env.NODE_ENV === "production" && emailConfigured;
}
export async function requireUser({ allowUnverified = false }: { allowUnverified?: boolean } = {}) {
  const user = await currentUser();
  if (!user) throw new ApiError("Please sign in to continue.", 401, "AUTH_REQUIRED");
  if (!allowUnverified && verificationRequired() && !user.emailVerified) {
    throw new ApiError("Verify your email before continuing.", 403);
  }
  return user;
}
export type BusinessAccess = { business: typeof businesses.$inferSelect; role: AppRole };

/** Every outlet this account can open, as an owner or as an active staff member. Ownership wins on overlap. */
export async function businessesForUser(userId: string): Promise<BusinessAccess[]> {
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

/** Resolve the active outlet, falling back to the account's first available outlet for older sessions. */
export async function businessForUser(userId: string, preferredBusinessId?: string | null): Promise<BusinessAccess | null> {
  const available = await businessesForUser(userId);
  if (!available.length) return null;
  return (preferredBusinessId && available.find((entry) => entry.business.id === preferredBusinessId)) || available[0];
}

/**
 * Optimized single-query version of businessForUser for requireBusiness.
 * Fetches the business and role in one query using the session's activeBusinessId.
 */
async function businessForUserOptimized(userId: string, activeBusinessId: string | null): Promise<BusinessAccess | null> {
  // First try the active business from the session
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

  // Fallback: get first available business (owner or staff)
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

/** Browser-scoped outlet selection. Never derived from a client-supplied id on ordinary requests. */
export async function sessionContext() {
  const session = await resolveSession();
  return session ? { tokenHash: session.tokenHash, activeBusinessId: session.activeBusinessId } : null;
}

/** Switches only this browser session; the business must already have been authorised by the caller. */
export async function setActiveBusinessForSession(businessId: string) {
  const session = await resolveSession();
  if (!session) throw new ApiError("Please sign in to continue.", 401, "AUTH_REQUIRED");
  await db.update(sessions).set({ activeBusinessId: businessId }).where(eq(sessions.tokenHash, session.tokenHash));
  await cacheDelete(`session:${session.tokenHash}`, { shared: true }).catch(() => {});
}

export async function requireBusiness(permission?: Permission) {
  const session = await resolveSession();
  if (!session) throw new ApiError("Please sign in to continue.", 401, "AUTH_REQUIRED");
  if (verificationRequired() && !session.user.emailVerified) {
    throw new ApiError("Verify your email before continuing.", 403);
  }
  const found = await businessForUserOptimized(session.user.id, session.activeBusinessId);
  if (!found) throw new ApiError("Finish setting up your business first.", 404);
  if (permission && !can(found.role, permission)) {
    await recordAudit({ event: "staff.permission_denied", outcome: "denied", userId: session.user.id, businessId: found.business.id, detail: { permission, role: found.role } });
    throw new ApiError("Your role doesn't allow this action.", 403);
  }
  return { user: session.user, business: found.business, role: found.role };
}
export function sameOrigin(request: NextRequest) {
  requestContext(request);
  const origin = request.headers.get("origin");
  if (!origin) {
    // Browsers send Origin on unsafe requests, but a forged fetch can omit it.
    // Sec-Fetch-Site is browser-controlled and closes that gap for modern
    // browsers without breaking non-browser clients and health probes.
    if (request.headers.get("sec-fetch-site") === "cross-site") throw new ApiError("Invalid request origin.", 403);
    return;
  }
  let originUrl: URL;
  try { originUrl = new URL(origin); } catch { throw new ApiError("Invalid request origin.", 403); }
  const canonical = (process.env.APP_ORIGIN ?? "").trim();
  if (canonical) {
    let canonicalUrl: URL;
    try { canonicalUrl = new URL(canonical); } catch { throw new ApiError("APP_ORIGIN is not configured correctly.", 500); }
    if (originUrl.origin !== canonicalUrl.origin) throw new ApiError("Invalid request origin.", 403);
    return;
  }
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (host && originUrl.host !== host) throw new ApiError("Invalid request origin.", 403);
}
const VALID_REQUEST_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const generatedRequestIds = new WeakMap<NextRequest, string>();
type RequestLogContext = { requestId: string; method: string; path: string; ipHash: string; userAgentHash?: string };
const requestLogStorage = new AsyncLocalStorage<RequestLogContext>();
registerLogContextProvider(() => requestLogStorage.getStore());

export function getRequestContext() {
  return requestLogStorage.getStore();
}

/** Correlation fields for structured logs and audit rows. Nothing here is a raw header value. */
function requestContext(request: NextRequest) {
  const suppliedId = request.headers.get("x-request-id")?.trim() ?? "";
  const validSuppliedId = VALID_REQUEST_ID.test(suppliedId) ? suppliedId : "";
  let requestId = validSuppliedId || generatedRequestIds.get(request) || "";
  if (!requestId) {
    requestId = randomBytes(12).toString("hex");
    generatedRequestIds.set(request, requestId);
  }
  const userAgent = request.headers.get("user-agent") ?? "";
  const ctx: RequestLogContext = {
    requestId,
    method: request.method,
    path: request.nextUrl.pathname,
    ipHash: sha256(clientIp(request)),
    ...(userAgent ? { userAgentHash: sha256(userAgent) } : {}),
  };
  // Make requestId available to downstream logs even when callers don't pass request explicitly.
  requestLogStorage.enterWith(ctx);
  return ctx;
}

/** Only scalar values survive, and secret-looking keys are redacted before persistence. */
function safeDetail(detail: Record<string, unknown> = {}) {
  const safe: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(detail).slice(0, 20)) {
    if (/pass(word)?|secret|token|code|authorization|cookie|key/i.test(key)) {
      safe[key] = "[redacted]";
    } else if (typeof value === "string") {
      safe[key] = value.slice(0, 200);
    } else if (typeof value === "number" && Number.isFinite(value)) {
      safe[key] = value;
    } else if (typeof value === "boolean" || value === null) {
      safe[key] = value;
    }
  }
  return safe;
}

/** Security events are recorded explicitly at the decision point, never inferred from a response. */
export async function recordAudit({ request, event, outcome, userId, businessId, email, detail }: {
  request?: NextRequest;
  event: string;
  outcome: "success" | "failure" | "denied";
  userId?: string | null;
  businessId?: string | null;
  email?: string | null;
  detail?: Record<string, unknown>;
}) {
  const context = request ? requestContext(request) : undefined;
  try {
    await db.insert(auditLogs).values({
      event,
      outcome,
      requestId: context?.requestId ?? null,
      actorUserId: userId ?? null,
      actorEmailHash: email ? sha256(email.trim().toLowerCase()) : null,
      businessId: businessId ?? null,
      ipHash: context?.ipHash ?? null,
      userAgentHash: context?.userAgentHash ?? null,
      detail: safeDetail(detail),
    });
  } catch (error) {
    // The trail must not take down a request, but a write failure is itself reportable.
    logError("audit.write_failed", error, { event, outcome });
  }
}

const RATE_LIMIT_ERROR_SAMPLE_RATE = 0.1;
export function fail(error: unknown, request?: NextRequest) {
  const context = request ? requestContext(request) : getRequestContext();
  const headers = new Headers(error instanceof ApiError && error.code === "AUTH_REQUIRED" ? { [AUTH_REQUIRED_HEADER]: "1" } : undefined);
  if (context?.requestId) headers.set("x-request-id", context.requestId);
  if (error instanceof ApiError) {
    // 429s can be generated by scanners and retries; keep visibility without flooding the drain.
    if (error.status !== 429 || Math.random() < RATE_LIMIT_ERROR_SAMPLE_RATE) {
      warn("api.expected_error", {
        ...(context ?? {}),
        status: error.status,
        ...(error.code ? { code: error.code } : {}),
        message: sanitizeMessage(error.message).slice(0, 300),
      });
    }
    return NextResponse.json(
      { error: error.message, ...(error.code ? { code: error.code } : {}), ...(context?.requestId ? { requestId: context.requestId } : {}) },
      { status: error.status, headers },
    );
  }
  logError("api.unhandled_error", error, context ?? {});
  return NextResponse.json(
    { error: "Something went wrong. Please try again.", ...(context?.requestId ? { requestId: context.requestId } : {}) },
    { status: 500, headers },
  );
}
const attempts = new Map<string, { count: number; until: number }>();
const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL ?? "").trim().replace(/\/$/, "");
const UPSTASH_TOKEN = (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "").trim();
const SHARED_RATE_LIMIT = Boolean(UPSTASH_URL && UPSTASH_TOKEN);
let warnedAboutMemoryLimiter = false;
const RATE_LIMIT_SCRIPT = `local current = redis.call("INCR", KEYS[1])
if current == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end
return current`;

/** Only trust a client-IP header that a trusted proxy overwrites. Vercel injects x-vercel-forwarded-for. */
function clientIp(request: NextRequest) {
  const configuredHeader = (process.env.TRUSTED_PROXY_IP_HEADER ?? "").trim();
  const header = configuredHeader || (process.env.VERCEL ? "x-vercel-forwarded-for" : "");
  if (!header) return process.env.NODE_ENV === "production" ? "untrusted" : "local";
  const candidate = request.headers.get(header)?.split(",")[0]?.trim() ?? "";
  return isIP(candidate) ? candidate : "unknown";
}
/** Returns true when this request crossed the limit; the caller records and returns the 429. */
function memoryRateLimit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.until < now) {
    attempts.set(key, { count: 1, until: now + windowMs });
  } else if (entry.count >= max) {
    return true;
  } else {
    entry.count++;
  }
  if (attempts.size > 5000) for (const [k, value] of attempts) if (value.until < now) attempts.delete(k);
  return false;
}
async function sharedRateLimit(key: string, windowMs: number) {
  const response = await fetch(UPSTASH_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, "Content-Type": "application/json", "Cache-Control": "no-store" },
    body: JSON.stringify(["EVAL", RATE_LIMIT_SCRIPT, "1", key, String(windowMs)]),
    cache: "no-store",
    signal: AbortSignal.timeout(3000),
  });
  const payload = (await response.json().catch(() => null)) as { result?: unknown; error?: string } | null;
  const count = Number(payload?.result);
  if (!response.ok || payload?.error || !Number.isSafeInteger(count)) {
    throw new Error(payload?.error || `Rate limit store returned ${response.status}.`);
  }
  return count;
}
/** Lightweight probe used by the auto-resolver; it never consumes a rate-limit token. */
export async function checkSharedRateLimitStore(): Promise<boolean> {
  if (!SHARED_RATE_LIMIT) return false;
  try {
    const response = await fetch(UPSTASH_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, "Content-Type": "application/json", "Cache-Control": "no-store" },
      body: JSON.stringify(["PING"]),
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    const payload = (await response.json().catch(() => null)) as { result?: unknown; error?: string } | null;
    return response.ok && !payload?.error && payload?.result === "PONG";
  } catch { return false; }
}

export async function rateLimit(request: NextRequest, bucket: string, max = 30, windowMs = 60_000) {
  requestContext(request);
  const key = `savour:rate:${bucket}:${sha256(clientIp(request))}`;
  if (SHARED_RATE_LIMIT) {
    try {
      const count = await sharedRateLimit(key, windowMs);
      if (count > max) {
        await recordAudit({ request, event: "rate_limit.exceeded", outcome: "denied", detail: { bucket, limit: max, windowMs } });
        throw new ApiError("Too many requests. Please try again shortly.", 429);
      }
      return;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      logError("rate_limit.store_fallback", error, { bucket });
    }
  } else if (!warnedAboutMemoryLimiter) {
    warnedAboutMemoryLimiter = true;
    warn("rate_limit.memory_fallback", { note: "Upstash/KV is not configured; limiting is per-instance." });
  }
  if (memoryRateLimit(key, max, windowMs)) {
    await recordAudit({ request, event: "rate_limit.exceeded", outcome: "denied", detail: { bucket, limit: max, windowMs } });
    throw new ApiError("Too many requests. Please try again shortly.", 429);
  }
}
/**
 * Read a request body with a real byte cap. `Content-Length` is advisory, so
 * every route that accepts an unbounded stream (JSON, multipart, webhooks)
 * must use this helper before parsing rather than after buffering.
 */
export async function readBodyBytes(request: NextRequest, maxBytes: number): Promise<Buffer> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) throw new ApiError("Request body is too large.", 413);
  if (!request.body) throw new ApiError("Request body is required.", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ApiError("Request body is too large.", 413);
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* The stream may already be cancelled. */ }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
}
export async function readJson<T = Record<string, any>>(request: NextRequest, maxBytes = 64 * 1024): Promise<T> {
  requestContext(request);
  const contentType = request.headers.get("content-type");
  if (contentType && !/^application\/json(?:\s*;|$)/i.test(contentType)) throw new ApiError("Send the request body as JSON.", 415);
  const text = (await readBodyBytes(request, maxBytes)).toString("utf8");
  if (!text.trim()) throw new ApiError("Request body is required.", 400);
  try { return JSON.parse(text) as T; }
  catch { throw new ApiError("Invalid JSON request body.", 400); }
}
export function textValue(value: unknown, max = 200) { return typeof value === "string" ? value.trim().slice(0, max) : ""; }
export function withinOperatingHours(business: { hoursEnabled: boolean; opensAt: string; closesAt: string; weeklyHours?: { day: number; enabled: boolean; opensAt: string; closesAt: string }[] | null }, now = new Date()) {
  return isWithinBusinessHours(business, now);
}

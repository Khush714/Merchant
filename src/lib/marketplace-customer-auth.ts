import "server-only";

import { randomInt, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { marketplaceCustomerOtpTokens, marketplaceCustomerSessions, marketplaceCustomers } from "@/db/schema";
import { ApiError, sha256 } from "@/lib/server";

export const MARKETPLACE_CUSTOMER_COOKIE = "savour_customer_session";
const SESSION_IDLE_SECONDS = 60 * 60 * 24 * 30;
const SESSION_ABSOLUTE_SECONDS = 60 * 60 * 24 * 90;
const OTP_TTL_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_SECONDS = 60;

export type MarketplaceCustomer = { id: string; email: string; emailVerified: boolean };

function normalizeEmail(value: string) { return value.trim().toLowerCase(); }

export function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;
}

function customerDto(row: { id: string; email: string; emailVerifiedAt: Date | null }): MarketplaceCustomer {
  return { id: row.id, email: row.email, emailVerified: row.emailVerifiedAt !== null };
}

export async function createMarketplaceOtp(emailRaw: string) {
  const email = normalizeEmail(emailRaw);
  if (!isValidEmail(email)) throw new ApiError("Enter a valid email address.");
  const now = new Date();
  await db.delete(marketplaceCustomerOtpTokens).where(lt(marketplaceCustomerOtpTokens.expiresAt, now));

  const [recent] = await db.select({ createdAt: marketplaceCustomerOtpTokens.createdAt })
    .from(marketplaceCustomerOtpTokens)
    .where(and(eq(marketplaceCustomerOtpTokens.email, email), eq(marketplaceCustomerOtpTokens.purpose, "sign_in"), gt(marketplaceCustomerOtpTokens.expiresAt, now), isNull(marketplaceCustomerOtpTokens.consumedAt)))
    .orderBy(sql`${marketplaceCustomerOtpTokens.createdAt} desc`).limit(1);
  if (recent && now.getTime() - recent.createdAt.getTime() < OTP_RESEND_SECONDS * 1000) {
    throw new ApiError("Please wait a moment before requesting another code.", 429);
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const tokenHash = sha256(`marketplace_otp:sign_in:${email}:${code}`);
  const expiresAt = new Date(now.getTime() + OTP_TTL_MINUTES * 60 * 1000);
  await db.delete(marketplaceCustomerOtpTokens).where(and(eq(marketplaceCustomerOtpTokens.email, email), eq(marketplaceCustomerOtpTokens.purpose, "sign_in")));
  await db.insert(marketplaceCustomerOtpTokens).values({
    tokenHash,
    email,
    purpose: "sign_in",
    attempts: "0",
    expiresAt,
  });
  return { email, code, expiresAt };
}

export async function verifyMarketplaceOtp(emailRaw: string, codeRaw: string) {
  const email = normalizeEmail(emailRaw);
  const code = String(codeRaw ?? "").trim();
  if (!isValidEmail(email) || !/^\d{6}$/.test(code)) throw new ApiError("Enter the 6-digit code sent to your email.");
  const tokenHash = sha256(`marketplace_otp:sign_in:${email}:${code}`);
  const now = new Date();

  const [row] = await db.select().from(marketplaceCustomerOtpTokens)
    .where(and(eq(marketplaceCustomerOtpTokens.tokenHash, tokenHash), eq(marketplaceCustomerOtpTokens.email, email), eq(marketplaceCustomerOtpTokens.purpose, "sign_in")))
    .limit(1);
  if (!row || row.consumedAt || row.expiresAt <= now) {
    await recordFailedAttempt(email);
    throw new ApiError("This code is invalid or has expired.");
  }
  const attempts = Number(row.attempts || "0");
  if (attempts >= OTP_MAX_ATTEMPTS) throw new ApiError("This code is invalid or has expired.");

  await db.update(marketplaceCustomerOtpTokens).set({ consumedAt: now }).where(eq(marketplaceCustomerOtpTokens.tokenHash, tokenHash));

  const [existing] = await db.select().from(marketplaceCustomers).where(eq(marketplaceCustomers.email, email)).limit(1);
  if (existing) {
    const [updated] = await db.update(marketplaceCustomers)
      .set({ emailVerifiedAt: existing.emailVerifiedAt ?? now, updatedAt: now })
      .where(eq(marketplaceCustomers.id, existing.id)).returning();
    return customerDto(updated ?? existing);
  }
  const [created] = await db.insert(marketplaceCustomers).values({ email, emailVerifiedAt: now }).returning();
  return customerDto(created);
}

async function recordFailedAttempt(email: string) {
  const now = new Date();
  const [row] = await db.select().from(marketplaceCustomerOtpTokens)
    .where(and(eq(marketplaceCustomerOtpTokens.email, email), eq(marketplaceCustomerOtpTokens.purpose, "sign_in"), isNull(marketplaceCustomerOtpTokens.consumedAt), gt(marketplaceCustomerOtpTokens.expiresAt, now)))
    .limit(1);
  if (!row) return;
  const attempts = Math.min(OTP_MAX_ATTEMPTS, Number(row.attempts || "0") + 1);
  await db.update(marketplaceCustomerOtpTokens)
    .set({ attempts: String(attempts), consumedAt: attempts >= OTP_MAX_ATTEMPTS ? now : row.consumedAt })
    .where(eq(marketplaceCustomerOtpTokens.tokenHash, row.tokenHash));
}

export async function createMarketplaceCustomerSession(customerId: string, inboxHash: string, response: NextResponse) {
  const token = randomBytes(32).toString("hex");
  const previous = (await cookies()).get(MARKETPLACE_CUSTOMER_COOKIE)?.value;
  if (previous) await db.delete(marketplaceCustomerSessions).where(eq(marketplaceCustomerSessions.tokenHash, sha256(previous)));
  await db.insert(marketplaceCustomerSessions).values({
    tokenHash: sha256(token),
    customerId,
    inboxHash: inboxHash || "",
    expiresAt: new Date(Date.now() + SESSION_IDLE_SECONDS * 1000),
  });
  response.cookies.set(MARKETPLACE_CUSTOMER_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_ABSOLUTE_SECONDS,
  });
}

export async function deleteMarketplaceCustomerSession(response: NextResponse) {
  const token = (await cookies()).get(MARKETPLACE_CUSTOMER_COOKIE)?.value;
  if (token) await db.delete(marketplaceCustomerSessions).where(eq(marketplaceCustomerSessions.tokenHash, sha256(token)));
  response.cookies.set(MARKETPLACE_CUSTOMER_COOKIE, "", {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0,
  });
}

export async function currentMarketplaceCustomer(): Promise<MarketplaceCustomer | null> {
  const token = (await cookies()).get(MARKETPLACE_CUSTOMER_COOKIE)?.value;
  if (!token) return null;
  const tokenHash = sha256(token);
  const now = new Date();
  const [row] = await db.select({
    id: marketplaceCustomers.id,
    email: marketplaceCustomers.email,
    emailVerifiedAt: marketplaceCustomers.emailVerifiedAt,
    expiresAt: marketplaceCustomerSessions.expiresAt,
    sessionCreatedAt: marketplaceCustomerSessions.createdAt,
  }).from(marketplaceCustomerSessions)
    .innerJoin(marketplaceCustomers, eq(marketplaceCustomerSessions.customerId, marketplaceCustomers.id))
    .where(eq(marketplaceCustomerSessions.tokenHash, tokenHash)).limit(1);
  if (!row) return null;
  const absoluteExpiry = row.sessionCreatedAt.getTime() + SESSION_ABSOLUTE_SECONDS * 1000;
  if (row.expiresAt <= now || absoluteExpiry <= now.getTime()) {
    await db.delete(marketplaceCustomerSessions).where(eq(marketplaceCustomerSessions.tokenHash, tokenHash));
    return null;
  }
  return customerDto(row);
}

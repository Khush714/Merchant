import "server-only";

import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { loyaltyAccounts, loyaltyLedgerEntries, loyaltyPrograms, orders } from "@/db/schema";
import {
  DEFAULT_PROGRAM, calculateEarnedPoints, estimatedValuePaise, loyaltyProgramDto,
  planRedemption, type LoyaltyProgram,
} from "@/lib/loyalty-core";
import { ApiError } from "@/lib/server";
import type { LoyaltyCustomerView, LoyaltyLedgerEntry, LoyaltyMerchantView } from "@/lib/types";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type OrderForEarn = { id: string; businessId: string; total: number; customerInboxHash: string | null };

function programFromRow(row: typeof loyaltyPrograms.$inferSelect): LoyaltyProgram {
  return loyaltyProgramDto({
    enabled: row.enabled,
    earnPaisePerPoint: row.earnPaisePerPoint,
    redeemPaisePerPoint: row.redeemPaisePerPoint,
    minRedeemPoints: row.minRedeemPoints,
    maxRedeemPaise: row.maxRedeemPaise,
    maxRedeemPercent: row.maxRedeemPercent,
    maxEarnPerOrder: row.maxEarnPerOrder,
    dailyEarnCap: row.dailyEarnCap,
  });
}

export async function readLoyaltyProgram(businessId: string): Promise<LoyaltyProgram> {
  const [row] = await db.select().from(loyaltyPrograms).where(eq(loyaltyPrograms.businessId, businessId)).limit(1);
  return row ? programFromRow(row) : loyaltyProgramDto(DEFAULT_PROGRAM);
}

async function readProgramInTx(tx: Tx, businessId: string): Promise<LoyaltyProgram> {
  const runner = tx as unknown as typeof db;
  const [row] = await runner.select().from(loyaltyPrograms).where(eq(loyaltyPrograms.businessId, businessId)).limit(1);
  return row ? programFromRow(row) : loyaltyProgramDto(DEFAULT_PROGRAM);
}

export async function saveLoyaltyProgram(businessId: string, program: LoyaltyProgram): Promise<LoyaltyProgram> {
  const values = {
    enabled: program.enabled,
    earnPaisePerPoint: program.earnPaisePerPoint,
    redeemPaisePerPoint: program.redeemPaisePerPoint,
    minRedeemPoints: program.minRedeemPoints,
    maxRedeemPaise: program.maxRedeemPaise,
    maxRedeemPercent: program.maxRedeemPercent,
    maxEarnPerOrder: program.maxEarnPerOrder,
    dailyEarnCap: program.dailyEarnCap,
    updatedAt: new Date(),
  };
  await db.insert(loyaltyPrograms).values({ businessId, ...values })
    .onConflictDoUpdate({ target: loyaltyPrograms.businessId, set: values });
  return loyaltyProgramDto(program);
}

async function loadMember(tx: Tx, businessId: string, memberHash: string) {
  const runner = tx as unknown as typeof db;
  const [row] = await runner.select().from(loyaltyAccounts)
    .where(and(eq(loyaltyAccounts.businessId, businessId), eq(loyaltyAccounts.memberHash, memberHash)))
    .limit(1).for("update");
  return row ?? null;
}

async function ensureMember(tx: Tx, businessId: string, memberHash: string) {
  const existing = await loadMember(tx, businessId, memberHash);
  if (existing) return existing;
  const runner = tx as unknown as typeof db;
  await runner.insert(loyaltyAccounts).values({ businessId, memberHash }).onConflictDoNothing();
  const created = await loadMember(tx, businessId, memberHash);
  if (!created) throw new ApiError("Could not open your rewards account. Please retry.", 500);
  return created;
}

async function ledgerExists(tx: Tx, businessId: string, dedupeKey: string) {
  const runner = tx as unknown as typeof db;
  const [row] = await runner.select({ id: loyaltyLedgerEntries.id }).from(loyaltyLedgerEntries)
    .where(and(eq(loyaltyLedgerEntries.businessId, businessId), eq(loyaltyLedgerEntries.dedupeKey, dedupeKey)))
    .limit(1);
  return Boolean(row);
}

/**
 * Spend points inside the order transaction. The account is row-locked and the
 * ledger key is unique, so a retried checkout key cannot spend points twice.
 */
export async function spendLoyaltyPoints(tx: Tx, input: {
  businessId: string;
  memberHash: string;
  orderId: string;
  requestedPoints: number;
  postOfferPaise: number;
}) {
  const { businessId, memberHash, orderId, requestedPoints, postOfferPaise } = input;
  if (!Number.isSafeInteger(requestedPoints) || requestedPoints <= 0) return { points: 0, discountPaise: 0 };
  const program = await readProgramInTx(tx, businessId);
  if (!program.enabled) throw new ApiError("Rewards are not available for this kitchen.", 409);
  if (requestedPoints < program.minRedeemPoints) {
    throw new ApiError(`Use at least ${program.minRedeemPoints} points.`, 400);
  }
  if (await ledgerExists(tx, businessId, `${orderId}:redeem`)) return { points: 0, discountPaise: 0 };

  const member = await ensureMember(tx, businessId, memberHash);
  if (member.balance < requestedPoints) {
    throw new ApiError("You don’t have enough points for this redemption. Refresh and try again.", 409);
  }
  const plan = planRedemption(program, member.balance, requestedPoints, postOfferPaise);
  if (plan.points <= 0 || plan.discountPaise <= 0 || plan.discountPaise > postOfferPaise) {
    throw new ApiError("These points can’t be used on this order. Try a smaller basket discount.", 409);
  }
  const balanceAfter = member.balance - plan.points;
  const runner = tx as unknown as typeof db;
  await runner.update(loyaltyAccounts).set({ balance: balanceAfter, updatedAt: new Date() })
    .where(eq(loyaltyAccounts.id, member.id));
  await runner.insert(loyaltyLedgerEntries).values({
    businessId, accountId: member.id, orderId, kind: "redeem",
    points: -plan.points, balanceAfter, dedupeKey: `${orderId}:redeem`, detail: "Order discount",
  });
  return plan;
}

/** Credit points when a local order reaches `completed`. Returns the new points, or 0. */
export async function creditLoyaltyCompletion(tx: Tx, order: OrderForEarn): Promise<number> {
  const { businessId, id: orderId, total, customerInboxHash } = order;
  if (!customerInboxHash) return 0;
  const program = await readProgramInTx(tx, businessId);
  if (!program.enabled) return 0;
  if (await ledgerExists(tx, businessId, `${orderId}:earn`)) return 0;
  let earned = calculateEarnedPoints(program, total);
  if (earned <= 0) return 0;

  const runner = tx as unknown as typeof db;
  const member = await ensureMember(tx, businessId, customerInboxHash);
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  // Per-member rolling 24-hour cap: one browser cannot drain a shared business budget.
  const [recent] = await runner.select({
    points: sql<number>`coalesce(sum(${loyaltyLedgerEntries.points}), 0)::int`,
  }).from(loyaltyLedgerEntries)
    .where(and(
      eq(loyaltyLedgerEntries.businessId, businessId),
      eq(loyaltyLedgerEntries.accountId, member.id),
      inArray(loyaltyLedgerEntries.kind, ["earn", "earn_reversal"]),
      gte(loyaltyLedgerEntries.createdAt, since),
    ));
  earned = Math.min(earned, Math.max(0, program.dailyEarnCap - Number(recent?.points ?? 0)));
  if (earned <= 0) return 0;

  const balanceAfter = member.balance + earned;
  await runner.update(loyaltyAccounts).set({ balance: balanceAfter, updatedAt: new Date() })
    .where(eq(loyaltyAccounts.id, member.id));
  await runner.insert(loyaltyLedgerEntries).values({
    businessId, accountId: member.id, orderId, kind: "earn",
    points: earned, balanceAfter, dedupeKey: `${orderId}:earn`, detail: "Completed order",
  });
  await runner.update(orders).set({ loyaltyPointsEarned: earned }).where(eq(orders.id, orderId));
  return earned;
}

/** Kept for a future cancellation/refund path; no current workflow reopens a completed order. */
export async function reverseLoyaltyEarn(tx: Tx, businessId: string, orderId: string): Promise<boolean> {
  const runner = tx as unknown as typeof db;
  const [earn] = await runner.select().from(loyaltyLedgerEntries)
    .where(and(
      eq(loyaltyLedgerEntries.businessId, businessId),
      eq(loyaltyLedgerEntries.dedupeKey, `${orderId}:earn`),
    )).limit(1);
  if (!earn || earn.points <= 0) return false;
  if (await ledgerExists(tx, businessId, `${orderId}:earn_reversal`)) return false;
  const [member] = await runner.select().from(loyaltyAccounts)
    .where(and(eq(loyaltyAccounts.id, earn.accountId), eq(loyaltyAccounts.businessId, businessId)))
    .limit(1).for("update");
  if (!member) return false;
  const balanceAfter = Math.max(0, member.balance - earn.points);
  await runner.update(loyaltyAccounts).set({ balance: balanceAfter, updatedAt: new Date() })
    .where(eq(loyaltyAccounts.id, earn.accountId));
  await runner.insert(loyaltyLedgerEntries).values({
    businessId, accountId: earn.accountId, orderId, kind: "earn_reversal",
    points: -earn.points, balanceAfter, dedupeKey: `${orderId}:earn_reversal`, detail: "Order reversed",
  });
  await runner.update(orders).set({ loyaltyPointsEarned: 0 }).where(eq(orders.id, orderId));
  return true;
}

function ledgerDto(row: typeof loyaltyLedgerEntries.$inferSelect): LoyaltyLedgerEntry {
  return {
    id: row.id,
    kind: row.kind as LoyaltyLedgerEntry["kind"],
    points: row.points,
    balanceAfter: row.balanceAfter,
    detail: row.detail,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Token-scoped customer rewards view. The raw token never reaches this function. */
export async function loyaltyCustomerView(businessId: string, memberHash: string): Promise<LoyaltyCustomerView> {
  const [program, members] = await Promise.all([
    readLoyaltyProgram(businessId),
    db.select().from(loyaltyAccounts)
      .where(and(eq(loyaltyAccounts.businessId, businessId), eq(loyaltyAccounts.memberHash, memberHash)))
      .limit(1),
  ]);
  const member = members[0] ?? null;
  const accountId = member?.id;
  // The ledger is addressed by account id, so read it only once the member exists.
  const [ledger, totals] = accountId ? await Promise.all([
    db.select().from(loyaltyLedgerEntries)
      .where(and(eq(loyaltyLedgerEntries.businessId, businessId), eq(loyaltyLedgerEntries.accountId, accountId)))
      .orderBy(desc(loyaltyLedgerEntries.createdAt), desc(loyaltyLedgerEntries.id)).limit(50),
    db.select({
      earned: sql<number>`coalesce(sum(case when ${loyaltyLedgerEntries.kind} in ('earn', 'earn_reversal') then ${loyaltyLedgerEntries.points} else 0 end), 0)::int`,
      redeemed: sql<number>`coalesce(sum(case when ${loyaltyLedgerEntries.kind} = 'redeem' then -${loyaltyLedgerEntries.points} else 0 end), 0)::int`,
    }).from(loyaltyLedgerEntries)
      .where(and(eq(loyaltyLedgerEntries.businessId, businessId), eq(loyaltyLedgerEntries.accountId, accountId))),
  ]) : [[], [{ earned: 0, redeemed: 0 }]];
  const balance = member?.balance ?? 0;
  return {
    available: true,
    program,
    balance,
    estimatedValuePaise: estimatedValuePaise(program, balance),
    lifetimeEarned: Math.max(0, Number(totals[0]?.earned ?? 0)),
    lifetimeRedeemed: Math.max(0, Number(totals[0]?.redeemed ?? 0)),
    ledger: ledger.map(ledgerDto),
  };
}

/** Merchant settings plus aggregate figures. No customer tokens are exposed. */
export async function loyaltyMerchantView(businessId: string): Promise<LoyaltyMerchantView> {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [program, accounts, recent, redemptions] = await Promise.all([
    readLoyaltyProgram(businessId),
    db.select({
      members: sql<number>`count(*)::int`,
      outstanding: sql<number>`coalesce(sum(${loyaltyAccounts.balance}), 0)::int`,
    }).from(loyaltyAccounts).where(eq(loyaltyAccounts.businessId, businessId)),
    db.select({
      issued: sql<number>`coalesce(sum(case when ${loyaltyLedgerEntries.kind} = 'earn' then ${loyaltyLedgerEntries.points} else 0 end), 0)::int`,
      redeemed: sql<number>`coalesce(sum(case when ${loyaltyLedgerEntries.kind} = 'redeem' then -${loyaltyLedgerEntries.points} else 0 end), 0)::int`,
    }).from(loyaltyLedgerEntries).where(and(
      eq(loyaltyLedgerEntries.businessId, businessId),
      gte(loyaltyLedgerEntries.createdAt, since),
    )),
    db.select({
      count: sql<number>`count(distinct ${loyaltyLedgerEntries.orderId})::int`,
    }).from(loyaltyLedgerEntries).where(and(
      eq(loyaltyLedgerEntries.businessId, businessId),
      eq(loyaltyLedgerEntries.kind, "redeem"),
      gte(loyaltyLedgerEntries.createdAt, since),
    )),
  ]);
  const outstandingPoints = Math.max(0, Number(accounts[0]?.outstanding ?? 0));
  return {
    available: true,
    program,
    metrics: {
      members: Number(accounts[0]?.members ?? 0),
      outstandingPoints,
      issued30d: Math.max(0, Number(recent[0]?.issued ?? 0)),
      redeemed30d: Math.max(0, Number(recent[0]?.redeemed ?? 0)),
      redemptionOrders30d: Number(redemptions[0]?.count ?? 0),
      estimatedValuePaise: outstandingPoints * program.redeemPaisePerPoint,
    },
  };
}

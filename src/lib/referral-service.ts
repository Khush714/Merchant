import "server-only";

import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  businesses, businessMarketplaceLinks, customerNotifications, offers, orders,
  referralConversions, referralInvites, referralRewards,
} from "@/db/schema";
import { notificationCopy } from "@/lib/customer-notification-copy";
import { isUniqueViolation } from "@/lib/db-errors";
import {
  INVITE_TTL_DAYS, REWARD_LIMIT, REWARD_MIN_ORDER_PAISA, REWARD_PAISA, REWARD_TTL_DAYS,
  isReferralCode, newReferralCode, referralEligible, referralLink,
  referralNotificationDedupeKey, type ReferralInviteDto, type ReferralRewardDto, type ReferralSummary,
} from "@/lib/referral";
import { ApiError, sha256 } from "@/lib/server";
import { logError } from "@/lib/telemetry";
import { isUuid } from "@/lib/validation/primitives.ts";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type InviteRow = typeof referralInvites.$inferSelect;
type ConversionRow = typeof referralConversions.$inferSelect;
type RewardRow = typeof referralRewards.$inferSelect;
const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;
const isHash = (value: unknown): value is string => typeof value === "string" && HASH_PATTERN.test(value);

/** The raw invite code is returned only by POST and is kept by the browser; the row stores only its hash. */
function inviteDtoWithCode(row: InviteRow, code: string): ReferralInviteDto {
  return { code, link: referralLink(row.businessId, code), expiresAt: row.expiresAt.toISOString() };
}

function rewardDto(row: RewardRow, now = new Date()): ReferralRewardDto {
  const expired = row.status === "active" && row.expiresAt.getTime() <= now.getTime();
  return {
    code: row.code,
    amountPaise: row.amountPaise,
    minOrderPaise: row.minOrderPaise,
    expiresAt: row.expiresAt.toISOString(),
    status: expired ? "expired" : row.status as ReferralRewardDto["status"],
    redeemedOrderId: row.redeemedOrderId,
  };
}

/** Reject paired and unapproved outlets before any invite is created. */
export async function assertReferralBusiness(businessId: string): Promise<void> {
  if (!isUuid(businessId)) throw new ApiError("Business not found.", 404);
  const [business] = await db.select({ id: businesses.id, approvalStatus: businesses.approvalStatus })
    .from(businesses).where(eq(businesses.id, businessId)).limit(1);
  if (!business || business.approvalStatus !== "approved") throw new ApiError("Business not found.", 404);
  const [link] = await db.select({ id: businessMarketplaceLinks.id })
    .from(businessMarketplaceLinks).where(eq(businessMarketplaceLinks.businessId, businessId)).limit(1);
  if (link) throw new ApiError("Invites aren’t available for this kitchen yet.", 409);
}

export async function createOrGetInvite(input: {
  businessId: string;
  inboxHash: string;
  rotate?: boolean;
  /** Browser-held code from a previous POST; never stored in plaintext on the server. */
  code?: string;
}): Promise<{ invite: ReferralInviteDto; inviteId: string; created: boolean; rotated: boolean }> {
  const { businessId, inboxHash, rotate = false, code = "" } = input;
  if (!isHash(inboxHash)) throw new ApiError("Invalid notification token.", 400);
  await assertReferralBusiness(businessId);

  return db.transaction(async (tx) => {
    const now = new Date();
    if (!rotate && isReferralCode(code)) {
      const [existing] = await tx.select().from(referralInvites).where(and(
        eq(referralInvites.businessId, businessId),
        eq(referralInvites.inviterInboxHash, inboxHash),
        eq(referralInvites.codeHash, sha256(code)),
        isNull(referralInvites.revokedAt),
        gt(referralInvites.expiresAt, now),
      )).limit(1);
      if (existing) return { invite: inviteDtoWithCode(existing, code), inviteId: existing.id, created: false, rotated: false };
    }

    // Only one active invite per browser/outlet. Creating or rotating always
    // revokes any previous link so an old browser copy cannot keep earning.
    await tx.update(referralInvites).set({ revokedAt: now }).where(and(
      eq(referralInvites.businessId, businessId),
      eq(referralInvites.inviterInboxHash, inboxHash),
      isNull(referralInvites.revokedAt),
    ));

    const expiresAt = new Date(now.getTime() + INVITE_TTL_DAYS * DAY_MS);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const nextCode = newReferralCode();
      try {
        const [created] = await tx.insert(referralInvites).values({
          businessId,
          codeHash: sha256(nextCode),
          inviterInboxHash: inboxHash,
          expiresAt,
        }).returning();
        return { invite: inviteDtoWithCode(created, nextCode), inviteId: created.id, created: true, rotated: rotate };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new ApiError("We couldn’t create an invite link. Please try again.", 500);
  });
}

/** Generate a fresh invite on POST when no reusable code can be returned from storage. */
export async function rotateReferralInvite(input: { businessId: string; inboxHash: string }) {
  return createOrGetInvite({ ...input, rotate: true });
}

export async function referralSummary(inboxHash: string, businessId: string, code = ""): Promise<ReferralSummary> {
  if (!isHash(inboxHash)) throw new ApiError("Invalid notification token.", 400);
  await assertReferralBusiness(businessId);
  const now = new Date();
  const matchingCode = isReferralCode(code) ? code : null;
  const [[invite], rewardRows, [pending]] = await Promise.all([
    matchingCode ? db.select().from(referralInvites).where(and(
      eq(referralInvites.businessId, businessId),
      eq(referralInvites.inviterInboxHash, inboxHash),
      eq(referralInvites.codeHash, sha256(matchingCode)),
      isNull(referralInvites.revokedAt),
      gt(referralInvites.expiresAt, now),
    )).limit(1) : Promise.resolve([] as InviteRow[]),
    db.select().from(referralRewards).where(and(
      eq(referralRewards.businessId, businessId),
      eq(referralRewards.inviterInboxHash, inboxHash),
    )).orderBy(desc(referralRewards.createdAt)).limit(50),
    db.select({ count: sql<number>`count(*)::int` }).from(referralConversions).where(and(
      eq(referralConversions.businessId, businessId),
      eq(referralConversions.inviterInboxHash, inboxHash),
      eq(referralConversions.status, "pending"),
    )),
  ]);
  return {
    // A raw code cannot be reconstructed from its hash; the inviter's browser
    // supplies its saved copy so the panel can redisplay the same live link.
    invite: invite && matchingCode ? inviteDtoWithCode(invite, matchingCode) : null,
    rewards: rewardRows.map((row) => rewardDto(row, now)),
    pending: pending?.count ?? 0,
    earned: rewardRows.filter((row) => row.status === "active" || row.status === "redeemed").length,
  };
}

async function rewardCapReached(tx: Transaction, inviterInboxHash: string, now = new Date()): Promise<boolean> {
  const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(referralRewards).where(and(
    eq(referralRewards.inviterInboxHash, inviterInboxHash),
    ne(referralRewards.status, "void"),
    gt(referralRewards.createdAt, new Date(now.getTime() - 30 * DAY_MS)),
  ));
  return (count ?? 0) >= REWARD_LIMIT;
}

/** Attach attribution after the order row exists; never change the basket total. */
export async function attachReferralToOrder(tx: Transaction, input: {
  businessId: string;
  code?: string;
  inboxHash: string | null;
  orderId: string;
}): Promise<void> {
  const { businessId, orderId, inboxHash } = input;
  const code = input.code?.trim() ?? "";
  if (!code) return;
  if (!isReferralCode(code)) throw new ApiError("That invite link isn’t valid.", 400);
  if (!isHash(inboxHash)) return;

  const now = new Date();
  const [invite] = await tx.select().from(referralInvites)
    .where(eq(referralInvites.codeHash, sha256(code))).limit(1);
  if (!invite) throw new ApiError("That invite link isn’t valid.", 404);
  if (invite.businessId !== businessId) throw new ApiError("This invite is for a different kitchen.", 409);

  const eligible = referralEligible({
    self: invite.inviterInboxHash === inboxHash,
    inviteExpired: invite.expiresAt.getTime() <= now.getTime(),
    inviteRevoked: invite.revokedAt !== null,
    priorCompleted: false,
    liveConversion: false,
    capReached: await rewardCapReached(tx, invite.inviterInboxHash, now),
  });
  if (!eligible) {
    // Referral attribution is best-effort and must never block an order. A stale
    // browser-held code — your own invite (common on mobile), an expired link or
    // a revoked one — is simply ignored so the order still goes through.
    return;
  }

  const [priorCompleted] = await tx.select({ id: orders.id }).from(orders).where(and(
    eq(orders.businessId, businessId),
    eq(orders.customerInboxHash, inboxHash),
    eq(orders.status, "completed"),
  )).limit(1);
  const [liveConversion] = await tx.select({ id: referralConversions.id }).from(referralConversions).where(and(
    eq(referralConversions.businessId, businessId),
    eq(referralConversions.referredInboxHash, inboxHash),
    ne(referralConversions.status, "void"),
  )).limit(1);
  if (priorCompleted || liveConversion) return;

  try {
    const [created] = await tx.insert(referralConversions).values({
      businessId,
      inviteId: invite.id,
      orderId,
      inviterInboxHash: invite.inviterInboxHash,
      referredInboxHash: inboxHash,
      status: "pending",
    }).onConflictDoNothing().returning({ id: referralConversions.id });
    if (created) await tx.update(orders).set({ referralInviteId: invite.id }).where(eq(orders.id, orderId));
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
}

async function issueReward(tx: Transaction, conversion: ConversionRow): Promise<void> {
  await tx.transaction(async (savepoint) => {
    const now = new Date();
    let offerId = "";
    for (let attempt = 0; attempt < 4 && !offerId; attempt += 1) {
      const code = `REF-${randomBytes(6).toString("hex").toUpperCase()}`;
      try {
        const [created] = await savepoint.insert(offers).values({
          businessId: conversion.businessId,
          code,
          title: "Friend reward",
          description: `Thank you for inviting a friend. ${REWARD_PAISA / 100} off orders of ${REWARD_MIN_ORDER_PAISA / 100} or more, valid for ${REWARD_TTL_DAYS} days.`,
          discountType: "flat",
          value: REWARD_PAISA,
          minOrder: REWARD_MIN_ORDER_PAISA,
          maxDiscount: null,
          startsAt: now,
          endsAt: new Date(now.getTime() + REWARD_TTL_DAYS * DAY_MS),
          usageLimit: 1,
          active: true,
          archived: false,
        }).returning({ id: offers.id });
        offerId = created.id;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    if (!offerId) throw new Error("Could not generate a unique friend reward code.");

    await savepoint.insert(referralRewards).values({
      businessId: conversion.businessId,
      conversionId: conversion.id,
      offerId,
      inviterInboxHash: conversion.inviterInboxHash,
      code: (await savepoint.select({ code: offers.code }).from(offers).where(eq(offers.id, offerId)).limit(1))[0].code,
      amountPaise: REWARD_PAISA,
      minOrderPaise: REWARD_MIN_ORDER_PAISA,
      expiresAt: new Date(now.getTime() + REWARD_TTL_DAYS * DAY_MS),
      status: "active",
    }).onConflictDoNothing();

    const [reward] = await savepoint.select().from(referralRewards)
      .where(eq(referralRewards.conversionId, conversion.id)).limit(1);
    if (!reward) throw new Error("Friend reward was not recorded.");
    const copy = notificationCopy("referral_reward", reward.code);
    await savepoint.insert(customerNotifications).values({
      businessId: conversion.businessId,
      orderId: conversion.orderId,
      inboxHash: conversion.inviterInboxHash,
      kind: "referral_reward",
      title: copy.title,
      body: copy.body,
      dedupeKey: referralNotificationDedupeKey(conversion.id),
    }).onConflictDoNothing();
  });
}

/**
 * Called for every local status transition. Reward issuance is isolated in a
 * savepoint so a reward failure can never roll back a merchant's order action.
 */
export async function settleReferralForOrder(tx: Transaction, orderId: string, nextStatus: string): Promise<void> {
  const [conversion] = await tx.select().from(referralConversions).where(and(
    eq(referralConversions.orderId, orderId),
    eq(referralConversions.status, "pending"),
  )).limit(1);
  if (!conversion) return;
  const now = new Date();

  if (nextStatus === "completed") {
    if (await rewardCapReached(tx, conversion.inviterInboxHash, now)) {
      await tx.update(referralConversions).set({ status: "capped", resolvedAt: now })
        .where(and(eq(referralConversions.id, conversion.id), eq(referralConversions.status, "pending")));
      return;
    }
    const [claimed] = await tx.update(referralConversions).set({ status: "rewarded", resolvedAt: now })
      .where(and(eq(referralConversions.id, conversion.id), eq(referralConversions.status, "pending")))
      .returning({ id: referralConversions.id });
    if (!claimed) return;
    try {
      await issueReward(tx, conversion);
    } catch (error) {
      await tx.update(referralConversions).set({ status: "pending", resolvedAt: null })
        .where(eq(referralConversions.id, conversion.id));
      logError("referral.reward_failed", error, { conversionId: conversion.id, businessId: conversion.businessId });
    }
    return;
  }

  if (nextStatus === "cancelled" || nextStatus === "rejected") {
    await tx.update(referralConversions).set({ status: "void", resolvedAt: now })
      .where(and(eq(referralConversions.id, conversion.id), eq(referralConversions.status, "pending")));
  }
}

/** Reward codes are ordinary offer codes with an entitlement check. */
export async function assertRewardRedemption(tx: Transaction, input: {
  businessId: string;
  code: string;
  inboxHash: string | null;
}): Promise<RewardRow | null> {
  if (!input.code) return null;
  const rows = await tx.select({ reward: referralRewards, offer: offers }).from(referralRewards)
    .innerJoin(offers, eq(offers.id, referralRewards.offerId))
    .where(and(eq(offers.businessId, input.businessId), eq(offers.code, input.code))).limit(1);
  const row = rows[0];
  if (!row) return null;
  if (!isHash(input.inboxHash) || row.reward.inviterInboxHash !== input.inboxHash) {
    throw new ApiError("This friend reward can only be used by the person who earned it.", 403);
  }
  if (row.reward.status !== "active" || row.reward.expiresAt.getTime() <= Date.now()
    || !row.offer.active || row.offer.archived) {
    throw new ApiError("This friend reward is no longer available.", 409);
  }
  return row.reward;
}

export async function markRewardRedeemed(tx: Transaction, rewardId: string, orderId: string): Promise<void> {
  await tx.update(referralRewards).set({ status: "redeemed", redeemedOrderId: orderId, redeemedAt: new Date() })
    .where(and(eq(referralRewards.id, rewardId), eq(referralRewards.status, "active")));
}

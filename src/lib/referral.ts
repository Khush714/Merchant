/**
 * Pure, browser-safe rules for the bundled marketplace referral engine.
 * No database, server-only or Next.js imports here: the storefront and the
 * unit tests use exactly the same definitions as the checkout service.
 */

/** Two UUIDs give 64 hex characters of URL-safe invite entropy. */
export const REFERRAL_CODE_PATTERN = /^[a-f0-9]{64}$/i;

export const INVITE_TTL_DAYS = 90;
export const REWARD_PAISA = 10000;
export const REWARD_MIN_ORDER_PAISA = 20000;
export const REWARD_TTL_DAYS = 30;
export const REWARD_LIMIT = 5;

/** Customer-facing terms. Keep factual: this is a discount, never money or wallet credit. */
export const rewardTerms = `₹100 off your next order of ₹200 or more, valid for ${REWARD_TTL_DAYS} days.`;

export type ReferralInviteDto = { code: string; link: string; expiresAt: string };
export type ReferralRewardDto = {
  code: string;
  amountPaise: number;
  minOrderPaise: number;
  expiresAt: string;
  status: "active" | "redeemed" | "expired" | "void";
  redeemedOrderId?: string | null;
};
export type ReferralSummary = {
  invite: ReferralInviteDto | null;
  rewards: ReferralRewardDto[];
  pending: number;
  earned: number;
};

export function newReferralCode(): string {
  return crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
}

export function isReferralCode(value: unknown): value is string {
  return typeof value === "string" && REFERRAL_CODE_PATTERN.test(value);
}

/** A relative link by default so no environment variable can leak into the browser bundle. */
export function referralLink(businessId: string, code: string, origin = ""): string {
  const base = origin.replace(/\/$/, "");
  return `${base}/marketplace?business=${encodeURIComponent(businessId)}&ref=${encodeURIComponent(code)}`;
}

export function referralNotificationDedupeKey(conversionId: string): string {
  return `referral:${conversionId}`;
}

/** One reward per friend per outlet; the inviter cannot invite themselves. */
export function referralEligible(input: {
  self: boolean;
  inviteExpired: boolean;
  inviteRevoked: boolean;
  priorCompleted: boolean;
  liveConversion: boolean;
  capReached: boolean;
}): boolean {
  return !input.self && !input.inviteExpired && !input.inviteRevoked
    && !input.priorCompleted && !input.liveConversion && !input.capReached;
}

/** Pending conversions are the only state with outgoing transitions. */
export function nextReferralStatus(current: string, event: "complete" | "void" | "cap"): string {
  if (current !== "pending") return current;
  if (event === "complete") return "rewarded";
  if (event === "void") return "void";
  return "capped";
}

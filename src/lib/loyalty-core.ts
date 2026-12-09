/**
 * Pure loyalty rules for the bundled first-party marketplace. No database,
 * Next.js or alias imports so the same arithmetic runs in the browser, on the
 * server and in standalone tests. Money stays in integer paise; points are
 * integers. Points have no cash value beyond the configured checkout discount.
 */

export type LoyaltyProgram = {
  enabled: boolean;
  /** Paise of qualifying order value needed to earn one point. */
  earnPaisePerPoint: number;
  /** Paise discounted by one redeemed point. Never more than earnPaisePerPoint. */
  redeemPaisePerPoint: number;
  minRedeemPoints: number;
  maxRedeemPaise: number;
  maxRedeemPercent: number;
  maxEarnPerOrder: number;
  dailyEarnCap: number;
};

export type RedeemPlan = { points: number; discountPaise: number };

/** 1 point per ₹100 spent; 1 point redeems for ₹1, capped at ₹200 or 50% of the basket. */
export const DEFAULT_PROGRAM: LoyaltyProgram = {
  enabled: false,
  earnPaisePerPoint: 10_000,
  redeemPaisePerPoint: 100,
  minRedeemPoints: 10,
  maxRedeemPaise: 20_000,
  maxRedeemPercent: 50,
  maxEarnPerOrder: 200,
  dailyEarnCap: 1_000,
};

function integer(value: unknown, label: string, min: number, max: number, fallback: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label} must be a whole number between ${min} and ${max}.`);
  }
  return parsed;
}

/** Validate a merchant settings payload. Missing fields keep the stored/default value. */
export function parseLoyaltyInput(body: Record<string, unknown>, current: LoyaltyProgram = DEFAULT_PROGRAM): LoyaltyProgram {
  if (!body || typeof body !== "object") throw new Error("Invalid loyalty settings.");
  const enabled = body.enabled === undefined ? current.enabled : body.enabled;
  if (typeof enabled !== "boolean") throw new Error("Loyalty status must be on or off.");
  const parsed: LoyaltyProgram = {
    enabled,
    earnPaisePerPoint: integer(body.earnPaisePerPoint, "Points per ₹", 100, 1_000_000, current.earnPaisePerPoint),
    redeemPaisePerPoint: integer(body.redeemPaisePerPoint, "Value per point", 1, 100_000, current.redeemPaisePerPoint),
    minRedeemPoints: integer(body.minRedeemPoints, "Minimum redemption", 1, 10_000, current.minRedeemPoints),
    maxRedeemPaise: integer(body.maxRedeemPaise, "Maximum discount", 100, 1_000_000, current.maxRedeemPaise),
    maxRedeemPercent: integer(body.maxRedeemPercent, "Maximum discount percent", 1, 100, current.maxRedeemPercent),
    maxEarnPerOrder: integer(body.maxEarnPerOrder, "Maximum points per order", 1, 10_000, current.maxEarnPerOrder),
    dailyEarnCap: integer(body.dailyEarnCap, "Daily points cap", 1, 100_000, current.dailyEarnCap),
  };
  if (parsed.redeemPaisePerPoint > parsed.earnPaisePerPoint) {
    throw new Error("A point cannot be worth more than the spend needed to earn it.");
  }
  return parsed;
}

/** Public merchant/customer DTO; there are no secrets in the program itself. */
export function loyaltyProgramDto(program: LoyaltyProgram): LoyaltyProgram {
  return {
    enabled: program.enabled,
    earnPaisePerPoint: program.earnPaisePerPoint,
    redeemPaisePerPoint: program.redeemPaisePerPoint,
    minRedeemPoints: program.minRedeemPoints,
    maxRedeemPaise: program.maxRedeemPaise,
    maxRedeemPercent: program.maxRedeemPercent,
    maxEarnPerOrder: program.maxEarnPerOrder,
    dailyEarnCap: program.dailyEarnCap,
  };
}

/** Points are earned on the final order value after all discounts, rounded down. */
export function calculateEarnedPoints(program: LoyaltyProgram, payablePaise: number): number {
  if (!program.enabled || !Number.isSafeInteger(payablePaise) || payablePaise <= 0) return 0;
  const earned = Math.floor(payablePaise / program.earnPaisePerPoint);
  return Math.max(0, Math.min(earned, program.maxEarnPerOrder));
}

/**
 * Plan a redemption without mutating anything. The browser may preview this,
 * but the server recomputes it against a locked balance at checkout.
 */
export function planRedemption(
  program: LoyaltyProgram,
  balance: number,
  requestedPoints: number,
  postOfferPaise: number,
): RedeemPlan {
  const zero: RedeemPlan = { points: 0, discountPaise: 0 };
  if (!program.enabled || !Number.isSafeInteger(requestedPoints) || requestedPoints <= 0) return zero;
  if (!Number.isSafeInteger(balance) || balance <= 0 || requestedPoints < program.minRedeemPoints) return zero;
  if (!Number.isSafeInteger(postOfferPaise) || postOfferPaise <= 0) return zero;

  const percentCap = Math.floor((postOfferPaise * program.maxRedeemPercent) / 100);
  const valueCap = Math.floor(Math.min(percentCap, program.maxRedeemPaise) / program.redeemPaisePerPoint);
  const subtotalCap = Math.floor(postOfferPaise / program.redeemPaisePerPoint);
  const points = Math.max(0, Math.min(requestedPoints, balance, valueCap, subtotalCap));
  return { points, discountPaise: points * program.redeemPaisePerPoint };
}

/** A rough customer-facing value of a balance; never a cash-out promise. */
export function estimatedValuePaise(program: LoyaltyProgram, balance: number): number {
  if (!Number.isSafeInteger(balance) || balance <= 0) return 0;
  return Math.min(balance * program.redeemPaisePerPoint, program.maxRedeemPaise);
}

/**
 * Loyalty settings and redemption math. These helpers change order totals, so
 * they are money-critical even though they never touch a database.
 */
import assert from "node:assert/strict";
import {
  DEFAULT_PROGRAM, calculateEarnedPoints, estimatedValuePaise, loyaltyProgramDto,
  parseLoyaltyInput, planRedemption,
} from "../src/lib/loyalty-core.ts";

// --- Settings validation ----------------------------------------------------------------------
assert.deepEqual(parseLoyaltyInput({}), DEFAULT_PROGRAM, "missing settings keep the disabled default");
assert.equal(parseLoyaltyInput({ enabled: true }).enabled, true);
const custom = parseLoyaltyInput({
  enabled: true,
  earnPaisePerPoint: "5000",
  redeemPaisePerPoint: "50",
  minRedeemPoints: "20",
  maxRedeemPaise: "10000",
  maxRedeemPercent: "40",
  maxEarnPerOrder: "300",
  dailyEarnCap: "5000",
});
assert.deepEqual(custom, {
  enabled: true, earnPaisePerPoint: 5000, redeemPaisePerPoint: 50,
  minRedeemPoints: 20, maxRedeemPaise: 10000, maxRedeemPercent: 40,
  maxEarnPerOrder: 300, dailyEarnCap: 5000,
});
assert.equal(parseLoyaltyInput({ enabled: false }, custom).earnPaisePerPoint, 5000, "a toggle keeps the other settings");
const invalid = [
  [{ enabled: "yes" }, /status must be on or off/],
  [{ earnPaisePerPoint: 99 }, /Points per/],
  [{ earnPaisePerPoint: 1_000_001 }, /Points per/],
  [{ earnPaisePerPoint: 10.5 }, /Points per/],
  [{ redeemPaisePerPoint: 0 }, /Value per point/],
  [{ minRedeemPoints: 0 }, /Minimum redemption/],
  [{ maxRedeemPaise: 99 }, /Maximum discount/],
  [{ maxRedeemPercent: 101 }, /Maximum discount percent/],
  [{ maxEarnPerOrder: 0 }, /Maximum points per order/],
  [{ dailyEarnCap: 0 }, /Daily points cap/],
  [{ redeemPaisePerPoint: 20_000, earnPaisePerPoint: 10_000 }, /worth more than/],
];
for (const [body, message] of invalid) assert.throws(() => parseLoyaltyInput(body), message);

const dto = loyaltyProgramDto(custom);
assert.deepEqual(Object.keys(dto).sort(), Object.keys(DEFAULT_PROGRAM).sort());
assert.notEqual(dto, custom, "the DTO is a copy");

// --- Earning ---------------------------------------------------------------------------------
const program = { ...DEFAULT_PROGRAM, enabled: true };
assert.equal(calculateEarnedPoints(program, 100_000), 10, "₹1,000 at ₹100 per point earns 10 points");
assert.equal(calculateEarnedPoints(program, 99_999), 9, "partial spend never rounds up");
assert.equal(calculateEarnedPoints(program, 10_000), 1);
assert.equal(calculateEarnedPoints(program, 9_999), 0);
assert.equal(calculateEarnedPoints(DEFAULT_PROGRAM, 100_000), 0, "a disabled program earns nothing");
assert.equal(calculateEarnedPoints({ ...program, maxEarnPerOrder: 3 }, 100_000), 3, "per-order cap applies");
for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
  assert.equal(calculateEarnedPoints(program, bad), 0, `invalid payable ${bad}`);
}

// --- Redemption ------------------------------------------------------------------------------
assert.deepEqual(planRedemption(program, 50, 20, 100_000), { points: 20, discountPaise: 2_000 });
assert.deepEqual(planRedemption(program, 5, 20, 100_000), { points: 5, discountPaise: 500 }, "balance caps redemption");
assert.deepEqual(planRedemption(program, 50, 9, 100_000), { points: 0, discountPaise: 0 }, "below the minimum earns no discount");
assert.deepEqual(planRedemption(DEFAULT_PROGRAM, 50, 20, 100_000), { points: 0, discountPaise: 0 }, "disabled program");
assert.deepEqual(planRedemption(program, 50, 100, 1_000), { points: 5, discountPaise: 500 }, "percentage cap keeps a small basket above zero");

// Percentage cap: ₹400 post-offer, 50% = ₹200, ₹1 per point.
assert.deepEqual(planRedemption(program, 500, 400, 40_000), { points: 200, discountPaise: 20_000 });
// Absolute cap: ₹5,000 basket but a ₹200 maximum.
assert.deepEqual(planRedemption(program, 500, 500, 500_000), { points: 200, discountPaise: 20_000 });
// A point cannot cover more than its configured value.
assert.deepEqual(planRedemption({ ...program, redeemPaisePerPoint: 250 }, 100, 100, 100_000), { points: 80, discountPaise: 20_000 });
for (const bad of [0, -1, 1.2, Number.NaN]) {
  assert.deepEqual(planRedemption(program, 50, bad, 100_000), { points: 0, discountPaise: 0 });
}
assert.deepEqual(planRedemption(program, Number.NaN, 20, 100_000), { points: 0, discountPaise: 0 });
assert.deepEqual(planRedemption(program, 50, 20, -1), { points: 0, discountPaise: 0 });

assert.equal(estimatedValuePaise(program, 500), 20_000, "displayed value respects the per-order cap");
assert.equal(estimatedValuePaise(program, -5), 0);

console.log("PASS: loyalty points, caps and redemption math");

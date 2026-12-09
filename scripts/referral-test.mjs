import assert from "node:assert/strict";
import {
  INVITE_TTL_DAYS,
  REFERRAL_CODE_PATTERN,
  REWARD_LIMIT,
  REWARD_MIN_ORDER_PAISA,
  REWARD_PAISA,
  REWARD_TTL_DAYS,
  isReferralCode,
  newReferralCode,
  nextReferralStatus,
  referralEligible,
  referralLink,
  referralNotificationDedupeKey,
  rewardTerms,
} from "../src/lib/referral.ts";

// Invite tokens are 64 high-entropy hex characters; only their hash is stored.
const code = newReferralCode();
assert.equal(code.length, 64);
assert.match(code, REFERRAL_CODE_PATTERN);
assert.equal(isReferralCode(code), true);
assert.equal(isReferralCode("A".repeat(64)), true);
assert.equal(isReferralCode("a".repeat(32)), false);
assert.equal(isReferralCode("z".repeat(64)), false);
assert.equal(isReferralCode(` ${code}`), false);
assert.equal(isReferralCode(123), false);
assert.equal(isReferralCode(null), false);
assert.equal(isReferralCode(undefined), false);
const codes = new Set(Array.from({ length: 32 }, () => newReferralCode()));
assert.equal(codes.size, 32, "generated invite codes must be unique");

// Links stay relative by default and encode every query value.
const businessId = "11111111-1111-4111-8111-111111111111";
const link = referralLink(businessId, code);
assert.equal(link.startsWith("/marketplace?business="), true);
assert.equal(link.includes("http"), false, "default link must be relative");
assert.equal(new URL(link, "https://example.test").searchParams.get("business"), businessId);
assert.equal(new URL(link, "https://example.test").searchParams.get("ref"), code);
assert.ok(link.includes(`business=${encodeURIComponent(businessId)}`));
assert.ok(link.includes(`ref=${encodeURIComponent(code)}`));
assert.ok(referralLink("business id", "ref code").includes("business=business%20id&ref=ref%20code"));
const withOrigin = referralLink(businessId, code, "https://example.test/");
assert.equal(withOrigin.startsWith("https://example.test/marketplace?"), true);
assert.equal(withOrigin.includes("//marketplace"), false);

// Fixed v1 terms are factual: a discount, not money.
assert.equal(INVITE_TTL_DAYS, 90);
assert.equal(REWARD_PAISA, 10000);
assert.equal(REWARD_MIN_ORDER_PAISA, 20000);
assert.equal(REWARD_TTL_DAYS, 30);
assert.equal(REWARD_LIMIT, 5);
assert.ok(rewardTerms.includes("₹100"), "terms name the discount amount");
assert.ok(rewardTerms.includes("₹200"), "terms name the minimum order");
assert.ok(rewardTerms.includes("30 days"), "terms name the validity window");
for (const phrase of ["cash", "wallet", "credit", "payout", "guaranteed"]) {
  assert.equal(rewardTerms.toLowerCase().includes(phrase), false, `reward terms must not say "${phrase}"`);
}

// Reward notifications collapse retries for the same conversion only.
const conversionId = "22222222-2222-4222-8222-222222222222";
const otherId = "33333333-3333-4333-8333-333333333333";
const dedupeKey = referralNotificationDedupeKey(conversionId);
assert.equal(dedupeKey, referralNotificationDedupeKey(conversionId));
assert.notEqual(dedupeKey, referralNotificationDedupeKey(otherId));
assert.ok(dedupeKey.includes(conversionId));

// Eligibility refuses self-referral, stale invites, prior friends, live duplicates and cap exhaustion.
const eligible = {
  self: false,
  inviteExpired: false,
  inviteRevoked: false,
  priorCompleted: false,
  liveConversion: false,
  capReached: false,
};
assert.equal(referralEligible(eligible), true);
for (const blocked of ["self", "inviteExpired", "inviteRevoked", "priorCompleted", "liveConversion", "capReached"]) {
  assert.equal(referralEligible({ ...eligible, [blocked]: true }), false, `${blocked} must block a referral`);
}

// Only pending conversions move; rewarded/void/capped are terminal.
assert.equal(nextReferralStatus("pending", "complete"), "rewarded");
assert.equal(nextReferralStatus("pending", "void"), "void");
assert.equal(nextReferralStatus("pending", "cap"), "capped");
for (const terminal of ["rewarded", "void", "capped"]) {
  for (const event of ["complete", "void", "cap"]) {
    assert.equal(nextReferralStatus(terminal, event), terminal);
  }
}

console.log("PASS: referral code, link, terms, eligibility and status rules");

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { notificationCopy } from "../src/lib/customer-notification-copy.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const sources = {
  earnings: read("../src/components/merchant-app.tsx"),
  payouts: read("../src/components/finance-tabs.tsx"),
  payoutAutomation: read("../src/components/finance-tabs/parts.tsx"),
  checkout: read("../src/components/marketplace-app.tsx"),
  notificationCopy: read("../src/lib/customer-notification-copy.ts"),
  notifications: read("../src/lib/customer-notifications.ts"),
  exports: read("../src/app/api/merchant/exports/route.ts"),
  // Only shipping copy is banned; code comments may explain what is not offered.
  referralRules: read("../src/lib/referral.ts").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, ""),
  referralUI: read("../src/components/marketplace-app.tsx"),
  loyaltyRules: read("../src/lib/loyalty-core.ts").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, ""),
  loyaltyCustomer: read("../src/components/loyalty-card.tsx"),
  loyaltyMerchant: read("../src/components/loyalty-panel.tsx"),
};

/** Claims that must not ship: capture projections are not deposits, and statuses are not delivery facts. */
const banned = [
  ["earnings", "Net deposited"],
  ["earnings", "No confirmed deposits yet"],
  ["earnings", "Confirmed Marketplace deposits"],
  ["earnings", "Paid settlements"],
  ["earnings", "Confirmed deposits in this range"],
  ["earnings", "Awaiting Marketplace payouts"],
  ["payouts", "Payout ledger"],
  ["payouts", "Bank/UPI movements, distinct from provider capture."],
  ["payoutAutomation", "Automatic owner payouts"],
  ["payoutAutomation", "will not be paid in this batch"],
  ["payoutAutomation", "Approved and queued in Marketplace"],
  ["payouts","Payout approved and queued"],
  ["exports", "Net paid (INR)"],
  ["exports", "Paid settlements"],
  ["checkout", "so the rider can find you"],
  ["notificationCopy", "Out for delivery"],
  ["notificationCopy", "Your order is on its way."],
  ["referralRules", "cashback"],
  ["referralRules", "wallet credit"],
  ["referralRules", "payout"],
  ["referralRules", "guaranteed saving"],
  ["referralUI", "cashback"],
  ["referralUI", "wallet credit"],
  ["referralUI", "payout"],
  ["referralUI", "guaranteed saving"],
  ["loyaltyRules", "cashback"],
  ["loyaltyRules", "wallet credit"],
  ["loyaltyRules", "payout"],
  ["loyaltyCustomer", "cashback"],
  ["loyaltyCustomer", "wallet credit"],
  ["loyaltyCustomer", "payout"],
  ["loyaltyMerchant", "cashback"],
  ["loyaltyMerchant", "wallet credit"],
  ["loyaltyMerchant", "payout"],
];
for (const [source, phrase] of banned) {
  const body = source.startsWith("referral") || source.startsWith("loyalty") ? sources[source].toLowerCase() : sources[source];
  assert.ok(!body.includes(phrase), `${source} must not claim "${phrase}"`);
}

const required = [
  ["earnings", "Net settled"],
  ["earnings", "Provider-confirmed net from Marketplace settlements"],
  ["earnings", "Provider-confirmed captures in this range"],
  ["payouts", "Recorded payout entries"],
  ["payouts", "no transfer is initiated here"],
  ["payoutAutomation", "Payout preview &amp; approval"],
  ["payoutAutomation", "Payout workflow enabled"],
  ["payoutAutomation", "Approval intent recorded in Marketplace"],
  ["payouts","Payout approval intent recorded in Marketplace"],
  ["exports", "Net settled (INR)"],
  ["exports", "Provider-confirmed settlements"],
  ["checkout", "so the business can find you for delivery"],
  ["notificationCopy", "Delivery status unavailable"],
  ["notifications", "orderStatusNotificationDetail(state.status)"],
  ["notificationCopy", 'status !== "out_for_delivery"'],
  ["loyaltyCustomer", "Points have no cash value"],
  ["loyaltyMerchant", "not cash"],
];
for (const [source, phrase] of required) {
  assert.ok(sources[source].includes(phrase), `${source} must include "${phrase}"`);
}

const legacy = notificationCopy("order_status", "out_for_delivery");
assert.equal(legacy.title, "Delivery status unavailable");
assert.ok(!JSON.stringify(legacy).toLowerCase().includes("on its way"));
assert.equal(notificationCopy("delivery", "PICKED_UP").title, "Order collected", "verified delivery copy stays usable");

console.log("PASS: customer-facing copy does not invent deposits, payouts, riders or delivery claims");

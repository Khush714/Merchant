#!/usr/bin/env node
/**
 * Narrative only — not an automated test and not part of `npm test`.
 * Moved from scripts/ so it is not mistaken for a runnable check.
 *
 * It describes the paired status-mirroring seam at a high level. Order actions and
 * delivery facts are verified by `scripts/paired-flow-test.mjs` and
 * `scripts/delivery-workflow-test.mjs`; this file makes no implementation claims.
 */

console.log("Paired status mirroring (narrative overview)");
console.log("");
console.log("1. Merchant -> Marketplace");
console.log("   Paired orders send explicit actions (ACCEPT, MARK_READY, RECORD_BOOKING,");
console.log("   CONFIRM_PICKUP, CONFIRM_DELIVERY, REJECT, CANCEL) with a stable idempotency key.");
console.log("   Merchant never sends payment status, amounts or tenant identifiers.");
console.log("");
console.log("2. Marketplace -> Merchant");
console.log("   Merchant polls the authenticated Marketplace order feed. The response is");
console.log("   validated and merged into the local DTO, including explicit delivery state.");
console.log("   Legacy OUT_FOR_DELIVERY is read-only and never claims a pickup.");
console.log("");
console.log("Verification lives in npm test, not in this narrative script.");

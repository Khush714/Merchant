import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  QUICK_PAUSE_MINUTES,
  QUICK_PAUSE_REASONS,
  cleanClosureReason,
  closedNotice,
  closureState,
  indiaDate,
  parseClosureUntil,
  parseQuickPauseMinutes,
  parseScheduledLeaves,
} from "../src/lib/closure.ts";

const now = new Date("2026-11-19T06:00:00.000Z"); // 11:30 IST
assert.equal(indiaDate(now), "2026-11-19");
assert.equal(closureState({ isOpen: true }, now).closed, false);
assert.equal(closureState({ isOpen: false }, now).closed, true);

const until = parseClosureUntil("2026-11-19T08:00:00.000Z", now);
assert.equal(closureState({ isOpen: true, closureUntil: until, closureReason: "Private event" }, now).closed, true);
// An expired window restores the base switch without a background job.
assert.equal(closureState({ isOpen: true, closureUntil: "2026-11-19T05:00:00.000Z" }, now).closed, false);

const leaves = parseScheduledLeaves([
  { date: "2026-11-19", reason: "Festival" },
  { date: "2026-11-19", reason: "duplicate" },
]);
assert.equal(leaves.length, 1);
assert.equal(leaves[0].reason, "Festival");
assert.equal(closureState({ isOpen: true, scheduledLeaves: leaves }, now).closed, true);
assert.equal(closureState({ isOpen: true, scheduledLeaves: leaves }, new Date("2026-11-20T06:00:00.000Z")).closed, false);

assert.equal(cleanClosureReason("  Lunch service  "), "Lunch service");
assert.throws(() => parseClosureUntil("2026-11-19T05:00:00.000Z", now));
assert.throws(() => parseScheduledLeaves([{ date: "2026-02-30" }]));
assert.throws(() => parseScheduledLeaves(Array.from({ length: 61 }, (_, i) => ({ date: "2026-12-01" }))));

// Mode A: quick pause reasons and durations are resolved against the server clock.
assert.deepEqual([...QUICK_PAUSE_MINUTES], [30, 60, 120]);
assert.ok(QUICK_PAUSE_REASONS.includes("Low staff"));
assert.ok(QUICK_PAUSE_REASONS.includes("Peak rush"));
assert.equal(parseQuickPauseMinutes(30, now), "2026-11-19T06:30:00.000Z");
assert.throws(() => parseQuickPauseMinutes(4, now));
assert.throws(() => parseQuickPauseMinutes(43201, now));
assert.throws(() => parseQuickPauseMinutes(30.5, now));

const paused = closureState({ isOpen: true, closureUntil: "2026-11-19T08:00:00.000Z", closureReason: "Low staff" }, now);
assert.equal(paused.source, "pause");
assert.equal(paused.closed, true);
assert.match(closedNotice(paused), /Back around/i);
assert.doesNotMatch(closedNotice(paused), /Low staff/, "the internal reason must not leak to customers");
assert.equal(closureState({ isOpen: false }, now).source, "switch");
assert.equal(closureState({ isOpen: true, scheduledLeaves: leaves }, now).source, "leave");
assert.equal(closureState({ isOpen: true }, now).source, "open");
assert.equal(closedNotice(closureState({ isOpen: true }, now)), "");

// A paused listing stays discoverable but is marked offline; checkout blocks creation.
const storefront = readFileSync(new URL("../src/app/api/marketplace/route.ts", import.meta.url), "utf8");
assert.ok(storefront.includes("function storefrontStatus("));
assert.ok(storefront.includes("const accepting = withinHours && !closure.closed;"));
assert.ok(storefront.includes('status.notice || "This business is not currently accepting orders."'));
assert.ok(!storefront.includes("rows.filter((business) => withinOperatingHours(business))"), "paused listings must stay discoverable");
const customerUi = readFileSync(new URL("../src/components/marketplace-app.tsx", import.meta.url), "utf8");
assert.ok(customerUi.includes('accepting === false ? "OFFLINE" : "OPEN"'));
assert.ok(customerUi.includes("disabled={busy || !!pending || selected.accepting === false}"));

// A paired pause is a hard stop upstream, not just a local overlay: an older
// Marketplace keeps creating orders unless isActive is turned off.
const pauseHelper = readFileSync(new URL("../src/lib/store-pause.ts", import.meta.url), "utf8");
assert.ok(pauseHelper.includes("const upstreamActive = closed ? false : isOpen;"));
assert.ok(pauseHelper.includes("isActive: upstreamActive"));
assert.ok(pauseHelper.includes("export async function reconcileExpiredPause("));
const businessApi = readFileSync(new URL("../src/app/api/merchant/business/route.ts", import.meta.url), "utf8");
const overviewApi = readFileSync(new URL("../src/app/api/merchant/overview/route.ts", import.meta.url), "utf8");
assert.ok(businessApi.includes("await reconcileExpiredPause(business)"));
assert.ok(overviewApi.includes("await reconcileExpiredPause(storedBusiness)"));
// A remote response without the overlay fields must not clear a local pause.
const payload = readFileSync(new URL("../src/lib/marketplace-payload.ts", import.meta.url), "utf8");
assert.ok(payload.includes("const paused = until !== null && !Number.isNaN(until.getTime()) && until.getTime() > Date.now();"));
assert.ok(payload.includes("isOpen: paused && typeof local.isOpen === \"boolean\" ? local.isOpen : remote.isActive"));
assert.ok(payload.includes("...(remote.closureUntil !== undefined ? { closureUntil: remote.closureUntil } : {})"));

// The merchant Home page carries a prominent offline banner that follows live state.
const merchantUi = readFileSync(new URL("../src/components/merchant-app.tsx", import.meta.url), "utf8");
assert.ok(merchantUi.includes('className="store-offline-banner" role="status"'));
assert.ok(merchantUi.includes('Your store is offline — not accepting new orders'));
assert.ok(merchantUi.includes("business?.approvalStatus === \"approved\" && !accepting && !demo"));

console.log("PASS: temporary closure, quick pause, offline storefront and paired hard-stop rules");

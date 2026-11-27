import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  normalizePayoutChecksum,
  normalizePayoutCycle,
  normalizePayoutReference,
  parsePayoutBatch,
  parsePayoutPreview,
  parsePayoutSettings,
  PayoutAutomationPayloadError,
} from "../src/lib/payout-automation-payload.ts";

const checksum = "a".repeat(32);
const reference = `pb_${"b".repeat(24)}`;
const settingsPayload = {
  ok: true,
  settings: { cycle: "weekly", enabled: true, updatedAt: "2026-11-20T10:00:00.000Z" },
};
const previewPayload = {
  ok: true,
  ...settingsPayload,
  window: {
    cycle: "weekly",
    periodStart: "2026-11-16T00:00:00.000Z",
    periodEnd: "2026-11-23T00:00:00.000Z",
    idempotencyKey: "weekly:2026-11-16",
  },
  available: true,
  overflow: false,
  preview: {
    lines: [],
    totals: { grossPaise: 50_000, commissionPaise: 1_500, refundPaise: 0, adjustmentPaise: 0, netPaise: 48_500, lineCount: 1 },
    exclusions: [{ settlementExternalId: "payment:unverified", reason: "unverified" }],
    checksum,
  },
  notice: "Preview only. No bank transfer has been created.",
};
const batchPayload = {
  ok: true,
  batch: {
    reference,
    cycle: "weekly",
    status: "PREVIEW",
    periodStart: "2026-11-16T00:00:00.000Z",
    periodEnd: "2026-11-23T00:00:00.000Z",
    idempotencyKey: "weekly:2026-11-16",
    checksum,
    netPaise: 48_500,
    lineCount: 1,
    approvedAt: null,
    paidAt: null,
    createdAt: "2026-11-24T05:00:00.000Z",
    notice: "Preview only. Approval rechecks the money snapshot before queueing.",
    lines: [{ settlementExternalId: "payment:pay_1", amountPaise: 48_500 }],
  },
};

const settings = parsePayoutSettings(settingsPayload);
assert.equal(settings.cycle, "weekly");
assert.equal(settings.enabled, true);

const preview = parsePayoutPreview(previewPayload);
assert.equal(preview.checksum, checksum);
assert.equal(preview.totals.netPaise, 48_500);
assert.equal(preview.exclusions[0].reason, "unverified");
assert.equal(preview.window.idempotencyKey, "weekly:2026-11-16");

const batch = parsePayoutBatch(batchPayload);
assert.equal(batch.reference, reference);
assert.equal(batch.status, "PREVIEW");
assert.equal(batch.lines[0].amountPaise, 48_500);

assert.equal(normalizePayoutCycle(" FORTNIGHTLY "), "fortnightly");
assert.throws(() => normalizePayoutCycle("biweekly"), PayoutAutomationPayloadError);
assert.equal(normalizePayoutChecksum(checksum.toUpperCase()), checksum);
assert.equal(normalizePayoutReference(reference.toUpperCase()), reference);
assert.throws(() => normalizePayoutChecksum("not-a-hash"), PayoutAutomationPayloadError);
assert.throws(() => normalizePayoutReference("../../admin"), PayoutAutomationPayloadError);

for (const bad of [
  { ok: true, settings: { cycle: "biweekly", enabled: true, updatedAt: null } },
  { ok: false },
  { ...previewPayload, preview: { ...previewPayload.preview, totals: { ...previewPayload.preview.totals, netPaise: -1 } } },
  { ...batchPayload, batch: { ...batchPayload.batch, checksum: "short" } },
]) {
  const parse = "preview" in bad ? parsePayoutPreview : "batch" in bad ? parsePayoutBatch : parsePayoutSettings;
  assert.throws(() => parse(bad), PayoutAutomationPayloadError);
}

const read = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8");
const readRoute = read("../src/app/api/merchant/payout-automation/route.ts");
const settingsRoute = read("../src/app/api/merchant/payout-automation/settings/route.ts");
const batchRoute = read("../src/app/api/merchant/payout-automation/batches/route.ts");
const approveRoute = read("../src/app/api/merchant/payout-automation/batches/[reference]/approve/route.ts");
const service = read("../src/lib/payout-automation.ts");

assert.match(readRoute, /requireBusiness\("settlements\.read"\)/);
assert.match(readRoute, /PAYOUT_AUTOMATION_NO_STORE/);
assert.match(service, /Cache-Control.*no-store/);
for (const [name, source] of [["settings", settingsRoute], ["batch", batchRoute], ["approve", approveRoute]]) {
  assert.match(source, /export const dynamic = "force-dynamic"/, name);
  assert.match(source, /requireBusiness\("finance\.write"\)/, name);
  assert.match(source, /sameOrigin\(request\)/, name);
  assert.match(source, /rateLimit\(request/, name);
  assert.match(source, /recordAudit\(/, name);
}
assert.match(approveRoute, /body\.checksum/);
assert.match(service, /preview\/batches|payouts\/batches/);
assert.doesNotMatch(service, /\bfetch\s*\(/);

// Every upstream call carries the capability the Merchant route just checked.
assert.equal((service.match(/marketplaceFetch\(/g) ?? []).length, 5);
assert.equal((service.match(/"settlements\.read"/g) ?? []).length, 2);
assert.equal((service.match(/"finance\.write"/g) ?? []).length, 3);
assert.match(
  readFileSync(new URL("../src/lib/payouts.ts", import.meta.url), "utf8"),
  /integration\/merchant\/payouts"[^\n]+"settlements\.read"/,
);

console.log("PASS: owner payout automation contract and route wiring");

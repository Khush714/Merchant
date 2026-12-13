import assert from "node:assert/strict";
import {
  DEFAULT_GST_SETTINGS,
  GST_RATE_BPS,
  gstSettingsPayload,
  gstStateCodeFromGstin,
  normalizeGstSettings,
  normalizeGstinForSettings,
} from "../src/lib/gst-settings.ts";
import { parseRemoteGstSettingsResponse } from "../src/lib/marketplace-payload.ts";

const registeredInput = {
  gstRegistered: true,
  gstin: "24aaaaa0000a1z5",
  gstRateBps: 500,
  gstInclusive: false,
  hsnSacCode: "996331",
};

assert.equal(normalizeGstinForSettings("24-AAAAA-0000-A1Z5"), "24AAAAA0000A1Z5");
assert.throws(() => normalizeGstinForSettings("24AAAAA0000A1Z"), /15-character GSTIN/);
assert.equal(gstStateCodeFromGstin("24AAAAA0000A1Z5"), "24");
assert.equal(gstStateCodeFromGstin("A1"), "");

const normalized = normalizeGstSettings({ ...registeredInput, gstStateCode: "99" });
assert.deepEqual(normalized, {
  gstRegistered: true,
  gstin: "24AAAAA0000A1Z5",
  gstStateCode: "24",
  gstRateBps: 500,
  gstInclusive: false,
  hsnSacCode: "996331",
});
assert.deepEqual(gstSettingsPayload(normalized), { ...registeredInput, gstin: "24AAAAA0000A1Z5" });
assert.equal("gstStateCode" in gstSettingsPayload(normalized), false, "clients cannot write a separate state code");
for (const gstRateBps of GST_RATE_BPS) {
  assert.equal(normalizeGstSettings({ ...registeredInput, gstRateBps }).gstRateBps, gstRateBps);
}

assert.throws(() => normalizeGstSettings({ ...registeredInput, gstin: "" }), /Add a GSTIN/);
assert.throws(() => normalizeGstSettings({ ...registeredInput, gstin: "24AAAAA0000A1Z" }), /15-character GSTIN/);
assert.throws(() => normalizeGstSettings({ ...registeredInput, gstRateBps: 300 }), /standard GST rate/);
assert.throws(() => normalizeGstSettings({ ...registeredInput, gstRateBps: "500" }), /standard GST rate/);
assert.throws(() => normalizeGstSettings({ ...registeredInput, gstInclusive: "false" }), /true or false/);
assert.throws(() => normalizeGstSettings({ ...registeredInput, hsnSacCode: "" }), /4 to 8 digit/);
assert.throws(() => normalizeGstSettings({ ...registeredInput, hsnSacCode: "123" }), /4 to 8 digit/);
assert.throws(() => normalizeGstSettings({ ...registeredInput, hsnSacCode: "99633123A" }), /4 to 8 digit/);
assert.deepEqual(normalizeGstSettings({
  gstRegistered: false,
  gstin: "partial",
  gstRateBps: 2800,
  gstInclusive: true,
  hsnSacCode: "bad",
}), DEFAULT_GST_SETTINGS, "turning GST off mirrors Marketplace's reset semantics");

const remote = parseRemoteGstSettingsResponse({ ok: true, restaurant: normalized });
assert.deepEqual(remote, normalized);
assert.deepEqual(parseRemoteGstSettingsResponse({
  ok: true,
  restaurant: { ...DEFAULT_GST_SETTINGS, gstin: null, gstStateCode: null },
}), DEFAULT_GST_SETTINGS);
assert.throws(() => parseRemoteGstSettingsResponse({ ok: false, restaurant: normalized }), /acknowledge/);
assert.throws(() => parseRemoteGstSettingsResponse({ ok: true, restaurant: { ...normalized, gstStateCode: "27" } }), /does not match/);
assert.throws(() => parseRemoteGstSettingsResponse({ ok: true, restaurant: { ...normalized, gstRateBps: 300 } }), /non-standard GST rate/);
assert.throws(() => parseRemoteGstSettingsResponse({ ok: true, restaurant: { ...normalized, gstin: "bad" } }), /invalid GSTIN/);
assert.throws(() => parseRemoteGstSettingsResponse({ ok: true, restaurant: { ...normalized, hsnSacCode: "ABC" } }), /invalid HSN/);

console.log("PASS: GST settings validation, state derivation and Marketplace response parsing");

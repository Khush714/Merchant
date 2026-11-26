/**
 * Offer validation and discount math. Discounts change order totals on the server, so these helpers
 * are money-critical even though the existing offer tests only exercise the HTTP CRUD happy paths.
 */
import assert from "node:assert/strict";
import {
  OFFER_CODE_MAX, OFFER_CODE_PATTERN, calculateDiscount, discountLabel,
  isOfferLive, offerDto, parseOfferInput, publicOfferDto,
} from "../src/lib/offers.ts";

const validBody = {
  code: " save10 ",
  title: "Save on lunch",
  description: "Weekday special",
  discountType: "percent",
  value: "10",
  minOrder: "10000",
  maxDiscount: "5000",
  usageLimit: "25",
  startsAt: "2026-06-01T00:00:00.000Z",
  endsAt: "2026-06-30T23:59:59.000Z",
};

// --- Input validation -------------------------------------------------------------------------
const parsed = parseOfferInput(validBody);
assert.deepEqual(parsed, {
  code: "SAVE10", title: "Save on lunch", description: "Weekday special",
  discountType: "percent", value: 10, minOrder: 10_000, maxDiscount: 5_000, usageLimit: 25,
  active: true,
  startsAt: "2026-06-01T00:00:00.000Z", endsAt: "2026-06-30T23:59:59.000Z",
});
assert.equal(OFFER_CODE_PATTERN.test("save10"), false, "codes are normalised to uppercase");
assert.equal(OFFER_CODE_PATTERN.test("SAVE-10"), true);
assert.equal(OFFER_CODE_MAX, 40);

const defaults = parseOfferInput({ code: "flat100", title: "Flat hundred", discountType: "flat", value: 10000 });
assert.equal(defaults.code, "FLAT100");
assert.equal(defaults.minOrder, 0);
assert.equal(defaults.maxDiscount, null);
assert.equal(defaults.usageLimit, null);
assert.equal(defaults.startsAt, null);
assert.equal(defaults.endsAt, null);
assert.equal(defaults.active, true, "offers are active unless explicitly disabled");
assert.equal(parseOfferInput({ ...validBody, active: false }).active, false);

const invalid = [
  [{ ...validBody, code: "ab" }, /code of 3/],
  [{ ...validBody, code: "bad code!" }, /code of 3/],
  [{ ...validBody, title: "x" }, /title/],
  [{ ...validBody, description: "x".repeat(301) }, /description/],
  [{ ...validBody, discountType: "percent", value: 0 }, /1% and 100%/],
  [{ ...validBody, discountType: "percent", value: 101 }, /1% and 100%/],
  [{ ...validBody, discountType: "percent", value: 10.5 }, /1% and 100%/],
  [{ ...validBody, discountType: "flat", value: 99 }, /flat discount/],
  [{ ...validBody, discountType: "flat", value: 10_000_001 }, /flat discount/],
  [{ ...validBody, minOrder: -1 }, /minimum order/],
  [{ ...validBody, maxDiscount: 99 }, /maximum discount/],
  [{ ...validBody, usageLimit: 0 }, /usage limit/],
  [{ ...validBody, active: "yes" }, /offer status/],
  [{ ...validBody, startsAt: "not-a-date" }, /start date/],
  [{ ...validBody, endsAt: 123 }, /end date/],
  [{ ...validBody, startsAt: "2026-06-30T00:00:00Z", endsAt: "2026-06-01T00:00:00Z" }, /end date must be after/i],
];
for (const [body, message] of invalid) {
  assert.throws(() => parseOfferInput(body), message, `must reject ${JSON.stringify(body).slice(0, 90)}`);
}

// --- Discount calculation ---------------------------------------------------------------------
assert.equal(calculateDiscount({ discountType: "percent", value: 10, maxDiscount: null }, 100_000), 10_000);
assert.equal(calculateDiscount({ discountType: "percent", value: 10, maxDiscount: null }, 999), 99, "percent discounts round down in paise");
assert.equal(calculateDiscount({ discountType: "percent", value: 10, maxDiscount: 5_000 }, 100_000), 5_000, "cap is applied");
assert.equal(calculateDiscount({ discountType: "flat", value: 2_500, maxDiscount: null }, 100_000), 2_500);
assert.equal(calculateDiscount({ discountType: "flat", value: 200_000, maxDiscount: null }, 100_000), 100_000, "a discount cannot exceed the subtotal");
assert.equal(calculateDiscount({ discountType: "flat", value: -100, maxDiscount: null }, 100_000), 0, "negative values cannot add money");
for (const subtotal of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
  assert.equal(calculateDiscount({ discountType: "percent", value: 10, maxDiscount: null }, subtotal), 0, `invalid subtotal ${subtotal}`);
}

// --- Offer window -----------------------------------------------------------------------------
const now = new Date("2026-06-15T12:00:00.000Z");
assert.equal(isOfferLive({ startsAt: null, endsAt: null }, now), true, "unbounded offers are live");
assert.equal(isOfferLive({ startsAt: "2026-06-16T00:00:00Z", endsAt: null }, now), false, "future start");
assert.equal(isOfferLive({ startsAt: null, endsAt: "2026-06-14T00:00:00Z" }, now), false, "past end");
assert.equal(isOfferLive({ startsAt: null, endsAt: "2026-06-15T12:00:00Z" }, now), false, "end is exclusive");
assert.equal(isOfferLive({ startsAt: "2026-06-15T12:00:00Z", endsAt: null }, now), true, "start is inclusive");
assert.equal(isOfferLive({ startsAt: new Date("2026-06-16T00:00:00Z"), endsAt: new Date("2026-06-20T00:00:00Z") }, now), false);
assert.equal(isOfferLive({ startsAt: "nonsense", endsAt: "nonsense" }, now), true, "unparseable dates do not hide an offer");

// --- DTOs must not leak merchant-only fields to the public menu --------------------------------
const row = {
  id: "offer-1", businessId: "business-secret", code: "SAVE10", title: "Save ten", description: "Lunch",
  discountType: "surprise", value: 10, minOrder: 10_000, maxDiscount: 5_000,
  startsAt: null, endsAt: new Date("2026-06-30T00:00:00.000Z"), usageLimit: 25,
  active: true, archived: false,
  createdAt: new Date("2026-01-01T00:00:00.000Z"), updatedAt: new Date("2026-02-01T00:00:00.000Z"),
};
const publicOffer = publicOfferDto(row);
assert.deepEqual(Object.keys(publicOffer), [
  "code", "title", "description", "discountType", "value", "minOrder", "maxDiscount", "startsAt", "endsAt",
]);
assert.equal(publicOffer.discountType, "percent", "unknown types fall back safely");
assert.equal(publicOffer.startsAt, null);
assert.equal(publicOffer.endsAt, "2026-06-30T00:00:00.000Z");
for (const field of ["id", "businessId", "usageLimit", "active", "archived", "createdAt", "updatedAt"]) {
  assert.equal(field in publicOffer, false, `public offers must not expose ${field}`);
}

const merchantOffer = offerDto(row, { redemptions: 3, discountGiven: 1_200, influencedGross: 50_000 });
assert.equal(merchantOffer.id, "offer-1");
assert.equal(merchantOffer.businessId, "business-secret");
assert.equal(merchantOffer.usageLimit, 25);
assert.equal(merchantOffer.createdAt, "2026-01-01T00:00:00.000Z");
assert.equal(merchantOffer.redemptions, 3);
assert.equal(merchantOffer.discountGiven, 1_200);
assert.equal(merchantOffer.influencedGross, 50_000);
assert.equal(offerDto(row).redemptions, 0, "metrics default to zero");
assert.equal(discountLabel({ discountType: "flat", value: 10_000 }), "₹100 off");
assert.equal(discountLabel({ discountType: "percent", value: 10 }), "10% off");

console.log("offer-pricing: validation, discount math, windows and public DTO redaction OK");

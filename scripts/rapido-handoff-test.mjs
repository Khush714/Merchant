import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildRapidoHandoff, rapidoHandoffFields } from "../src/lib/rapido-handoff.ts";
import { emptyDelivery } from "../src/lib/delivery-workflow.ts";

const order = {
  orderNumber: 4242,
  customerName: "Asha",
  customerNote: "Ring the bell",
  customerPhone: "9000000004",
  deliveryAddress: "12 Main Street",
  items: [{ id: "1", name: "Masala dosa", quantity: 2, unitPrice: 10_000 }],
  delivery: emptyDelivery(),
};
const business = { name: "Curry Leaf", address: "1 Market Road" };

const fields = rapidoHandoffFields({ order, business });
assert.equal(fields.customerPhone, "9000000004");
assert.equal(fields.dropAddress, "12 Main Street");
assert.equal(fields.pickupAddress, "1 Market Road");
assert.equal(rapidoHandoffFields({ order: { ...order, customerPhone: "  " }, business: null }).customerPhone, "", "a blank phone is never copyable");

const text = buildRapidoHandoff({ order, business });
assert.match(text, /^Rapido booking handoff — order #4242/);
assert.match(text, /Pickup: Curry Leaf/);
assert.match(text, /Pickup address: 1 Market Road/);
assert.match(text, /Drop: 12 Main Street/);
assert.match(text, /Customer: Asha/);
assert.match(text, /Customer phone: 9000000004/);
assert.match(text, /Customer note: Ring the bell/);
assert.match(text, /2 × Masala dosa/);
assert.match(text, /Booking reference: <enter after booking>/);
assert.match(text, /Nothing is booked until you save the reference\./);
assert.doesNotMatch(text, /picked up|delivered|rider|eta|live location/i, "an unbooked order cannot claim progress");

const noPhone = buildRapidoHandoff({ order: { ...order, customerPhone: undefined }, business: null });
assert.doesNotMatch(noPhone, /customer phone/i, "a missing phone is never invented");
const blankPhone = buildRapidoHandoff({ order: { ...order, customerPhone: "   " }, business: null });
assert.doesNotMatch(blankPhone, /customer phone/i, "a blank phone is not a fact");

const recorded = buildRapidoHandoff({
  order: { ...order, delivery: { ...emptyDelivery(), state: "BOOKING_RECORDED", reference: "RAP-1", recordedAt: "2026-11-28T10:00:00.000Z" } },
});
assert.match(recorded, /Booking recorded: RAP-1/);
assert.doesNotMatch(recorded, /Picked up|Delivered/i);

const pickedUp = buildRapidoHandoff({
  order: { ...order, delivery: { ...emptyDelivery(), state: "PICKED_UP", pickupConfirmedAt: "2026-11-28T10:05:00.000Z" } },
});
assert.match(pickedUp, /Picked up/);
assert.doesNotMatch(pickedUp, /Delivered/i);

const delivered = buildRapidoHandoff({
  order: { ...order, delivery: { ...emptyDelivery(), state: "DELIVERED", deliveredAt: "2026-11-28T10:20:00.000Z" } },
});
assert.match(delivered, /Delivered/);

const awkward = buildRapidoHandoff({
  order: { ...order, customerName: "  Asha\u0007  ", deliveryAddress: "A".repeat(900) },
  business: null,
});
assert.match(awkward, /Customer: Asha/);
assert.equal(awkward.match(/A{500,}/)?.[0].length, 500, "copy stays bounded and control characters are removed");

const modal = readFileSync(new URL("../src/components/rapido-handoff.tsx", import.meta.url), "utf8");
assert.ok(modal.includes('href="https://rapido.bike"'), "only the generic Rapido site may be linked");
assert.ok(modal.includes('rel="noopener noreferrer"'));
assert.ok(modal.includes("Copy all") && modal.includes("Save booking"));
assert.ok(modal.includes("rapidoHandoffFields"), "copyable fields use the same pure facts as the full text");
assert.ok(modal.includes("Pickup address") && modal.includes("Delivery address") && modal.includes("Customer phone"));
assert.ok(modal.includes('aria-label={`Copy ${label}`}'), "each handoff detail has its own copy button");
assert.ok(modal.includes("useState(() => newIdempotencyKey())"), "one key is stable for modal retries");
assert.ok(modal.includes("Nothing is booked until you save the reference."));
assert.ok(!/rapido\.bike\/[^\s"']/.test(modal), "no invented deep link");
assert.ok(!/api\.rapido/i.test(modal), "no booking API call");

console.log("PASS: Rapido handoff copy is factual, generic and retry-safe");

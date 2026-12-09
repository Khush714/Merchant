import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  allowedActions, defaultDelivery, deliveryLabel, expectedStatusForAction, isCanonicalPickedUp,
  legacyNextStatusToAction, marketplaceStatusToLocal, nextDeliveryState, nextKitchenStatus,
  nextProviderDeliveryState,
} from "../src/lib/delivery-workflow.ts";
import { parseRemoteOrderAction, parseRemoteOrderMutation, parseRemoteOrders, serializeOrderAction } from "../src/lib/marketplace-payload.ts";
import { buildRapidoHandoff } from "../src/lib/rapido-handoff.ts";

const base = {
  id: "SV-12345", status: "ready", fulfilment: "delivery",
  delivery: defaultDelivery({ status: "ready", fulfilment: "delivery" }),
};

assert.equal(marketplaceStatusToLocal("OUT_FOR_DELIVERY"), "out_for_delivery", "legacy upstream status is display-only");
assert.equal(defaultDelivery({ status: "completed", fulfilment: "delivery" }).state, "UNVERIFIED", "kitchen completion is not delivery proof");
assert.equal(nextKitchenStatus("ACCEPT", "new", "delivery"), "preparing", "accepting starts preparation immediately");
assert.equal(nextKitchenStatus("ACCEPT", "accepted", "delivery"), null, "a new order cannot stop at accepted");
assert.equal(nextKitchenStatus("MARK_READY", "preparing", "delivery"), "ready");
assert.equal(nextKitchenStatus("MARK_READY", "accepted", "delivery"), "ready", "legacy accepted rows skip straight to ready");
assert.equal(nextKitchenStatus("MARK_READY", "ready", "delivery"), null, "marking ready twice must be rejected");
assert.equal(nextDeliveryState("CONFIRM_PICKUP", "NOT_STARTED", "delivery"), null, "pickup cannot be confirmed before a booking");
assert.equal(nextDeliveryState("CONFIRM_PICKUP", "BOOKING_RECORDED", "delivery"), "PICKED_UP");
assert.equal(nextDeliveryState("CONFIRM_DELIVERY", "PICKED_UP", "delivery"), "DELIVERED");
assert.equal(nextDeliveryState("COMPLETE_PICKUP", "BOOKING_RECORDED", "pickup"), "NOT_APPLICABLE");
assert.deepEqual(allowedActions(base), ["RECORD_BOOKING", "CANCEL"]);
assert.deepEqual(allowedActions({ ...base, status: "new" }), ["ACCEPT", "REJECT", "CANCEL"]);
assert.ok(!allowedActions({ ...base, status: "new" }).includes("START_PREPARING"), "new orders go straight from accept to preparing");
assert.deepEqual(allowedActions({ ...base, status: "preparing" }), ["MARK_READY"], "cancellation is not offered once preparation has started");
assert.deepEqual(allowedActions({ ...base, status: "accepted" }), ["MARK_READY", "CANCEL"], "legacy rows go straight to ready without a start step");
assert.deepEqual(allowedActions({ ...base, delivery: { ...base.delivery, state: "BOOKING_RECORDED" } }), ["CONFIRM_PICKUP", "CANCEL"]);
assert.deepEqual(allowedActions({ ...base, fulfilmentChannel: "POS" }), [], "POS orders never expose local actions");

const canonicalOut = {
  ...base, status: "out_for_delivery", fulfilmentChannel: "MERCHANT_APP",
  delivery: { ...base.delivery, state: "PICKED_UP" },
};
assert.equal(isCanonicalPickedUp(canonicalOut), true);
assert.deepEqual(allowedActions(canonicalOut), ["CONFIRM_DELIVERY"]);
assert.equal(expectedStatusForAction(canonicalOut, "CONFIRM_DELIVERY"), "OUT_FOR_DELIVERY");
assert.equal(expectedStatusForAction(canonicalOut, "CANCEL"), "OUT_FOR_DELIVERY");
assert.equal(expectedStatusForAction(canonicalOut, "RECORD_BOOKING"), null, "a picked-up order cannot be booked again");
const legacyLocal = { ...base, status: "out_for_delivery", delivery: { ...base.delivery, state: "UNVERIFIED" } };
assert.equal(isCanonicalPickedUp(legacyLocal), false);
assert.deepEqual(allowedActions(legacyLocal), [], "local legacy delivery rows stay read-only");
assert.equal(deliveryLabel(legacyLocal), "Delivery status unavailable");
assert.equal(nextProviderDeliveryState("PICKED_UP", "assigned"), null);
assert.equal(nextProviderDeliveryState("PICKED_UP", "out_for_delivery"), null);
assert.equal(nextProviderDeliveryState("PICKED_UP", "delivered"), "DELIVERED");
assert.equal(nextProviderDeliveryState("BOOKING_RECORDED", "delivered"), null, "bare delivery must not infer pickup");

assert.equal(legacyNextStatusToAction("accepted"), "ACCEPT");
assert.equal(legacyNextStatusToAction("accepted", "pickup", "ACCEPTED"), null, "an accepted row cannot be accepted again");
assert.equal(legacyNextStatusToAction("PREPARING"), "START_PREPARING");
assert.equal(legacyNextStatusToAction("PREPARING", "delivery", "PLACED"), "ACCEPT", "a legacy new-order client still accepts and starts preparing");
assert.equal(legacyNextStatusToAction("PREPARING", "delivery", "ACCEPTED"), "START_PREPARING", "legacy accepted rows keep a recovery path");
assert.equal(legacyNextStatusToAction("ready"), "MARK_READY");
assert.equal(legacyNextStatusToAction("completed", "pickup"), "COMPLETE_PICKUP");
assert.equal(legacyNextStatusToAction("completed", "delivery"), "CONFIRM_DELIVERY");
assert.equal(legacyNextStatusToAction("OUT_FOR_DELIVERY"), null, "legacy out-for-delivery is never an action");

const withReference = serializeOrderAction({
  orderCode: "SV-ABC-42", expectedStatus: "READY", action: "RECORD_BOOKING",
  idempotencyKey: "key_1234567890", reference: "RAPIDO-REF-1", occurredAt: "2026-11-28T10:00:00.000Z",
});
assert.deepEqual(withReference, {
  orderCode: "SV-ABC-42", expectedStatus: "READY", action: "RECORD_BOOKING",
  idempotencyKey: "key_1234567890", reference: "RAPIDO-REF-1", occurredAt: "2026-11-28T10:00:00.000Z",
});
assert.ok(!JSON.stringify(withReference).match(/rider|eta|phone|map|paymentStatus|amount/i), "action payload must contain no fictional or payment fields");
assert.throws(() => serializeOrderAction({
  orderCode: "SV-ABC-42", expectedStatus: "OUT_FOR_DELIVERY", action: "RECORD_BOOKING",
  idempotencyKey: "key_1234567890",
}), /legacy and read-only/);
for (const action of ["CONFIRM_DELIVERY", "CANCEL"]) {
  const canonical = serializeOrderAction({
    orderCode: "SV-ABC-42", expectedStatus: "OUT_FOR_DELIVERY", action,
    idempotencyKey: "key_1234567890", reason: action === "CANCEL" ? "Customer request" : undefined,
  });
  assert.equal(canonical.expectedStatus, "OUT_FOR_DELIVERY");
  assert.ok(!JSON.stringify(canonical).match(/phone|customerPhone/i), "paired actions never carry phone fields");
}
assert.throws(() => serializeOrderAction({
  orderCode: "SV-ABC-42", expectedStatus: "READY", action: "RECORD_BOOKING",
  idempotencyKey: "key_1234567890", customerPhone: "9000000000",
}), /payment or tenant fields/, "customerPhone is forbidden in an action payload");

const withoutReference = serializeOrderAction({
  orderCode: "SV-ABC-42", expectedStatus: "READY", action: "RECORD_BOOKING", idempotencyKey: "key_1234567890", reference: "",
});
assert.equal("reference" in withoutReference, false, "booking reference is optional and must never be fabricated");

for (const action of ["REJECT", "CANCEL"]) {
  const cancel = serializeOrderAction({
    orderCode: "SV-ABC-42", expectedStatus: "PLACED", action,
    idempotencyKey: "key_1234567890", reason: "Customer request",
  });
  assert.equal(cancel.orderCode, "SV-ABC-42", "paired cancellation must accept alphanumeric order codes");
}

assert.throws(() => serializeOrderAction({
  orderCode: "SV-ABC-42", expectedStatus: "READY", action: "CONFIRM_PICKUP",
  idempotencyKey: "key_1234567890", paymentStatus: "paid",
}), /payment or tenant fields/, "Merchant must never send payment status upstream");

const parsed = parseRemoteOrderAction({
  order: {
    code: "SV-ABC-42", status: "READY", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    delivery: {
      state: "BOOKING_RECORDED", reference: "RAPIDO-REF-1",
      recordedAt: "2026-11-28T10:00:00.000Z", pickupConfirmedAt: null, deliveredAt: null, events: [],
    },
  },
});
assert.equal(parsed.id, "SV-ABC-42");
assert.equal(parsed.delivery?.state, "BOOKING_RECORDED");
assert.equal(parsed.delivery?.reference, "RAPIDO-REF-1");
assert.deepEqual(parsed.allowedActions, ["CONFIRM_PICKUP", "CANCEL"]);

const pos = parseRemoteOrderAction({
  order: {
    code: "SV-POS-42", status: "READY", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    fulfilmentChannel: "POS", allowedActions: ["RECORD_BOOKING", "CONFIRM_DELIVERY"],
    delivery: { state: "NOT_STARTED" },
  },
});
assert.equal(pos.fulfilmentChannel, "POS");
assert.deepEqual(pos.allowedActions, [], "an upstream POS action list must be ignored");

const pairedOut = parseRemoteOrderAction({
  order: {
    code: "SV-OUT-42", status: "OUT_FOR_DELIVERY", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    allowedActions: ["RECORD_BOOKING", "CONFIRM_PICKUP"], delivery: { state: "DELIVERED" },
  },
});
assert.equal(pairedOut.status, "out_for_delivery");
assert.equal(pairedOut.delivery?.state, "PICKED_UP", "a canonical paired row is a real pickup fact");
assert.deepEqual(pairedOut.allowedActions, ["CONFIRM_DELIVERY"], "stale upstream actions cannot reopen the booking");

const directLegacy = parseRemoteOrderAction({
  order: {
    code: "SV-DIRECT-42", status: "OUT_FOR_DELIVERY", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    fulfilmentChannel: "DIRECT", allowedActions: ["RECORD_BOOKING", "CONFIRM_DELIVERY"],
    delivery: { state: "DELIVERED" },
  },
});
assert.equal(directLegacy.delivery?.state, "UNVERIFIED", "a non-paired legacy row is not a pickup claim");
assert.deepEqual(directLegacy.allowedActions, [], "legacy rows stay display-only");

const topFacts = parseRemoteOrderAction({
  order: {
    code: "SV-FACTS-42", status: "OUT_FOR_DELIVERY", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    customerPhone: "9000000001",
    deliveryBookingReference: "TOP-REF", deliveryRecordedAt: "2026-11-28T09:30:00.000Z",
    deliveryPickupConfirmedAt: "2026-11-28T09:45:00.000Z", deliveryDeliveredAt: null,
    delivery: { state: "NOT_STARTED", reference: "NESTED-REF" },
    allowedActions: ["CONFIRM_DELIVERY", "CANCEL"],
  },
});
assert.equal(topFacts.delivery?.reference, "TOP-REF", "top-level facts take precedence over nested delivery");
assert.equal(topFacts.delivery?.recordedAt, "2026-11-28T09:30:00.000Z");
assert.equal(topFacts.delivery?.pickupConfirmedAt, "2026-11-28T09:45:00.000Z");
assert.equal(topFacts.delivery?.state, "PICKED_UP");
assert.equal(topFacts.customerPhone, "9000000001", "paired customer phone is exposed verbatim");
assert.deepEqual(topFacts.allowedActions, ["CONFIRM_DELIVERY", "CANCEL"]);

const nestedOnly = parseRemoteOrderAction({
  order: {
    code: "SV-NEST-42", status: "READY", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    deliveryBookingReference: null,
    delivery: { state: "NOT_STARTED", reference: "NESTED-REF", recordedAt: "2026-11-28T09:30:00.000Z" },
  },
});
assert.equal(nestedOnly.delivery?.reference, "NESTED-REF", "nested delivery remains a fallback");

const pickupWithFacts = parseRemoteOrderAction({
  order: {
    code: "SV-PICKUP-42", status: "READY", fulfilment: "pickup",
    statusUpdatedAt: "2026-11-28T10:00:00.000Z", deliveryBookingReference: "IGNORED",
  },
});
assert.equal(pickupWithFacts.delivery?.state, "NOT_APPLICABLE", "pickup orders never inherit delivery facts");

const mutation = parseRemoteOrderMutation({
  order: {
    code: "SV-MUT-42", status: "OUT_FOR_DELIVERY", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    deliveryBookingReference: "MUT-REF", deliveryPickupConfirmedAt: "2026-11-28T09:45:00.000Z",
    allowedActions: ["CANCEL"],
  },
}, { customerPhone: "9000000002" });
assert.equal(mutation.customerPhone, "9000000002", "mutation responses preserve a fallback phone");
assert.equal(mutation.delivery?.state, "PICKED_UP");
assert.deepEqual(mutation.allowedActions, ["CONFIRM_DELIVERY", "CANCEL"], "CANCEL is relayed only when published");

const listed = parseRemoteOrders({
  ok: true, hasMore: false, page: 1,
  orders: [{
    code: "SV-LIST-42", status: "OUT_FOR_DELIVERY", fulfilment: "delivery",
    totalCents: 10_000, createdAt: "2026-11-28T09:00:00.000Z", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    items: [], customerPhone: "9000000003", deliveryPickupConfirmedAt: "2026-11-28T09:45:00.000Z",
    allowedActions: ["CANCEL"],
  }],
}, "business-1");
assert.equal(listed.orders[0].customerPhone, "9000000003");
assert.deepEqual(listed.orders[0].allowedActions, ["CONFIRM_DELIVERY", "CANCEL"]);

// Rider-managed deliveries: the merchant never sees the manual pickup or
// delivery buttons, even if an old upstream response still advertises them.
const riderReady = parseRemoteOrderAction({
  order: {
    code: "SV-RIDER-42", status: "READY", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    riderManaged: true, allowedActions: ["RECORD_BOOKING", "CONFIRM_PICKUP", "CANCEL"],
    delivery: { state: "NOT_STARTED" },
  },
});
assert.equal(riderReady.riderManaged, true);
assert.deepEqual(riderReady.allowedActions, ["CANCEL"], "rider-owned pickup hides the merchant action");

const riderOut = parseRemoteOrderAction({
  order: {
    code: "SV-RIDER-43", status: "OUT_FOR_DELIVERY", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    riderManaged: true, allowedActions: ["CONFIRM_DELIVERY", "CANCEL"], delivery: { state: "DELIVERED" },
  },
});
assert.deepEqual(riderOut.allowedActions, ["CANCEL"], "rider-owned completion hides the merchant action");

const riderListed = parseRemoteOrders({
  ok: true, hasMore: false, page: 1,
  orders: [{
    code: "SV-RIDER-44", status: "READY", fulfilment: "delivery",
    totalCents: 10_000, createdAt: "2026-11-28T09:00:00.000Z", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    items: [], riderManaged: true, allowedActions: ["CONFIRM_PICKUP", "CANCEL"],
  }],
}, "business-1");
assert.equal(riderListed.orders[0].riderManaged, true);
assert.deepEqual(riderListed.orders[0].allowedActions, ["CANCEL"]);

const handoffOrder = {
  orderNumber: 4242, customerName: "Asha", customerNote: "Ring the bell", customerPhone: "9000000004",
  deliveryAddress: "12 Main Street", items: [{ id: "1", name: "Masala dosa", quantity: 2, unitPrice: 10_000 }],
  delivery: defaultDelivery({ status: "ready", fulfilment: "delivery" }),
};
const handoff = buildRapidoHandoff({ order: handoffOrder, business: { name: "Curry Leaf", address: "1 Market Road" } });
assert.match(handoff, /Rapido booking handoff — order #4242/);
assert.match(handoff, /Pickup: Curry Leaf/);
assert.match(handoff, /Drop: 12 Main Street/);
assert.match(handoff, /Customer phone: 9000000004/);
assert.match(handoff, /Booking reference: <enter after booking>/);
assert.match(handoff, /Nothing is booked until you save the reference\./);
assert.ok(!/picked up|delivered|rider|eta|live location/i.test(handoff), "copy cannot claim progress before a fact");
const noPhone = buildRapidoHandoff({ order: { ...handoffOrder, customerPhone: undefined }, business: null });
assert.ok(!/customer phone/i.test(noPhone), "a missing phone is never invented");
const recorded = buildRapidoHandoff({
  order: { ...handoffOrder, delivery: { ...handoffOrder.delivery, state: "BOOKING_RECORDED", reference: "RAP-1", recordedAt: "2026-11-28T10:00:00.000Z" } },
});
assert.match(recorded, /Booking recorded: RAP-1/, "progress wording comes only from explicit delivery facts");

const cardSource = readFileSync(new URL("../src/components/order-card.tsx", import.meta.url), "utf8");
const appSource = readFileSync(new URL("../src/components/merchant-app.tsx", import.meta.url), "utf8");
const decisionSource = readFileSync(new URL("../src/components/dialogs.tsx", import.meta.url), "utf8");
const modalSource = readFileSync(new URL("../src/components/rapido-handoff.tsx", import.meta.url), "utf8");
assert.ok(cardSource.includes('ACCEPT: "Accept & start preparing"'));
assert.ok(cardSource.includes('action === "START_PREPARING" ? "MARK_READY"'), "stale start actions are shown as mark ready");
assert.ok(!cardSource.includes('START_PREPARING: "Start preparing"'), "no start-preparing button is advertised");
assert.ok(!decisionSource.includes('button: "Start preparing"'), "no start-preparing confirmation is advertised");
assert.ok(decisionSource.includes("Accepting starts preparation immediately"), "the accept dialog states the combined action");
assert.ok(appSource.includes("header-kot") && appSource.includes("mobile-kot"), "KOT is pinned to both headers");
assert.ok(cardSource.includes("onSendViaRapido") && cardSource.includes("Send via Rapido"));
assert.ok(appSource.includes("expectedStatusForAction(order, action)"));
assert.ok(cardSource.includes("Savour Rider will confirm pickup"), "rider-owned deliveries show an awaiting-rider note");
assert.ok(cardSource.includes("Savour Rider will mark this delivered"), "rider-owned completion is not a merchant button");
assert.ok(appSource.includes("onSendViaRapido={handleSendViaRapido}"));
assert.ok(appSource.includes("onSave={saveRapidoBooking}"));
assert.ok(modalSource.includes('href="https://rapido.bike"') && modalSource.includes('rel="noopener noreferrer"'));
assert.ok(modalSource.includes("Nothing is booked until you save the reference."));
const ordersRouteSource = readFileSync(new URL("../src/app/api/merchant/orders/route.ts", import.meta.url), "utf8");
const riderQueueSource = readFileSync(new URL("../src/lib/savour-rider-queue.ts", import.meta.url), "utf8");
assert.match(ordersRouteSource, /action === "ACCEPT" && order\.fulfilment === "delivery"/, "accepting a paired delivery enqueues Rider dispatch");
assert.ok(ordersRouteSource.includes("enqueueSavourRiderJob"), "merchant actions persist Rider work before returning");
assert.ok(ordersRouteSource.includes("delivery: await loadRiderDeliveryInput(business.id, result.order.id)"), "local accept-time dispatch carries the delivery payload");
assert.match(ordersRouteSource, /riderDeliveryFromPairedOrder\(\s*business,\s*String\(marketplaceLink\.marketplaceRestaurantId\),\s*payload\.orderCode,\s*order,\s*\)/, "paired dispatch carries the checkout dropoff pin and Marketplace restaurant scope");
assert.ok(ordersRouteSource.includes("restaurantId: riderRestaurantId"), "paired Rider tasks use the Marketplace restaurant id");
assert.match(ordersRouteSource, /action === "MARK_READY" && order\.status === "ready"/, "marking ready enqueues the Rider ready signal");
assert.ok(appSource.includes("riderQueued") && appSource.includes("Savour Rider dispatch queued."), "the accept toast reports queued dispatch without claiming confirmation");
assert.ok(riderQueueSource.includes("markMarketplaceOrderRiderManaged"), "the background worker records Marketplace rider ownership after dispatch");
assert.ok(riderQueueSource.includes("if (payload.delivery === undefined) return true;"), "delivery details may be absent when the Rider handshake does not require them");
assert.ok(riderQueueSource.includes("permanentFailure || job.attempts >= job.max_attempts"), "permanent invalid payloads fail without exhausting transient retries");
assert.ok(riderQueueSource.includes('reason: "missing_delivery_data" }, true'), "invalid payloads are explicitly marked as permanent failures");
assert.ok(riderQueueSource.includes("const terminal = job.attempts >= job.max_attempts;"), "unexpected worker errors retain normal retry limits");

console.log("PASS: delivery workflow, Marketplace actions, Rider ownership and Rapido handoff checks");

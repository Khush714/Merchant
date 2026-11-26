import assert from "node:assert/strict";
import {
  allowedActions, defaultDelivery, legacyNextStatusToAction, marketplaceStatusToLocal,
  nextDeliveryState, nextKitchenStatus, nextProviderDeliveryState,
} from "../src/lib/delivery-workflow.ts";
import { parseRemoteOrderAction, serializeOrderAction } from "../src/lib/marketplace-payload.ts";

const base = {
  id: "SV-12345", status: "ready", fulfilment: "delivery",
  delivery: defaultDelivery({ status: "ready", fulfilment: "delivery" }),
};

assert.equal(marketplaceStatusToLocal("OUT_FOR_DELIVERY"), "out_for_delivery", "legacy upstream status is display-only");
assert.equal(defaultDelivery({ status: "completed", fulfilment: "delivery" }).state, "UNVERIFIED", "kitchen completion is not delivery proof");
assert.equal(nextKitchenStatus("MARK_READY", "preparing", "delivery"), "ready");
assert.equal(nextKitchenStatus("MARK_READY", "ready", "delivery"), null, "marking ready twice must be rejected");
assert.equal(nextDeliveryState("CONFIRM_PICKUP", "NOT_STARTED", "delivery"), null, "pickup cannot be confirmed before a booking");
assert.equal(nextDeliveryState("CONFIRM_PICKUP", "BOOKING_RECORDED", "delivery"), "PICKED_UP");
assert.equal(nextDeliveryState("CONFIRM_DELIVERY", "PICKED_UP", "delivery"), "DELIVERED");
assert.equal(nextDeliveryState("COMPLETE_PICKUP", "BOOKING_RECORDED", "pickup"), "NOT_APPLICABLE");
assert.deepEqual(allowedActions(base), ["RECORD_BOOKING", "CANCEL"]);
assert.deepEqual(allowedActions({ ...base, status: "preparing" }), ["MARK_READY"], "cancellation is not offered once preparation has started");
assert.deepEqual(allowedActions({ ...base, delivery: { ...base.delivery, state: "BOOKING_RECORDED" } }), ["CONFIRM_PICKUP", "CANCEL"]);
assert.deepEqual(allowedActions({ ...base, fulfilmentChannel: "POS" }), [], "POS orders never expose local actions");
assert.equal(nextProviderDeliveryState("PICKED_UP", "assigned"), null);
assert.equal(nextProviderDeliveryState("PICKED_UP", "out_for_delivery"), null);
assert.equal(nextProviderDeliveryState("PICKED_UP", "delivered"), "DELIVERED");
assert.equal(nextProviderDeliveryState("BOOKING_RECORDED", "delivered"), null, "bare delivery must not infer pickup");

assert.equal(legacyNextStatusToAction("accepted"), "ACCEPT");
assert.equal(legacyNextStatusToAction("PREPARING"), "START_PREPARING");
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

const legacy = parseRemoteOrderAction({
  order: {
    code: "SV-LEGACY-42", status: "OUT_FOR_DELIVERY", statusUpdatedAt: "2026-11-28T10:00:00.000Z",
    allowedActions: ["RECORD_BOOKING"], delivery: { state: "DELIVERED" },
  },
});
assert.equal(legacy.status, "out_for_delivery");
assert.equal(legacy.delivery?.state, "UNVERIFIED");
assert.deepEqual(legacy.allowedActions, [], "legacy delivery status cannot offer RECORD_BOOKING");

console.log("PASS: delivery workflow actions and paired payloads stay explicit and idempotent");

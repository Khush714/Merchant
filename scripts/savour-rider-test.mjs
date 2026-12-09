import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { buildSavourRiderDeliveryRequest, normalizeSavourRiderPhone, savourRiderSignature } from "../src/lib/savour-rider-core.ts";

assert.equal(normalizeSavourRiderPhone("98765 43210"), "+919876543210");
assert.equal(normalizeSavourRiderPhone("+91 98765 43210"), "+919876543210");
assert.equal(normalizeSavourRiderPhone("12345"), null);

const request = buildSavourRiderDeliveryRequest({
  orderId: "order-uuid",
  orderNumber: 42,
  restaurantId: "restaurant-uuid",
  businessName: "Savour Kitchen",
  businessAddress: "1 Market Road",
  pickupLatitude: 21.7,
  pickupLongitude: 72.99,
  customerName: "Customer",
  customerPhone: "9876543210",
  customerNote: "Ring bell",
  deliveryAddress: "12 Main Street, Bharuch",
  deliveryLatitude: 21.71,
  deliveryLongitude: 73,
  paymentMethod: "cash",
  total: 25000,
  itemCount: 2,
});
assert.ok(request);
assert.equal(request.marketplaceOrderId, "order-uuid");
assert.equal(request.restaurant.id, "restaurant-uuid");
assert.equal(request.dropoff.customerPhone, "+919876543210");
assert.equal(request.dropoff.instructions, "Ring bell");
assert.deepEqual(request.payment, { mode: "COD", codAmountPaise: 25000 });
assert.equal(request.autoDispatch, false);
const paired = buildSavourRiderDeliveryRequest({
  orderId: "MK-2026-0001",
  orderNumber: "MK-2026-0001",
  restaurantId: "42",
  businessName: "Savour Kitchen",
  businessAddress: "1 Market Road",
  pickupLatitude: 21.7,
  pickupLongitude: 72.99,
  customerName: "Customer",
  customerPhone: "9876543210",
  customerNote: "",
  deliveryAddress: "12 Main Street, Bharuch",
  deliveryLatitude: 21.71,
  deliveryLongitude: 73,
  paymentMethod: "cod",
  total: 25000,
  itemCount: 2,
});
assert.ok(paired, "paired Marketplace orders carry a text order ref");
assert.equal(paired.orderRef, "SVR-MK-2026-0001");
assert.equal(paired.restaurant.id, "42", "Rider scopes the task to the Marketplace restaurant id");
assert.deepEqual(paired.payment, { mode: "COD", codAmountPaise: 25000 }, "Marketplace COD is paid on delivery");
assert.equal(buildSavourRiderDeliveryRequest({
  orderId: "x", orderNumber: 1, restaurantId: "b", businessName: "Kitchen", businessAddress: "Road",
  pickupLatitude: null, pickupLongitude: null, customerName: "Guest", customerPhone: "9876543210",
  customerNote: "", deliveryAddress: "Address", deliveryLatitude: 21, deliveryLongitude: 73,
  paymentMethod: "cash", total: 1, itemCount: 1,
}), null, "dispatch requires a real pickup pin");

const secret = "s".repeat(40);
const timestamp = "1796380800";
const pathname = "/api/integration/merchant/deliveries/order-uuid/ready";
const body = "";
const expected = createHmac("sha256", secret)
  .update(`${timestamp}.POST.${pathname}.restaurant-uuid.${body}`)
  .digest("hex");
assert.equal(savourRiderSignature(secret, timestamp, "POST", pathname, "restaurant-uuid", body), expected);

console.log("PASS: Savour Rider payload and signed request contract");

// ---- Idempotency keys + 409 state validation (issues #2, #9, #10) ----
import { attemptSavourRiderDispatch } from "../src/lib/savour-rider.ts";

const riderSecret = "k".repeat(40);
process.env.SAVOUR_RIDER_API_URL = "http://localhost:3000";
process.env.SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET = riderSecret;
process.env.SAVOUR_RIDER_MERCHANT_API_SECRET = riderSecret;
process.env.NODE_ENV = "development";

const delivery = {
  orderId: "order-idempotent",
  orderNumber: 1,
  restaurantId: "restaurant-uuid",
  businessName: "Kitchen",
  businessAddress: "1 Main St",
  pickupLatitude: 21.7,
  pickupLongitude: 72.99,
  customerName: "Guest",
  customerPhone: "9876543210",
  customerNote: "",
  deliveryAddress: "12 Main Street",
  deliveryLatitude: 21.71,
  deliveryLongitude: 73,
  paymentMethod: "cash",
  total: 1000,
  itemCount: 1,
};
const input = { orderId: "order-idempotent", businessId: "biz-1", restaurantId: "restaurant-uuid", delivery };

function json(status, data) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

async function runScenario(registerResponse, dispatchResponse) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers || {}, body: init.body });
    const isRegister = String(url).endsWith("/api/integration/marketplace/deliveries");
    return isRegister ? json(registerResponse.status, registerResponse.body) : json(dispatchResponse.status, dispatchResponse.body);
  };
  const result = await attemptSavourRiderDispatch(undefined, input);
  const dispatchCall = calls.find((c) => c.url.endsWith("/request"));
  return { result, dispatchCall };
}

// Idempotency key is sent on Merchant->Rider requests.
{
  const { result, dispatchCall } = await runScenario(
    { status: 200, body: { data: { deliveryStatus: "AWAITING_MERCHANT" } } },
    { status: 200, body: { data: { deliveryTaskId: "task-1" } } },
  );
  assert.equal(result.ok, true, "dispatch should succeed");
  assert.equal(dispatchCall.headers["x-savour-idempotency-key"], "rider:order-idempotent:dispatch", "idempotency key header sent");
  assert.equal(JSON.parse(dispatchCall.body || "{}").eventId, undefined, "eventId lives in the registered payload");
}

// 409 INVALID_STATE is NOT treated as success when delivery status is unknown.
{
  const { result } = await runScenario(
    { status: 200, body: { data: {} } },
    { status: 409, body: { error: { code: "INVALID_STATE" } } },
  );
  assert.equal(result.ok, false, "unknown state + 409 must not be reported as success");
  assert.equal(result.reason, "rejected", "unknown state + 409 is rejected");
}

// 409 INVALID_STATE is treated as success only when the task is explicitly live.
{
  const { result } = await runScenario(
    { status: 200, body: { data: { deliveryStatus: "ASSIGNED" } } },
    { status: 409, body: { error: { code: "INVALID_STATE" } } },
  );
  assert.equal(result.ok, true, "live state + 409 is a successful retry");
}

// Retrying after a timeout sends the same idempotency key (Rider dedupes).
{
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(init.headers || {});
    return String(url).endsWith("/deliveries")
      ? json(200, { data: { deliveryStatus: "SEARCHING" } })
      : json(200, { data: { deliveryTaskId: "task-1" } });
  };
  await attemptSavourRiderDispatch(undefined, input);
  await attemptSavourRiderDispatch(undefined, input);
  const first = calls[0]["x-savour-idempotency-key"];
  const second = calls[1]["x-savour-idempotency-key"];
  assert.equal(first, "rider:order-idempotent:dispatch", "first dispatch carries idempotency key");
  assert.equal(second, first, "retry reuses the same idempotency key");
}

console.log("PASS: Savour Rider idempotency and 409 state validation");

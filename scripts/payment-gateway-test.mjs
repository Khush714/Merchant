/**
 * Gateway adapter tests for money movement. Covers the labelled dev simulator, the refuse-to-pretend
 * unavailable mode, and the Razorpay request/verification paths with a stubbed HTTP transport.
 * Complements scripts/payment-provider-test.mjs, which only tests the pure configuration helpers.
 */
import assert from "node:assert/strict";
import {
  checkoutSignature, confirmCheckout, createCheckout, refundPayment,
} from "../src/lib/payment-provider.ts";
import { ApiError } from "../src/lib/server.ts";
import { providerReceipt, RAZORPAY_API } from "../src/lib/payment-provider-core.ts";

const envKeys = ["NODE_ENV", "PAYMENT_PROVIDER", "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"];
const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;

function setEnv({ production = false, provider = "auto", credentials = false } = {}) {
  process.env.NODE_ENV = production ? "production" : "development";
  process.env.PAYMENT_PROVIDER = provider;
  process.env.RAZORPAY_KEY_ID = credentials ? "rzp_test_key" : "";
  process.env.RAZORPAY_KEY_SECRET = credentials ? "test_secret_value" : "";
}

/** Each queued response is { status?, body? } or an Error to simulate a network failure. */
function mockFetch(responses) {
  const calls = [];
  let index = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const next = responses[index++];
    if (next === undefined) throw new Error(`Unexpected gateway call: ${url}`);
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body ?? {}), {
      status: next.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return calls;
}

async function expectApiError(run, status, messagePart, context = "") {
  await assert.rejects(run, (error) => {
    const where = context ? ` (${context})` : "";
    assert.ok(error instanceof ApiError, `expected ApiError${where}, got ${error}`);
    assert.equal(error.status, status, `unexpected status${where}`);
    if (messagePart) assert.match(error.message, new RegExp(messagePart, "i"), `unexpected message${where}`);
    return true;
  });
}

const checkoutInput = {
  businessId: "business-1234", orderNumber: 42, attemptId: "attempt-abc123", amountPaise: 125_000,
};

try {
  // --- Dev simulator: clearly labelled, never contacts a provider -------------------------------
  setEnv({ provider: "dev" });
  const calls = mockFetch([]);
  const devSession = await createCheckout(checkoutInput);
  assert.equal(devSession.mode, "dev");
  assert.equal(devSession.providerOrderId, "dev_order_attempt-abc123");
  assert.equal(devSession.keyId, "dev");
  assert.equal(devSession.amountPaise, 125_000);
  assert.equal(devSession.currency, "INR");
  assert.match(devSession.notice, /SIMULATOR.*no money/i);

  const devCaptured = await confirmCheckout({
    attemptId: "attempt-abc123", providerOrderId: "dev_order_attempt-abc123",
    providerPaymentId: "ignored", signature: "", devReference: "  test-ref-001  ", amountPaise: 125_000,
  });
  assert.deepEqual(
    { mode: devCaptured.mode, reference: devCaptured.reference, captured: devCaptured.captured },
    { mode: "dev", reference: "test-ref-001", captured: true },
  );
  assert.match(devCaptured.notice, /SIMULATOR/);

  await expectApiError(() => confirmCheckout({
    attemptId: "attempt-abc123", providerOrderId: "x", providerPaymentId: "x",
    signature: "", devReference: "   ", amountPaise: 125_000,
  }), 400, /dev reference/i);

  const devRefund = await refundPayment({ providerPaymentId: "ignored", amountPaise: 5_000, refundId: "refund-77" });
  assert.equal(devRefund.mode, "dev");
  assert.equal(devRefund.reference, "dev_refund_refund-77");
  assert.match(devRefund.notice, /no refund was sent/i);
  assert.equal(calls.length, 0, "dev mode must never call the gateway");

  // --- Unavailable: production must not silently simulate money ---------------------------------
  setEnv({ production: true, provider: "auto", credentials: false });
  await expectApiError(() => createCheckout(checkoutInput), 503, /not configured/i);
  await expectApiError(() => confirmCheckout({
    attemptId: "a", providerOrderId: "o", providerPaymentId: "p", signature: "s", devReference: "r", amountPaise: 100,
  }), 503, /not configured/i);
  await expectApiError(() => refundPayment({ providerPaymentId: "p", amountPaise: 100, refundId: "r" }), 503, /no payment gateway is configured/i);

  // --- Razorpay: create checkout ---------------------------------------------------------------
  setEnv({ production: true, provider: "razorpay", credentials: true });
  let gatewayCalls = mockFetch([{ body: { id: "order_real_1" } }]);
  const liveSession = await createCheckout(checkoutInput);
  assert.equal(liveSession.mode, "razorpay");
  assert.equal(liveSession.providerOrderId, "order_real_1");
  assert.equal(liveSession.keyId, "rzp_test_key");
  assert.equal(gatewayCalls.length, 1);
  const createCall = gatewayCalls[0];
  assert.equal(createCall.url, `${RAZORPAY_API}/orders`);
  assert.equal(createCall.init.method, "POST");
  assert.equal(createCall.init.headers.get("Authorization"), `Basic ${Buffer.from("rzp_test_key:test_secret_value").toString("base64")}`);
  assert.equal(createCall.init.headers.get("X-Razorpay-Idempotency-Key"), "merchant_checkout_attempt-abc123");
  assert.deepEqual(JSON.parse(createCall.init.body), {
    amount: 125_000,
    currency: "INR",
    receipt: providerReceipt(checkoutInput.businessId, checkoutInput.orderNumber, checkoutInput.attemptId),
    notes: { merchantAttemptId: "attempt-abc123", businessId: "business-1234" },
  });

  gatewayCalls = mockFetch([{ body: {} }]);
  await expectApiError(() => createCheckout(checkoutInput), 502, /no order id/i);

  gatewayCalls = mockFetch([{ status: 400, body: { error: { description: "invalid amount" } } }]);
  await expectApiError(() => createCheckout(checkoutInput), 400, /invalid amount/i);

  gatewayCalls = mockFetch([new Error("socket closed")]);
  await expectApiError(() => createCheckout(checkoutInput), 502, /no local money state was changed/i);

  // --- Razorpay: verify and capture -------------------------------------------------------------
  const confirmInput = {
    attemptId: "attempt-abc123", providerOrderId: "order_real_1", providerPaymentId: "pay_real_1",
    signature: checkoutSignature("test_secret_value", "order_real_1", "pay_real_1"),
    devReference: "", amountPaise: 125_000,
  };

  gatewayCalls = mockFetch([]);
  await expectApiError(() => confirmCheckout({ ...confirmInput, signature: "" }), 422, /signature/i);
  await expectApiError(() => confirmCheckout({ ...confirmInput, signature: "deadbeef" }), 422, /signature/i);
  assert.equal(gatewayCalls.length, 0, "invalid signatures must not reach the provider");

  gatewayCalls = mockFetch([{ body: { order_id: "order_real_1", amount: 125_000, captured: true } }]);
  const captured = await confirmCheckout(confirmInput);
  assert.equal(captured.mode, "razorpay");
  assert.equal(captured.reference, "pay_real_1");
  assert.equal(captured.captured, true);
  assert.equal(gatewayCalls.length, 1);
  assert.equal(gatewayCalls[0].url, `${RAZORPAY_API}/payments/pay_real_1`);

  gatewayCalls = mockFetch([
    { body: { order_id: "order_real_1", amount: 125_000, captured: false } },
    { body: { captured: true } },
  ]);
  const afterCapture = await confirmCheckout(confirmInput);
  assert.equal(afterCapture.captured, true);
  assert.equal(gatewayCalls.length, 2);
  assert.equal(gatewayCalls[1].url, `${RAZORPAY_API}/payments/pay_real_1/capture`);
  assert.equal(gatewayCalls[1].init.headers.get("X-Razorpay-Idempotency-Key"), "merchant_capture_attempt-abc123");
  assert.deepEqual(JSON.parse(gatewayCalls[1].init.body), { amount: 125_000, currency: "INR" });

  for (const [label, payment] of [
    ["order", { order_id: "order_other", amount: 125_000, captured: true }],
    ["amount", { order_id: "order_real_1", amount: 124_999, captured: true }],
  ]) {
    gatewayCalls = mockFetch([{ body: payment }]);
    await expectApiError(() => confirmCheckout(confirmInput), 422, /does not match this order/i, label);
    assert.equal(gatewayCalls.length, 1, "a mismatched payment must never be captured");
  }

  gatewayCalls = mockFetch([
    { body: { order_id: "order_real_1", amount: 125_000, captured: false } },
    { body: { captured: false } },
  ]);
  await expectApiError(() => confirmCheckout(confirmInput), 502, /did not confirm capture/i);

  // --- Razorpay: refunds -----------------------------------------------------------------------
  gatewayCalls = mockFetch([{ body: { id: "refund_real_1" } }]);
  const liveRefund = await refundPayment({ providerPaymentId: "pay_real_1", amountPaise: 5_000, refundId: "refund-77" });
  assert.equal(liveRefund.mode, "razorpay");
  assert.equal(liveRefund.reference, "refund_real_1");
  assert.equal(gatewayCalls[0].url, `${RAZORPAY_API}/payments/pay_real_1/refund`);
  assert.equal(gatewayCalls[0].init.headers.get("X-Razorpay-Idempotency-Key"), "merchant_refund_refund-77");
  assert.deepEqual(JSON.parse(gatewayCalls[0].init.body), {
    amount: 5_000, notes: { merchantRefundId: "refund-77" },
  });

  gatewayCalls = mockFetch([{ body: {} }]);
  await expectApiError(() => refundPayment({ providerPaymentId: "pay_real_1", amountPaise: 5_000, refundId: "refund-77" }), 502, /no refund id/i);

  console.log("payment-gateway: dev/unavailable/razorpay checkout, capture and refund paths OK");
} finally {
  globalThis.fetch = originalFetch;
  for (const key of envKeys) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
}

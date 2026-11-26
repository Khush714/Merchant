import assert from "node:assert/strict";
import {
  INBOX_TOKEN_PATTERN, isInboxToken, newInboxToken, notificationCopy, notificationDedupeKey,
} from "../src/lib/customer-notification-copy.ts";

// Inbox tokens are anonymous, URL-safe and high entropy; short or padded values are rejected.
const token = newInboxToken();
assert.equal(token.length, 64);
assert.match(token, INBOX_TOKEN_PATTERN);
assert.equal(isInboxToken(token), true);
assert.equal(isInboxToken("x".repeat(31)), false);
assert.equal(isInboxToken("x".repeat(129)), false);
assert.equal(isInboxToken("has spaces and symbols!"), false);
assert.equal(isInboxToken(123), false);
assert.notEqual(newInboxToken(), newInboxToken());

// Copy is stable and readable for every lifecycle event.
assert.deepEqual(notificationCopy("order_placed"), { title: "Order placed", body: "We've sent your order to the kitchen." });
assert.equal(notificationCopy("order_status", "preparing").title, "Preparing your food");
assert.equal(notificationCopy("delivery", "PICKED_UP").title, "Order collected");
assert.equal(notificationCopy("payment", "refunded").title, "Refund recorded");
assert.equal(notificationCopy("feedback_reply").title, "The kitchen replied");
assert.equal(notificationCopy("order_status", "unexpected_state").body.includes("unexpected state"), true);

// Replays collapse to one row per order/kind/detail; different details stay distinct.
const orderId = "11111111-1111-4111-8111-111111111111";
assert.equal(notificationDedupeKey(orderId, "order_status", "ready"), `${orderId}:order_status:ready`);
assert.equal(notificationDedupeKey(orderId, "order_status", "ready"), notificationDedupeKey(orderId, "order_status", "ready"));
assert.notEqual(notificationDedupeKey(orderId, "order_status", "ready"), notificationDedupeKey(orderId, "order_status", "preparing"));
assert.notEqual(notificationDedupeKey(orderId, "payment"), notificationDedupeKey(orderId, "delivery"));
assert.equal(notificationDedupeKey(orderId, "payment").endsWith(":default"), true);

console.log("PASS: customer inbox token validation, notification copy and dedupe keys");

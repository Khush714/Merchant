import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

import {
  marketplaceScopeHeaders,
  marketplaceScopeMessage,
} from "../src/lib/marketplace-scope.ts";

const secret = "a".repeat(40);
const now = 1_800_000_000;
const input = {
  businessId: "biz_42",
  scope: "finance.write",
  method: "POST",
  path: "/api/integration/merchant/payouts/batches/pb_1/approve",
};

assert.equal(
  marketplaceScopeMessage({ ...input, timestamp: now }),
  [
    "savour-merchant-scope:v1",
    "biz_42",
    "finance.write",
    String(now),
    "POST",
    "/api/integration/merchant/payouts/batches/pb_1/approve",
  ].join("\n"),
);

const headers = marketplaceScopeHeaders({ ...input, secret, nowEpochSeconds: now });
assert.equal(headers["x-savour-scope"], "finance.write");
assert.equal(headers["x-savour-scope-timestamp"], String(now));
assert.match(headers["x-savour-scope-signature"], /^[0-9a-f]{64}$/);

const expected = createHmac("sha256", secret)
  .update(marketplaceScopeMessage({ ...input, timestamp: now }), "utf8")
  .digest("hex");
assert.equal(headers["x-savour-scope-signature"], expected);

assert.throws(
  () => marketplaceScopeHeaders({ ...input, secret: "short", nowEpochSeconds: now }),
  /not configured/,
);

console.log("PASS: Merchant payout scope assertion");

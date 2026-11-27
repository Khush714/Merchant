import "dotenv/config";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer as createHttpsServer } from "node:https";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const database = process.env.DATABASE_URL;
if (!database || !["127.0.0.1", "localhost", "::1"].includes(new URL(database).hostname)) {
  throw new Error("The paired flow smoke test requires a local DATABASE_URL.");
}
const run = randomUUID().replaceAll("-", "");
const appPort = 3102, mockPort = 4101;
const appBase = `http://127.0.0.1:${appPort}`;
const mockBase = `https://127.0.0.1:${mockPort}`;
const appOrigin = appBase;
const token = `paired-token-${run}`;
const email = `paired-${run}@example.test`;
const password = `T3st-${run}`;
const hash = (value) => createHash("sha256").update(value).digest("hex");

function sql(statement) {
  return execFileSync("psql", [database, "-v", "ON_ERROR_STOP=1", "-q", "-c", statement], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
function scalar(statement) {
  return execFileSync("psql", [database, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", statement], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function opensslCommand() {
  if (process.env.OPENSSL_PATH) return process.env.OPENSSL_PATH;
  if (process.platform !== "win32") return "openssl";
  return ["C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe", "C:\\Program Files\\Git\\usr\\bin\\openssl.exe"].find((candidate) => existsSync(candidate)) || "openssl";
}
function encryptedToken(secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(secret, "utf8").digest(), iv);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
async function api(path, { cookie, method = "GET", body } = {}) {
  const response = await fetch(`${appBase}${path}`, {
    method,
    headers: { "content-type": "application/json", origin: appOrigin, ...(cookie ? { cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  return { status: response.status, data, cookie: response.headers.get("set-cookie")?.split(";")[0] };
}
async function waitFor(url, child) {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {}
    if (child?.exitCode !== null) throw new Error(`Server exited before becoming healthy (${child?.exitCode}).`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Server did not become healthy.");
}

const restaurant = {
  name: "Paired Kitchen", isActive: true, merchantHoursEnabled: false,
  merchantOpensAt: "09:00", merchantClosesAt: "22:00",
  merchantPickupEnabled: true, merchantDeliveryEnabled: true,
};
const counts = { new: 0, accepted: 0, preparing: 0, ready: 0, out_for_delivery: 0, completed: 0, rejected: 0, cancelled: 0 };
const validOverview = { ok: true, restaurant, overview: { counts, todaySales: 0, todayOrders: 0, completedToday: 0, latestNewOrderId: null, settlements: [] } };

let mode = "valid";
let failBusinessWrite = false;
let invalidBusinessAck = false;
let endlessSettlements = false;
let settlementRequests = 0;
let staleOrderAction = false;
let remoteFulfilmentChannel = "MERCHANT_APP";
const orderActionBodies = [];
const orderListStatuses = [];
const businessWriteBodies = [];
function send(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}
async function mockRequest(request, response) {
  const url = new URL(request.url, mockBase);
  if (request.headers.authorization !== `Bearer ${token}`) return send(response, 404, { ok: false, error: "not found" });

  if (url.pathname === "/api/integration/merchant/orders" && request.method === "GET") {
    orderListStatuses.push(url.searchParams.get("status"));
    const order = (code, status, extra = {}) => ({
      code, status, statusUpdatedAt: "2026-11-28T10:00:00.000Z", fulfilment: "delivery",
      totalCents: 10_000, createdAt: "2026-11-28T09:00:00.000Z", items: [],
      delivery: { state: "NOT_STARTED" }, ...extra,
    });
    return send(response, 200, { ok: true, hasMore: false, page: 1, orders: [
      order("SV-CANONICAL-42", "OUT_FOR_DELIVERY", {
        delivery: { state: "DELIVERED", reference: "OLD-BOOKING" },
        customerPhone: "9000000001",
        deliveryBookingReference: "TOP-BOOKING",
        deliveryRecordedAt: "2026-11-28T09:30:00.000Z",
        deliveryPickupConfirmedAt: "2026-11-28T09:45:00.000Z",
        deliveryDeliveredAt: null,
        allowedActions: ["RECORD_BOOKING", "CONFIRM_PICKUP", "CANCEL"],
      }),
      order("SV-LEGACY-42", "OUT_FOR_DELIVERY", {
        fulfilmentChannel: "DIRECT",
        delivery: { state: "DELIVERED", reference: "OLD-BOOKING" },
        allowedActions: ["RECORD_BOOKING", "CONFIRM_PICKUP"],
      }),
      order("SV-POS-42", "READY", {
        fulfilmentChannel: "POS", allowedActions: ["RECORD_BOOKING", "CONFIRM_DELIVERY"],
      }),
    ] });
  }
  if (url.pathname === "/api/integration/merchant/overview") {
    if (mode === "unauthorized") return send(response, 401, { ok: false, error: "Token revoked" });
    if (mode === "malformed") return send(response, 200, { ok: true, restaurant: { ...restaurant, name: 123 }, overview: validOverview.overview });
    return send(response, 200, validOverview);
  }
  if (url.pathname === "/api/integration/merchant/business" && request.method === "PATCH") {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    businessWriteBodies.push(body);
    if (failBusinessWrite) return send(response, 500, { ok: false, error: "Marketplace is down" });
    if (invalidBusinessAck) return send(response, 200, { ok: false, error: "Accepted but not applied" });
    return send(response, 200, { ok: true, restaurant });
  }
  if (url.pathname === "/api/integration/merchant/orders" && request.method === "PATCH") {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    orderActionBodies.push(body);
    if (staleOrderAction) return send(response, 409, { ok: false, error: "This order changed on another device." });
    const deliveryState = body.action === "RECORD_BOOKING" ? "BOOKING_RECORDED"
      : body.action === "CONFIRM_PICKUP" ? "PICKED_UP"
      : body.action === "CONFIRM_DELIVERY" ? "DELIVERED"
      : body.action === "CANCEL" ? "CANCELLED" : "NOT_STARTED";
    return send(response, 200, { ok: true, order: {
      code: body.orderCode, status: body.expectedStatus, statusUpdatedAt: "2026-11-28T10:00:00.000Z",
      fulfilment: "delivery", fulfilmentChannel: remoteFulfilmentChannel,
      allowedActions: ["CONFIRM_PICKUP", "CANCEL"],
      delivery: {
        state: deliveryState, reference: body.reference ?? null,
        recordedAt: body.reference ? "2026-11-28T10:00:00.000Z" : null,
        pickupConfirmedAt: null, deliveredAt: null, events: [],
      },
    } });
  }
  if (url.pathname === "/api/integration/merchant/settlements") {
    settlementRequests++;
    const page = Number(url.searchParams.get("page") || "1");
    // The parser stops on an empty page even when hasMore is claimed, so each
    // page of the endless feed must carry a distinct, valid payout record.
    const settlements = endlessSettlements ? [{
      externalId: `pay_${run}_${page}`,
      marketplaceOrderId: `order_${run}_${page}`,
      orderNumber: page,
      grossPaise: 10_000,
      commissionPaise: 500,
      refundPaise: 0,
      adjustmentPaise: 0,
      netPaise: 9_500,
      currency: "INR",
      status: "paid",
      reference: `REF_${run}_${page}`,
      paidAt: "2026-11-18T10:00:00Z",
      updatedAt: "2026-11-18T10:00:00Z",
    }] : [];
    return send(response, 200, { ok: true, page, hasMore: endlessSettlements, settlements });
  }
  return send(response, 404, { ok: false, error: "not found" });
}

let server, mock, certDir;
let userId, businessId;
let localBusinessId = "00000000-0000-0000-0000-000000000000";
try {
  const secret = process.env.MERCHANT_APP_TOKEN_ENCRYPTION_KEY || "ci-only-integration-encryption-key-0123456789";
  if (secret.trim().length < 32) throw new Error("Token encryption key is too short.");
  const integrationSecret = process.env.MERCHANT_APP_INTEGRATION_SECRET || "ci-only-integration-secret-0123456789";
  if (integrationSecret.trim().length < 32) throw new Error("Integration secret is too short.");

  certDir = mkdtempSync(join(tmpdir(), "savour-paired-"));
  const keyPath = join(certDir, "key.pem"), certPath = join(certDir, "cert.pem");
  const generated = spawnSync(opensslCommand(), ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "1", "-subj", "/CN=127.0.0.1"], { encoding: "utf8" });
  if (generated.status !== 0) throw new Error(`Could not create a local test certificate: ${generated.stderr}`);
  mock = createHttpsServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, mockRequest);
  await new Promise((resolve) => mock.listen(mockPort, "127.0.0.1", resolve));

  server = spawn(process.execPath, [join(process.cwd(), "node_modules/next/dist/bin/next"), "start", "-p", String(appPort)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(appPort),
      DATABASE_URL: database,
      APP_ORIGIN: appOrigin,
      MARKETPLACE_API_URL: mockBase,
      MERCHANT_APP_TOKEN_ENCRYPTION_KEY: secret,
      MERCHANT_APP_INTEGRATION_SECRET: integrationSecret,
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  server.stdout.on("data", (chunk) => { serverLog += chunk; });
  server.stderr.on("data", (chunk) => { serverLog += chunk; });
  await waitFor(`${appBase}/api/health`, server);

  const registered = await api("/api/auth", { method: "POST", body: { action: "register", email, password } });
  assert.equal(registered.status, 201, serverLog);
  const cookie = registered.cookie;
  const draft = await api("/api/merchant/business", { cookie, method: "POST", body: { type: "restaurant" } });
  assert.equal(draft.status, 201, serverLog);
  businessId = draft.data.business.id;
  userId = scalar(`select id from users where email='${email}'`);
  assert.ok(userId);
  sql(`insert into business_marketplace_links (business_id, marketplace_restaurant_id, marketplace_restaurant_name, marketplace_restaurant_slug, access_token_encrypted) values ('${businessId}', ${9_100_000 + Math.floor(Math.random() * 999_999)}, 'Paired Kitchen', 'paired-kitchen', '${encryptedToken(secret)}')`);

  // A valid paired overview takes the authoritative listing fields and converts cleanly.
  const valid = await api("/api/merchant/overview", { cookie });
  assert.equal(valid.status, 200, JSON.stringify(valid.data));
  assert.equal(valid.data.business.name, restaurant.name);
  assert.equal(valid.data.business.approvalStatus, "approved");

  // Paired actions forward the full contract, keep a stable key on retry and surface 409 conflicts.
  const actionBody = {
    orderCode: "SV-PAIRED-42", expectedStatus: "READY", action: "RECORD_BOOKING",
    idempotencyKey: "paired_idem_123456", reference: "BOOK-42",
  };
  const action = await api("/api/merchant/orders", { cookie, method: "PATCH", body: actionBody });
  assert.equal(action.status, 200, JSON.stringify(action.data));
  assert.equal(action.data.order.id, "SV-PAIRED-42");
  assert.equal(action.data.order.delivery.state, "BOOKING_RECORDED");
  assert.deepEqual(orderActionBodies.at(-1), actionBody);
  const retry = await api("/api/merchant/orders", { cookie, method: "PATCH", body: actionBody });
  assert.equal(retry.status, 200);
  assert.equal(orderActionBodies.at(-1).idempotencyKey, actionBody.idempotencyKey);
  staleOrderAction = true;
  const conflict = await api("/api/merchant/orders", { cookie, method: "PATCH", body: actionBody });
  assert.equal(conflict.status, 409, JSON.stringify(conflict.data));
  staleOrderAction = false;
  assert.equal(action.data.order.fulfilmentChannel, "MERCHANT_APP");
  assert.deepEqual(action.data.order.allowedActions, ["CONFIRM_PICKUP", "CANCEL"]);

  // Paired canonical rows are picked up; top-level facts and phone are relayed
  // verbatim. Legacy/DIRECT rows stay unverified and POS action lists are ignored.
  const pairedOrders = await api("/api/merchant/orders?status=all", { cookie });
  assert.equal(pairedOrders.status, 200, JSON.stringify(pairedOrders.data));
  const legacyTab = await api("/api/merchant/orders?status=out_for_delivery", { cookie });
  assert.equal(legacyTab.status, 200, JSON.stringify(legacyTab.data));
  assert.ok(orderListStatuses.includes("OUT_FOR_DELIVERY"), "the legacy tab uses the canonical upstream status");
  const canonicalOrder = pairedOrders.data.orders.find((order) => order.id === "SV-CANONICAL-42");
  assert.equal(canonicalOrder.status, "out_for_delivery");
  assert.equal(canonicalOrder.delivery.state, "PICKED_UP");
  assert.equal(canonicalOrder.delivery.reference, "TOP-BOOKING");
  assert.equal(canonicalOrder.delivery.recordedAt, "2026-11-28T09:30:00.000Z");
  assert.equal(canonicalOrder.delivery.pickupConfirmedAt, "2026-11-28T09:45:00.000Z");
  assert.equal(canonicalOrder.customerPhone, "9000000001");
  assert.deepEqual(canonicalOrder.allowedActions, ["CONFIRM_DELIVERY", "CANCEL"]);
  const legacyOrder = pairedOrders.data.orders.find((order) => order.id === "SV-LEGACY-42");
  assert.equal(legacyOrder.status, "out_for_delivery");
  assert.equal(legacyOrder.delivery.state, "UNVERIFIED");
  assert.deepEqual(legacyOrder.allowedActions, []);
  const posOrder = pairedOrders.data.orders.find((order) => order.id === "SV-POS-42");
  assert.equal(posOrder.fulfilmentChannel, "POS");
  assert.deepEqual(posOrder.allowedActions, []);

  // A canonical picked-up row can only be closed or cancelled from its real
  // upstream precondition. A new booking step may never reuse that status.
  const canonicalConfirm = await api("/api/merchant/orders", { cookie, method: "PATCH", body: {
    orderCode: "SV-CANONICAL-42", expectedStatus: "OUT_FOR_DELIVERY", action: "CONFIRM_DELIVERY",
    customerPhone: "9000000001",
    idempotencyKey: "paired_canonical_123456",
  } });
  assert.equal(canonicalConfirm.status, 200, JSON.stringify(canonicalConfirm.data));
  assert.equal(orderActionBodies.at(-1).expectedStatus, "OUT_FOR_DELIVERY");
  assert.ok(!("customerPhone" in orderActionBodies.at(-1)) && !("phone" in orderActionBodies.at(-1)), "paired actions never carry phone fields");
  assert.equal(canonicalConfirm.data.order.customerPhone, "9000000001", "display phone survives the action response");
  assert.equal(canonicalConfirm.data.order.delivery.state, "PICKED_UP", "an incomplete upstream ack never claims delivery");
  assert.deepEqual(canonicalConfirm.data.order.allowedActions, ["CONFIRM_DELIVERY", "CANCEL"]);
  assert.equal((await api("/api/merchant/orders", { cookie, method: "PATCH", body: {
    orderCode: "SV-CANONICAL-42", expectedStatus: "OUT_FOR_DELIVERY", action: "RECORD_BOOKING",
    reference: "SECOND-BOOKING", idempotencyKey: "paired_canonical_bad_123456",
  } })).status, 400);
  const canonicalCancel = await api("/api/merchant/orders/SV-CANONICAL-42/cancel", {
    cookie, method: "POST",
    body: { expectedStatus: "OUT_FOR_DELIVERY", nextStatus: "cancelled", reason: "Customer request", idempotencyKey: "paired_canonical_cancel_123456" },
  });
  assert.equal(canonicalCancel.status, 200, JSON.stringify(canonicalCancel.data));
  assert.equal(orderActionBodies.at(-1).action, "CANCEL");
  assert.equal(orderActionBodies.at(-1).expectedStatus, "OUT_FOR_DELIVERY");

  // Legacy nextStatus aliases map to explicit actions; OUT_FOR_DELIVERY is read-only.
  const alias = await api("/api/merchant/orders", { cookie, method: "PATCH", body: {
    orderCode: "SV-PAIRED-42", expectedStatus: "preparing", nextStatus: "READY",
    idempotencyKey: "paired_alias_123456",
  } });
  assert.equal(alias.status, 200, JSON.stringify(alias.data));
  assert.equal(orderActionBodies.at(-1).action, "MARK_READY");

  // The UI echoes fulfilment and address on every action; that must not be
  // mistaken for a fulfilment-only update before the action is applied.
  const echoedFulfilment = await api("/api/merchant/orders", { cookie, method: "PATCH", body: {
    id: "SV-PAIRED-42", orderCode: "SV-PAIRED-42", expectedStatus: "PREPARING", action: "MARK_READY",
    fulfilment: "delivery", fulfilmentChannel: "MERCHANT_APP", addressText: "12 Main Street",
    customerPhone: "9000000002", idempotencyKey: "paired_echo_123456",
    occurredAt: "2026-11-28T10:05:00.000Z",
  } });
  assert.equal(echoedFulfilment.status, 200, JSON.stringify(echoedFulfilment.data));
  assert.equal(orderActionBodies.at(-1).action, "MARK_READY");
  assert.equal(orderActionBodies.at(-1).expectedStatus, "PREPARING");
  assert.ok(!("fulfilment" in orderActionBodies.at(-1)), "paired actions never echo fulfilment upstream");
  assert.equal((await api("/api/merchant/orders", { cookie, method: "PATCH", body: {
    orderCode: "SV-PAIRED-42", expectedStatus: "READY", nextStatus: "OUT_FOR_DELIVERY",
    idempotencyKey: "paired_legacy_123456",
  } })).status, 400);

  // A POS channel is rejected server-side even if a client tries to forward an action.
  const upstreamWrites = orderActionBodies.length;
  const blockedPos = await api("/api/merchant/orders", { cookie, method: "PATCH", body: {
    ...actionBody, fulfilmentChannel: "POS",
  } });
  assert.equal(blockedPos.status, 409, JSON.stringify(blockedPos.data));
  assert.equal(orderActionBodies.length, upstreamWrites);

  // Paired cancellation accepts an alphanumeric order code, not a UUID.
  const cancelled = await api("/api/merchant/orders/SV-PAIRED-42/cancel", {
    cookie, method: "POST",
    body: { expectedStatus: "PLACED", nextStatus: "cancelled", reason: "Customer request", idempotencyKey: "paired_cancel_123456" },
  });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
  assert.equal(orderActionBodies.at(-1).orderCode, "SV-PAIRED-42");
  assert.equal(orderActionBodies.at(-1).action, "CANCEL");

  // A malformed upstream shape is a 502 with a machine-readable code, never empty local data.
  mode = "malformed";
  const malformed = await api("/api/merchant/overview", { cookie });
  assert.equal(malformed.status, 502, JSON.stringify(malformed.data));
  assert.equal(malformed.data.code, "MARKETPLACE_BAD_RESPONSE");

  // A revoked token produces a definitive link-invalid signal without wiping local data.
  mode = "unauthorized";
  const revoked = await api("/api/merchant/overview", { cookie });
  assert.equal(revoked.status, 401, JSON.stringify(revoked.data));
  assert.equal(revoked.data.code, "MARKETPLACE_LINK_INVALID");
  const linkState = await api("/api/merchant/marketplace-link", { cookie });
  assert.equal(linkState.status, 200, JSON.stringify(linkState.data));
  assert.equal(linkState.data.linked, true);
  assert.equal(linkState.data.valid, false);
  assert.equal(scalar(`select count(*) from business_marketplace_links where business_id='${businessId}'`), "1");
  mode = "valid";

  // A failed authoritative write leaves the local workspace unchanged.
  const before = scalar(`select is_open from businesses where id='${businessId}'`);
  failBusinessWrite = true;
  const failedWrite = await api("/api/merchant/business", { cookie, method: "PATCH", body: { action: "availability", isOpen: false } });
  assert.equal(failedWrite.status, 502, JSON.stringify(failedWrite.data));
  assert.equal(scalar(`select is_open from businesses where id='${businessId}'`), before);
  failBusinessWrite = false;
  const savedWrite = await api("/api/merchant/business", { cookie, method: "PATCH", body: { action: "availability", isOpen: false } });
  assert.equal(savedWrite.status, 200, JSON.stringify(savedWrite.data));
  assert.equal(scalar(`select is_open from businesses where id='${businessId}'`), "f");

  // Approved hours are published upstream before the local copy, so the external
  // Marketplace can render the listing offline outside those hours.
  const weeklyHours = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, enabled: true, opensAt: "09:00", closesAt: "22:00" }));
  const hoursWrite = await api("/api/merchant/business", { cookie, method: "PATCH", body: { action: "weekly-hours", weeklyHours } });
  assert.equal(hoursWrite.status, 200, JSON.stringify(hoursWrite.data));
  assert.deepEqual(businessWriteBodies.at(-1).weeklyHours, weeklyHours);

  // Put the base switch back online so the next closure is purely a timed pause.
  sql(`update businesses set approval_status='approved' where id='${businessId}'`);
  const reopened = await api("/api/merchant/business", { cookie, method: "PATCH", body: { action: "availability", isOpen: true } });
  assert.equal(reopened.status, 200, JSON.stringify(reopened.data));

  // Quick pause keeps the base switch untouched, turns the upstream listing
  // inactive so Marketplace stops creating orders, and publishes an auto-expiring
  // closure stamp. A failed proxy must not change the local outlet.
  const beforePause = scalar(`select is_open from businesses where id='${businessId}'`);
  failBusinessWrite = true;
  const failedPause = await api("/api/merchant/orders/pause", { cookie, method: "POST", body: { action: "pause", reason: "Low staff", minutes: 30 } });
  assert.equal(failedPause.status, 502, JSON.stringify(failedPause.data));
  assert.equal(scalar(`select closure_until from businesses where id='${businessId}'`), "");
  failBusinessWrite = false;

  const pause = await api("/api/merchant/orders/pause", { cookie, method: "POST", body: { action: "pause", reason: "Low staff", minutes: 30 } });
  assert.equal(pause.status, 200, JSON.stringify(pause.data));
  const pauseBody = businessWriteBodies.at(-1);
  assert.equal(pauseBody.isActive, false, "a paired pause must hard-stop the canonical listing");
  assert.equal(pauseBody.closureReason, "Low staff");
  assert.ok(pauseBody.closureUntil && !Number.isNaN(new Date(pauseBody.closureUntil).getTime()), "pause must publish a valid reopening stamp");
  assert.deepEqual(pauseBody.scheduledLeaves, pause.data.business.scheduledLeaves ?? []);
  assert.equal(scalar(`select is_open from businesses where id='${businessId}'`), beforePause, "pausing must not flip the base switch");
  assert.notEqual(scalar(`select closure_until from businesses where id='${businessId}'`), "");

  // The base switch cannot reopen the listing while the pause hard stop is live.
  const writesBeforeAvailability = businessWriteBodies.length;
  const blockedAvailability = await api("/api/merchant/business", { cookie, method: "PATCH", body: { action: "availability", isOpen: true } });
  assert.equal(blockedAvailability.status, 409, JSON.stringify(blockedAvailability.data));
  assert.match(blockedAvailability.data.error, /Resume the pause first|Resume the pause before reopening/);
  assert.equal(businessWriteBodies.length, writesBeforeAvailability, "a blocked reopen must not publish isActive upstream");
  assert.equal(scalar(`select is_open from businesses where id='${businessId}'`), beforePause);

  // The remote mock does not publish closure fields; a refresh must not wipe the
  // local pause or let the remote isActive value overwrite the base switch.
  const pausedOverview = await api("/api/merchant/overview", { cookie });
  assert.equal(pausedOverview.status, 200, JSON.stringify(pausedOverview.data));
  assert.equal(pausedOverview.data.business.isOpen, beforePause === "t");
  assert.ok(pausedOverview.data.business.closureUntil, "a refresh must preserve the local pause overlay");
  assert.equal(pausedOverview.data.business.closureReason, "Low staff");

  // The bundled storefront keeps the listing discoverable but shows it offline.
  // A paired checkout is refused by the canonical-order guard; the local offline
  // checkout guard is exercised separately below on an unlinked outlet.
  const pausedListing = await api(`/api/marketplace?businessId=${businessId}`, { cookie });
  assert.equal(pausedListing.status, 200, JSON.stringify(pausedListing.data));
  assert.equal(pausedListing.data.business.accepting, false);
  assert.equal(pausedListing.data.business.status, "offline");
  assert.match(pausedListing.data.business.notice, /Not accepting new orders|Outside operating hours/);
  assert.ok(pausedListing.data.business.reopensAt);
  const pausedCheckout = await api("/api/marketplace", { cookie, method: "POST", body: {
    businessId, idempotencyKey: `paused-${run}`, customerName: "Blocked customer",
    fulfilment: "pickup", items: [{ id: randomUUID(), quantity: 1 }],
  } });
  assert.equal(pausedCheckout.status, 409, JSON.stringify(pausedCheckout.data));
  assert.match(pausedCheckout.data.error, /Place customer orders through the Marketplace/);

  const resume = await api("/api/merchant/orders/pause", { cookie, method: "POST", body: { action: "resume" } });
  assert.equal(resume.status, 200, JSON.stringify(resume.data));
  const resumeBody = businessWriteBodies.at(-1);
  assert.equal(resumeBody.isActive, true);
  assert.equal(resumeBody.closureUntil, null);
  assert.equal(scalar(`select is_open from businesses where id='${businessId}'`), "t");
  assert.equal(scalar(`select closure_until from businesses where id='${businessId}'`), "");

  // The settings closure form sends minutes only; the server resolves the end
  // time from its own clock instead of trusting a client-generated timestamp.
  const settingsClose = await api("/api/merchant/business", { cookie, method: "PATCH", body: { action: "closure", closed: true, reason: "Private event", minutes: 45 } });
  assert.equal(settingsClose.status, 200, JSON.stringify(settingsClose.data));
  const settingsBody = businessWriteBodies.at(-1);
  assert.equal(settingsBody.isActive, false);
  assert.equal(settingsBody.closureReason, "Private event");
  assert.equal(settingsBody.until, undefined, "the client must not send a reopening timestamp");
  const reopenAfterMs = new Date(settingsBody.closureUntil).getTime() - Date.now();
  assert.ok(reopenAfterMs > 43 * 60_000 && reopenAfterMs <= 45 * 60_000, `server-resolved duration looked wrong: ${reopenAfterMs}ms`);
  const settingsResume = await api("/api/merchant/orders/pause", { cookie, method: "POST", body: { action: "resume" } });
  assert.equal(settingsResume.status, 200, JSON.stringify(settingsResume.data));
  assert.equal(scalar(`select closure_until from businesses where id='${businessId}'`), "");

  // Auto-expiry has no cron: the first read after the pause lapses pushes the
  // matching resume upstream and clears the local overlay. A 200 with ok:false
  // is not an acknowledgement and must leave the overlay for a later retry.
  sql(`update businesses set closure_reason='Festival', closure_until=now() - interval '1 minute' where id='${businessId}'`);
  invalidBusinessAck = true;
  const invalidAckOverview = await api("/api/merchant/overview", { cookie });
  assert.equal(invalidAckOverview.status, 200, JSON.stringify(invalidAckOverview.data));
  assert.notEqual(scalar(`select closure_until from businesses where id='${businessId}'`), "", "an ok:false ack must not clear the local pause");
  invalidBusinessAck = false;
  const expiredOverview = await api("/api/merchant/overview", { cookie });
  assert.equal(expiredOverview.status, 200, JSON.stringify(expiredOverview.data));
  assert.equal(businessWriteBodies.at(-1).isActive, true);
  assert.equal(businessWriteBodies.at(-1).closureUntil, null);
  assert.equal(scalar(`select closure_until from businesses where id='${businessId}'`), "");

  // An endless feed is capped at ten pages and reported as truncated, not silently dropped.
  endlessSettlements = true;
  settlementRequests = 0;
  const capped = await api("/api/merchant/settlements/sync", { cookie, method: "POST" });
  assert.equal(capped.status, 200, JSON.stringify(capped.data));
  assert.equal(capped.data.truncated, true);
  assert.equal(settlementRequests, 10, "the page cap must bound upstream reads");
  assert.match(capped.data.message, /newest 2,000 payouts/);

  // An unpaired outlet proves the offline 409 comes from the bundled pause
  // guard itself, not from the canonical Marketplace routing guard above.
  const localDraft = await api("/api/merchant/business", { cookie, method: "POST", body: { type: "restaurant", createNew: true } });
  assert.equal(localDraft.status, 201, JSON.stringify(localDraft.data));
  localBusinessId = localDraft.data.business.id;
  assert.equal(scalar(`select count(*) from business_marketplace_links where business_id='${localBusinessId}'`), "0");
  sql(`update businesses set approval_status='approved', is_open=true, pickup_enabled=true, hours_enabled=false where id='${localBusinessId}'`);
  const localItemId = randomUUID();
  sql(`insert into menu_items (id, business_id, name, price, category) values ('${localItemId}', '${localBusinessId}', 'Paused Local Item', 10000, 'Mains')`);
  const localPause = await api("/api/merchant/orders/pause", { cookie, method: "POST", body: { action: "pause", reason: "Low staff", minutes: 30 } });
  assert.equal(localPause.status, 200, JSON.stringify(localPause.data));
  const localListing = await api(`/api/marketplace?businessId=${localBusinessId}`, { cookie });
  assert.equal(localListing.status, 200, JSON.stringify(localListing.data));
  assert.equal(localListing.data.business.accepting, false);
  assert.equal(localListing.data.business.status, "offline");
  assert.ok(localListing.data.business.reopensAt);
  const localCheckout = await api("/api/marketplace", { cookie, method: "POST", body: {
    businessId: localBusinessId, idempotencyKey: `local-paused-${run}`, customerName: "Blocked local customer",
    fulfilment: "pickup", items: [{ id: localItemId, quantity: 1 }],
  } });
  assert.equal(localCheckout.status, 409, JSON.stringify(localCheckout.data));
  assert.match(localCheckout.data.error, /Not accepting new orders/);
  assert.doesNotMatch(localCheckout.data.error, /Place customer orders through the Marketplace/);

  console.log("PASS: paired proxy validation, 401 invalidation, atomic writes, pause guards and settlement cap");
} finally {
  try {
    if (userId && businessId) {
      sql(`begin; delete from audit_logs where business_id='${businessId}' or business_id='${localBusinessId}' or actor_email_hash='${hash(email)}'; delete from business_marketplace_links where business_id='${businessId}'; delete from settlements where business_id='${businessId}'; delete from menu_items where business_id='${localBusinessId}'; delete from sessions where user_id='${userId}'; delete from businesses where id='${businessId}' or id='${localBusinessId}'; delete from users where id='${userId}'; commit;`);
    }
  } catch (error) { console.error("Could not clean up paired flow test records:", error.message); process.exitCode = 1; }
  if (server) server.kill();
  if (mock?.listening) await new Promise((resolve) => mock.close(resolve));
  if (certDir) rmSync(certDir, { recursive: true, force: true });
}

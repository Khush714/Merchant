import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  AUTO_RESOLVE_EVENTS, IncidentError, MAX_AUTO_RESOLVE_ATTEMPTS, incidentFingerprint,
  nextAttemptAt, nextAttemptDelayMs, parseIncident, playbookForEvent,
} from "../src/lib/auto-resolve-core.ts";
import { isKnownNotificationDetail } from "../src/lib/customer-notification-copy.ts";
import { ProviderEventError, signatureHeader, verifyProviderSignature } from "../src/lib/provider-events.ts";

const now = Date.parse("2026-11-27T10:00:00.000Z");
const uuid = randomUUID();
const businessId = randomUUID();
const orderId = randomUUID();

assert.equal(AUTO_RESOLVE_EVENTS["customer_notification.record_failed"], "replay_notification");
assert.equal(AUTO_RESOLVE_EVENTS["settlement.fetch_failed"], "retry_settlement_sync");
assert.equal(AUTO_RESOLVE_EVENTS["settlement.invalid_payload"], "retry_settlement_sync");
assert.equal(AUTO_RESOLVE_EVENTS["store_pause.auto_resume_failed"], "retry_pause_resume");
assert.equal(AUTO_RESOLVE_EVENTS["rate_limit.store_fallback"], "verify_rate_limit_store");
for (const event of [
  "rate_limit.memory_fallback", "health.ready_database_failed", "health.ready_schema_failed",
  "audit.write_failed", "provider_event.rejected", "api.unhandled_error",
]) {
  assert.equal(playbookForEvent(event), "triage_only", `${event} must never act automatically`);
}
assert.equal(playbookForEvent("schema.migration"), null, "unknown events are ignored");
assert.equal(playbookForEvent("toString"), null, "prototype keys are not events");

const minimal = parseIncident({ event: "api.unhandled_error" }, now);
assert.equal(minimal.event, "api.unhandled_error");
assert.equal(minimal.occurredAt, new Date(now).toISOString());
assert.equal(minimal.requestId, "");
assert.equal(minimal.businessId, null);
assert.equal(minimal.orderId, null);
assert.deepEqual(minimal.detail, {});

const incident = parseIncident({
  event: "customer_notification.record_failed",
  occurredAt: "2026-11-27T09:59:59Z",
  requestId: "req_123",
  businessId,
  orderId,
  detail: {
    kind: "order_status", detail: "ready", page: 2, bucket: "settlements",
    password: "hunter2", authorization: "Bearer secret", email: "a@example.com",
    clientIp: "203.0.113.9", note: "line\nbreak", count: 7, enabled: true, missing: null,
  },
}, now);
assert.equal(incident.occurredAt, "2026-11-27T09:59:59.000Z");
assert.equal(incident.businessId, businessId);
assert.equal(incident.orderId, orderId);
assert.equal(incident.detail.kind, "order_status");
assert.equal(incident.detail.detail, "ready");
assert.equal(incident.detail.page, 2);
assert.equal(incident.detail.password, "[redacted]");
assert.equal(incident.detail.authorization, "[redacted]");
assert.equal(incident.detail.email, "[redacted]");
assert.equal(incident.detail.clientIp, "[redacted]");
assert.equal(incident.detail.note, "[redacted]");
assert.equal(incident.detail.count, 7);
assert.equal(incident.detail.enabled, true);
assert.equal(incident.detail.missing, null);

for (const payload of [
  null,
  [],
  { event: "bad event!" },
  { event: "api.unhandled_error", occurredAt: "not-a-date" },
  { event: "api.unhandled_error", businessId: "not-a-uuid" },
  { event: "api.unhandled_error", requestId: "bad\nid" },
]) {
  assert.throws(() => parseIncident(payload, now), IncidentError);
}

const same = parseIncident({
  event: "customer_notification.record_failed",
  occurredAt: "2026-11-27T09:59:59Z",
  requestId: "req_123", businessId, orderId,
  detail: { kind: "order_status", detail: "ready", page: 2, bucket: "settlements" },
}, now);
assert.equal(incidentFingerprint(incident), incidentFingerprint(same));
assert.notEqual(
  incidentFingerprint(incident),
  incidentFingerprint({ ...same, requestId: "req_124" }),
  "a distinct log occurrence must remain actionable",
);
assert.notEqual(
  incidentFingerprint(incident),
  incidentFingerprint({ ...same, orderId: randomUUID() }),
);
assert.equal(
  incidentFingerprint({ ...same, requestId: "", occurredAt: "2026-11-27T10:00:00Z", detail: { kind: "order_status", detail: "ready" } }),
  incidentFingerprint({ ...same, requestId: "", occurredAt: "2026-11-27T10:30:00Z", detail: { kind: "order_status", detail: "ready" } }),
  "events without a request id share an hourly replay bucket",
);

assert.equal(MAX_AUTO_RESOLVE_ATTEMPTS, 3);
assert.equal(nextAttemptDelayMs(0), 5_000);
assert.equal(nextAttemptDelayMs(1), 10_000);
assert.equal(nextAttemptDelayMs(2), 20_000);
assert.equal(nextAttemptDelayMs(9), 20_000);
assert.equal(nextAttemptAt(1, now).toISOString(), new Date(now + 10_000).toISOString());

assert.ok(isKnownNotificationDetail("order_placed", ""));
assert.ok(isKnownNotificationDetail("order_status", "ready"));
assert.ok(!isKnownNotificationDetail("order_status", "out_for_delivery"), "the app no longer emits that status notification");
assert.ok(isKnownNotificationDetail("delivery", "PICKED_UP"));
assert.ok(isKnownNotificationDetail("payment", "refunded"));
assert.ok(!isKnownNotificationDetail("order_status", "rider assigned"));
assert.ok(!isKnownNotificationDetail("delivery", "arriving in 2 minutes"));
assert.ok(!isKnownNotificationDetail("payment", "deposit credited"));

const secret = "a".repeat(48);
const raw = JSON.stringify({ event: "provider_event.rejected", detail: { reason: "bad signature" } });
const seconds = Math.floor(now / 1000);
const header = signatureHeader(secret, raw, seconds);
verifyProviderSignature(secret, raw, header, now);
assert.throws(() => verifyProviderSignature(secret, `${raw} `, header, now), ProviderEventError);
assert.throws(() => verifyProviderSignature(secret, raw, header, now + 400_000), ProviderEventError);
assert.throws(() => verifyProviderSignature("b".repeat(48), raw, header, now), ProviderEventError);

const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
assert.ok(
  vercel.crons?.some((cron) => cron.path === "/api/cron/auto-resolve" && cron.schedule === "* * * * *"),
  "scheduled retries need a minute-tick worker",
);

console.log("PASS: safe auto-resolution policy, replay keys, redaction, signature and retry worker checks");

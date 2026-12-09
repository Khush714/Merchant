# Merchant production runbook

This is the operational checklist for a release that is intended to serve real merchants. It complements the product boundaries in `README.md`; it does not change them.

## Release gate

1. Commit the exact working tree to be released and push it to a branch covered by both CI and Vercel (`main`, `master`, or `prod/merchant-integration`).
2. Wait for the CI job on that commit. CI runs typecheck, lint, build, migration parity, migrations against disposable PostgreSQL, the full API/unit suite, the verification-gate suite, and the production dependency audit.
3. Deploy from that same commit. Do not promote a locally built artifact that CI never validated.
4. Confirm both endpoints after deployment:
   - `GET /api/health` — liveness/database connectivity.
   - `GET /api/health/ready` — config, database, applied schema version and integration presence. This endpoint is public by design for uptime monitoring; it must not expose values or secrets. A missing or stale `schema_status` row returns `503` even when the database is reachable.

## Required production configuration

- `DATABASE_URL`, `APP_ORIGIN`, `MARKETPLACE_API_URL`, `MERCHANT_APP_INTEGRATION_SECRET`, `MERCHANT_APP_TOKEN_ENCRYPTION_KEY`.
- Set `APP_ORIGIN` to the canonical browser origin so mutating requests are checked against it instead of the `Host` header.
- Set `TRUSTED_PROXY_IP_HEADER` only when the reverse proxy overwrites it. On Vercel, leave it empty; `x-vercel-forwarded-for` is used automatically.
- Configure `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (or the Vercel KV pair) for shared rate limiting. Without them, limits are per instance and a Redis failure falls back to memory; both conditions are logged.
- Email verification is required in production when `RESEND_API_KEY` and `EMAIL_FROM` are both set. Do not override it with `REQUIRE_EMAIL_VERIFICATION=false` unless email delivery is genuinely unavailable and the environment is controlled.
- `COURIER_DISPATCH_URL`/`COURIER_DISPATCH_SECRET` and `COURIER_WEBHOOK_SECRET` are optional. The product is copy-first without them; do not describe a handoff attempt as a rider assignment.
- To connect Savour Rider, set `SAVOUR_RIDER_API_URL`, `SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET` and `SAVOUR_RIDER_MERCHANT_API_SECRET`. The secrets must match Rider's `MARKETPLACE_WEBHOOK_SECRET` and `MERCHANT_API_SECRET` respectively, and must be distinct. Delivery checkout captures a customer phone and drop-off pin; when a delivery order is accepted, Merchant registers the task under the Marketplace restaurant id (for paired orders) or the local business id and releases Rider dispatch so nearby riders are offered it, then sends the ready signal when the order is marked ready. For paired orders the drop-off pin comes from Marketplace's stored checkout pin and the pickup pin from the outlet's own business settings; an order missing either reports `missing_delivery_data` and is not sent to a guessed location. Apply the Marketplace drop-off/address-pin migrations before rollout.
- Safe auto-resolution is off unless `AUTO_RESOLVE_ENABLED=true` and a dedicated `AUTO_RESOLVE_WEBHOOK_SECRET` (32+ characters, different from every other integration secret) are set. Set `AUTO_RESOLVE_DRY_RUN=true` to record decisions without executing playbooks. `CRON_SECRET` is also required when auto-resolution is enabled (32+ characters, distinct from every other secret); Vercel Cron sends it as `Authorization: Bearer`.

Treat `/api/health/ready` warnings as release blockers unless the limitation is explicitly accepted:

- `sharedRateLimit: false`
- `courierWebhook: false`
- `courierDispatch: false`
- `savourRider: false` when nearby rider dispatch is expected
- `autoResolve: false` (acceptable only if no log-drain remediation is wanted)
- `Email verification is not required in production`

## Logs and alerts

One JSON object per line is emitted on stdout with `ts`, `level`, `event` and bounded safe fields. Configure a platform log drain and an external error/alert sink; stdout alone is not monitoring. Route at least these events to an alert:

| Event | Meaning |
|---|---|
| `api.unhandled_error` | Unexpected API failure with request id, method, path and hashed client identity. |
| `health.ready_database_failed` | Readiness could not reach PostgreSQL. |
| `health.ready_schema_failed` | The `schema_status` ledger could not be read; migrations may be missing. |
| `health.ready_failed` | Readiness endpoint itself failed. |
| `audit.write_failed` | Security audit row could not be written. |
| `rate_limit.store_fallback` | Shared rate-limit store failed; per-instance fallback is active. |
| `rate_limit.memory_fallback` | No shared store configured; limits are per instance. |
| `customer_notification.record_failed` | A customer inbox row could not be written; safe to replay with the original copy detail. |
| `referral.reward_failed` | A completed referred order could not mint its friend-reward offer/entitlement. The conversion stays `pending` for retry; the order itself is unaffected. |
| `settlement.fetch_failed` / `settlement.invalid_payload` | Marketplace settlement mirror is stale or unparseable. |
| `store_pause.auto_resume_failed` | A paused paired listing was not resumed upstream; it stays paused until the next read. |
| `provider_event.rejected` | Signed webhook failed verification or was refused. |
| `auto_resolve.rejected` | An incident webhook failed signature verification. |
| `auto_resolve.resolved` / `auto_resolve.decision` | A safe playbook restored health or scheduled a bounded retry. |
| `auto_resolve.escalated` | Classification found no safe automatic action, or retries were exhausted. |

Alert on the event name and count in a window, not on message text. Logs deliberately omit bodies, headers, raw emails, tokens and most identifiers.

## Safe auto-resolution

This is an event-driven remediation loop, not a general auto-fix system. A signed alert from the log drain POSTs a normalised incident to `/api/integration/auto-resolve`. The endpoint is disabled by default; enabling it does not let it take unrestricted action.

### Webhook contract

```json
{
  "event": "customer_notification.record_failed",
  "occurredAt": "2026-11-27T10:00:00.000Z",
  "requestId": "req_01J...",
  "businessId": "uuid-or-null",
  "orderId": "uuid-or-null",
  "detail": { "kind": "order_status", "detail": "ready" }
}
```

- `event` is required; `occurredAt` defaults to arrival time and `detail` defaults to `{}`. `requestId`, `businessId` and `orderId` are optional but must be well-formed when present.
- `detail` accepts only bounded scalars. Keys containing secret/token/email/address/code patterns are redacted before storage.
- Sign the **exact raw JSON bytes**: `x-savour-signature: t=<unix-seconds>,v1=<hex HMAC-SHA256 of "<seconds>.<raw-body>">`. Signatures older than five minutes are rejected.
- Replays with the same `requestId` and incident scope collapse into one row. Without a `requestId`, events share an hourly replay bucket.
- The endpoint rate-limits each client, records rejected signatures in the audit log, and never exposes incident `detail` in its response.

### Playbooks

| Incident | Action | Verification |
|---|---|---|
| `customer_notification.record_failed` | Replay the exact dedupe-keyed inbox write, using only details the app emits. | The notification row exists after replay. |
| `settlement.fetch_failed` / `settlement.invalid_payload` | Force one fresh idempotent Marketplace settlement sync for the recorded business. | A fresh `lastSyncedAt` is returned. |
| `store_pause.auto_resume_failed` | Retry the upstream resume for an already-expired timed pause. | The local pause overlay is cleared. |
| `rate_limit.store_fallback` | Probe Upstash/KV without consuming a rate-limit token. | Shared store answers `PONG`; otherwise escalate and keep the memory fallback. |
| `rate_limit.memory_fallback`, `health.ready_*`, `audit.write_failed`, `provider_event.rejected`, `api.unhandled_error` | Classify for human review only. | No automatic mutation. |

At most three attempts run per incident, with 5s/10s/20s backoff. `/api/cron/auto-resolve` is called every minute by Vercel Cron (or by your scheduler) with `Authorization: Bearer $CRON_SECRET`, so scheduled retries run without needing a webhook replay. Stale claims are reclaimed after two minutes. Schema migrations, deploy rollback, auth/permission changes, money-state changes, bulk customer messages and arbitrary code patches are deliberately never auto-resolved.

Before enabling, verify the log-drain rule sends only the events above, test with `AUTO_RESOLVE_DRY_RUN=true`, then remove dry-run. A dry-run decision is terminal for that fingerprint, so a replay after removing dry-run returns `already handled`; use a fresh occurrence for the next test. Monitor `auto_resolve.escalated` as an alert; silent escalation is not resolution.

## Kitchen/delivery facts

The supported flow is `PLACED → ACCEPT → PREPARING → MARK_READY → READY`. `START_PREPARING` is only an internal compatibility alias and is never shown in the UI. Recording a booking does not change kitchen status; `CONFIRM_PICKUP` and `CONFIRM_DELIVERY` are separate facts. Never add UI that assigns a rider, shows an ETA, or promises live location without a corresponding verified integration.

## Known boundaries to accept explicitly

- No MFA or production identity provider.
- No customer identity system for public marketplace orders; access is token-scoped.
- Referral uniqueness is browser-scoped: clearing storage or switching devices can imitate a new friend. The engine blocks self-referral, caps rewards and keeps one live conversion per browser/outlet, but true friend uniqueness would need verified accounts.
- Friend rewards are discounts, not money: no wallet, withdrawal or payout is created, and rewards are not clawed back after a refund because the bundled storefront has no authoritative refund state.
- No real bank payout ledger, UTR or payout timestamp. “Net settled” means provider-confirmed capture, not a bank deposit.
- No push notifications, offline queue, cross-outlet rollup, or automatic approval/regulatory verification.
- Migration parity is checked textually without a database and semantically in CI by applying both histories to disposable local databases and comparing the final catalog. The applied schema version is asserted at runtime via the paired `schema_status` migration.

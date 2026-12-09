# Marketplace referral engine — implementation plan

Status: implemented. This is the approved design retained for context; where a detail below differs from the checked-in code and paired migrations, the code is authoritative. Notable implementation details: reward codes are `REF-` plus 12 uppercase hex characters; GET/POST accept the inviter's browser-held `code`; the invite panel lives in `src/components/referral-ui.tsx`; the service writes the inviter-addressed notification directly; and the migration is journal index 27 because a parallel loyalty migration already claimed 26. This feature is for the **bundled first-party storefront** in this repository (`/marketplace` and `/api/marketplace`), not the external Savour Marketplace deployment.

## Product decisions

| Decision | Choice |
|---|---|
| Scope | Bundled marketplace only. Paired/outlets with a `business_marketplace_links` row are refused; the external Marketplace remains authoritative for its own customers and would need a separate contract. |
| Customer identity | The existing high-entropy browser token (`savour-inbox` in `localStorage`), stored server-side only as SHA-256. No customer accounts, phone or email capture. |
| Reward | A single-use, outlet-scoped discount code issued into the existing `offers` engine: ₹100 off a minimum ₹200 order, valid 30 days. Not cash, wallet credit, or a payout. |
| Earning trigger | The referred browser's first **completed** order for that outlet. Cancelled/rejected orders do not earn and are released so a later order can qualify. |
| Attribution | An invite link carries a random, hashed invite token. The invited browser stores it locally and sends it on checkout; the server resolves it by hash. |

These limits follow the documented boundary that public marketplace orders have no customer identity system and are token-scoped (`README.md` "Operational notes and limitations"; `docs/production-runbook.md` "Known boundaries").

## User flow

1. A signed-out visitor opens `/marketplace`. `ensureInboxToken()` already creates the browser token; no new identity step is introduced.
2. On a listing, the customer taps **Invite friends**. `POST /api/marketplace/referrals` returns (or reuses) one active invite for that browser and outlet. The UI shows a copyable link: `{APP_ORIGIN}/marketplace?business=<uuid>&ref=<token>`.
3. The friend opens the link. A client effect reads `ref`, validates its shape with a pure helper, and stores it under `savour-referral:<businessId>` in `localStorage`. A small banner confirms the invite; no server call is needed to "claim" it.
4. At checkout the existing `POST /api/marketplace` body gains `referralCode`. The server hashes it, resolves the invite, rejects self-referral, and records a pending conversion on the order. The referral token is **not** a discount code and does not change the basket total.
5. The merchant completes the order through the normal Orders action (`COMPLETE_PICKUP`, `CONFIRM_DELIVERY`, or a verified courier `delivered` event). In the same transaction the pending conversion becomes `rewarded`, a one-use `REF-…` offer is created, and an inbox notification is written to the **inviter's** browser token.
6. The inviter sees the reward code in the invite panel, applies it in the cart like any other offer, and the existing offer engine recalculates the discount server-side. Checkout additionally verifies that the reward belongs to that browser.

## Data model

New schema file `src/db/schema/referrals.ts`, re-exported from `src/db/schema/index.ts`.

### `referral_invites`

| Column | Notes |
|---|---|
| `id uuid` PK | `defaultRandom()`. |
| `business_id uuid` NOT NULL | FK `businesses.id ON DELETE cascade`; every row is outlet-scoped. |
| `code_hash text` NOT NULL UNIQUE | SHA-256 of the 64-hex invite token; the raw token is never stored. |
| `inviter_inbox_hash text` NOT NULL | SHA-256 of the inviter's browser token. |
| `created_at`, `expires_at`, `revoked_at timestamptz` | Default 90-day expiry; `revoked_at` supports rotation. |

Indexes: unique `(business_id, inviter_inbox_hash) WHERE revoked_at IS NULL` (one active invite per inviter/outlet), plus `(business_id, created_at)`. Expiry is checked in application code because `now()` is not immutable in an index predicate.

### `referral_conversions`

| Column | Notes |
|---|---|
| `id uuid` PK | |
| `business_id uuid`, `invite_id uuid`, `order_id uuid` NOT NULL | FKs to `businesses`, `referral_invites`, `orders`; `order_id` is UNIQUE. |
| `inviter_inbox_hash`, `referred_inbox_hash text` NOT NULL | Hashes only; equality check blocks self-referral. |
| `status text` NOT NULL DEFAULT `pending` | `pending → rewarded | void | capped`. |
| `created_at`, `resolved_at timestamptz` | |

Indexes: partial unique `(business_id, referred_inbox_hash) WHERE status <> 'void'` (one live conversion per friend/outlet, so a voided order can be retried), `(business_id, status, created_at)`, `(invite_id)`.

### `referral_rewards`

| Column | Notes |
|---|---|
| `id uuid` PK | |
| `business_id uuid`, `conversion_id uuid` UNIQUE, `offer_id uuid` UNIQUE NOT NULL | FKs to `businesses`, `referral_conversions`, `offers`; no reverse FK on conversions, avoiding a cycle. |
| `inviter_inbox_hash text` NOT NULL | Entitlement check at redemption. |
| `code text`, `amount_paise integer`, `min_order_paise integer`, `expires_at timestamptz` | Mirrored terms for the DTO; `offers` remains the pricing source of truth. |
| `status text` NOT NULL DEFAULT `active` | `active → redeemed | expired | void`. |
| `redeemed_order_id uuid`, `redeemed_at timestamptz` | Set when the reward code is actually used. |
| `created_at timestamptz` | |

Indexes: `(inviter_inbox_hash, created_at)`, `(business_id, status)`.

### `orders` addition

`referral_invite_id uuid` nullable FK to `referral_invites(id) ON DELETE set null`; index `(business_id, referral_invite_id)`. This records attribution even for an ineligible or later-voided order without polluting the money columns.

### Offer generation

On reward issuance, create a normal `offers` row so all existing validation and redemption logic applies: `code = "REF-" + 12 random uppercase hex characters`, `discountType = "flat"`, `value = 10000`, `minOrder = 20000`, `maxDiscount = null`, `startsAt = now`, `endsAt = now + 30 days`, `usageLimit = 1`, `active = true`, `archived = false`, `title = "Friend reward"`, and a description stating the exact terms. Retry code generation on the unique `(business_id, code)` violation. The public menu feed must exclude offers referenced by `referral_rewards` so reward codes are not published to every visitor.

## Server changes

### Pure rules — `src/lib/referral.ts`

`newReferralCode()` (reuse the 64-hex generator style from `customer-notification-copy.ts`), `isReferralCode()`, `referralCodeHash()`, `referralLink()`, reward constants, reward DTO shaping, and eligibility rules. No `process.env`, database or Next imports so it can be unit-tested directly.

Constants for v1: 90-day invite life, ₹10,000 paise reward, ₹20,000 paise minimum order, 30-day reward life, five rewards per inviter per rolling 30 days. Per-outlet configuration is a later phase; v1 intentionally needs no new environment variable.

### Service — `src/lib/referral-service.ts` (`server-only`)

- `createOrGetInvite({ businessId, inboxHash, code?, rotate? })` — reuses a browser-held active invite, otherwise inserts one; rotation revokes the old row in the same transaction.
- `attachReferralToOrder(tx, { businessId, code, inboxHash })` — called inside the existing checkout transaction after the business row is locked. Resolves the hash, checks business match, non-expiry, non-revocation and `inviterHash !== referredHash`; skips (does not fail checkout) when the friend already has a live conversion or a prior completed order for the outlet. Inserts the pending conversion; a unique violation is treated as "no new referral".
- `settleReferralForOrder(tx, orderId, nextStatus)` — called on every local status transition. On `completed`: marks `pending → rewarded` (idempotent), applies the per-inviter cap, issues the offer and reward row, and writes a `referral_reward` notification to the inviter's inbox hash. On `cancelled`/`rejected`: marks `pending → void`. No-op for paired orders or orders without a conversion.
- `redeemReward(tx, { offerCode, inboxHash })` — if the code belongs to a referral reward, requires `active`, unexpired, and `inviterInboxHash === inboxHash`; otherwise returns a conflict. After a successful order insert, sets `status = redeemed` and `redeemedOrderId`.
- `referralSummary(inboxHash, businessId)` — token-scoped invite, rewards and counts; never returns another browser's raw token or code.

All writes are idempotent via unique indexes and explicit status guards. Reward issuance is inside the status-change transaction; if reward-specific code fails after the order is committed, log a structured `referral.reward_failed` event and leave the conversion `pending` for a later retry rather than rolling back a merchant's order completion.

### Routes

| Route | Change |
|---|---|
| `src/app/api/marketplace/referrals/route.ts` (new) | `GET ?token=&businessId=&code=` for the inviter's own panel; `POST {token, businessId, code?, rotate?}` with `sameOrigin()`, `rateLimit`, `readJson`, `isInboxToken`, `isUuid`. Paired business → 409; unapproved business → 404. Add `BODY_LIMITS.referral = 4 KiB`. |
| `src/app/api/marketplace/route.ts` | POST accepts optional `referralCode`; include its **hash** in `requestHash`; call `attachReferralToOrder` inside the existing transaction; enforce reward entitlement and mark redemption; exclude referral offers from the public menu feed. Existing idempotency, offer and service-area checks are unchanged. |
| `src/lib/local-order.ts` | In `applyLocalOrderActionInTx`, after the order update/event insert, call `settleReferralForOrder(tx, orderId, toStatus)`. This also covers the cancel route, which calls this function. |
| `src/lib/provider-events-service.ts` | Call `settleReferralForOrder(tx, orderId, "completed")` after the verified courier `delivered` update for an unpaired order. |
| `src/lib/customer-notification-copy.ts`, `src/lib/referral-service.ts` | Add `referral_reward` kind and copy; the service writes the row directly with the inviter's explicit `inboxHash` (the order's hash belongs to the friend). Dedupe key `referral:<conversionId>`. |

Public route conventions are unchanged: `dynamic = "force-dynamic"`, `rateLimit` buckets keyed by hashed proxy-derived IP, `sameOrigin()` on mutations, `textValue` on every field, `ApiError` → `fail()`, and `Cache-Control: no-store` on token-scoped reads. Use `recordAudit` for invite creation/rotation and reward issuance, with `inviteId`/`conversionId` only — `safeDetail` already redacts keys containing `code`.

## Customer UI — `src/components/marketplace-app.tsx`

- Header: an **Invite** button beside the notification bell; opens a dialog with the copyable link (reuse the `navigator.clipboard.writeText` pattern from `src/components/rapido-handoff.tsx`), reward terms, and the inviter's earned/pending rewards from the new GET.
- Landing effect: parse `?business=` and `?ref=`, validate the code client-side, store it per outlet in `localStorage["savour-referral:<businessId>"]`, then show an "A friend invited you" banner. Mirror the hydration pattern used for `savour-inbox`; do not mutate during render (Next.js Data Security guide forbids render side effects).
- Checkout: include the stored referral code in the existing `place()` payload. Keep the pending-order retry/idempotency flow untouched.
- Cart: render an active reward as a selectable offer row using the existing `.cart-offer` / `discountLabel` UI; server entitlement is still authoritative.
- Inbox: add the `referral_reward` icon and copy; use the existing toast for "Invite copied" and "Reward unlocked". Add only CSS classes to `src/app/globals.css`; no new client bundle or CSP change.

## Migration and release wiring

1. Add `drizzle/0026_referral_engine.sql` and `supabase/migrations/20261203000000_referral_engine.sql` **byte-identical**, using the current `0025` pattern: `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, named `CREATE [UNIQUE] INDEX IF NOT EXISTS`, `ENABLE ROW LEVEL SECURITY`, `REVOKE ALL` from `PUBLIC/anon/authenticated/service_role`, and a `schema_status` insert.
2. Append the entry tagged `0026_referral_engine` with `breakpoints: true` to `drizzle/meta/_journal.json` (shipped as `idx: 27` because the parallel loyalty migration already used 26).
3. Add the pair to `PAIRS` in `scripts/supabase-parity-test.mjs`.
4. Bump `EXPECTED_SCHEMA_VERSION` in `src/lib/schema-version.ts` to `2026-12-03`, insert that value in both migrations, and update the two latest-migration paths in `scripts/schema-version-test.mjs`. The readiness route already imports the constant and needs no change.
5. Update `src/db/schema/orders.ts` and `docs/db-schema-plan.md` table inventory/diagram. Add the new audit event and failure mode to `docs/production-runbook.md` and the API surface/limitations to `README.md`.

## Tests

- New `scripts/referral-test.mjs` (`npm run test:referral`, added to the `npm test` chain and CI): code shape/hash/link generation, eligibility matrix (self-referral, expired/revoked invite, prior completed order, live conversion, cap), reward terms and DTO redaction, notification dedupe key, and status transitions.
- Extend `scripts/integration-test.mjs` with two independent browser tokens against a disposable PostgreSQL database: inviter creates an invite; friend places an order with the referral code; merchant completes it; assert one conversion, one reward offer, one inviter notification; a second friend order earns nothing; self-referral earns nothing; only the inviter can redeem the reward code; cancelling a pending referred order frees the friend to qualify on a later order.
- Extend `scripts/factual-copy-test.mjs` so customer copy says "₹100 off your next order", never "cashback", "wallet", "credit", "payout" or a guaranteed saving.
- Run `npm run typecheck`, `npm run lint`, `npm run build`, `npm run test:supabase`, `npm run test:schema-version`, and (CI, with a local database) `npm run test:migration-semantic`. Never run the full suite against production.

## Abuse controls and accepted limits

- High-entropy invite token, stored only as a hash; lookup by hash; raw token appears only in the inviter's token-scoped response and in the invite link. `safeDetail` keeps it out of audit rows.
- Self-referral blocked by matching inviter/referred inbox hashes; one live conversion per friend per outlet; one reward per conversion; one-use offer with a minimum order and expiry; per-inviter cap; rate limits on invite create/read; `sameOrigin()` on writes.
- Reward copy is a discount, not money. No wallet, withdrawal, or bank/payout integration is created, and no merchant funds are moved.
- **Residual fraud limit:** a browser can clear `localStorage` or switch devices to look like a new friend. Robust uniqueness requires customer accounts and verification, which this phase deliberately does not add. Monitor rewarded-conversion counts and keep the cap conservative.
- Rewards are not clawed back after a completed order is later refunded; the bundled storefront has no authoritative online refund state. A future phase could reverse rewards when a provider-confirmed refund feed exists.
- Paired outlets return "unavailable" rather than a local reward. If the external Marketplace later wants the same feature, define integration endpoints for invite creation, referral attribution on its checkout, completion callbacks and reward settlement; this app would mirror/proxy them, never own them.

## Suggested delivery order

1. Schema + migrations + parity/schema-version wiring.
2. Pure referral rules and unit tests.
3. Referral routes, checkout attribution and reward entitlement.
4. Status-completion hooks, reward issuance and inbox notification.
5. Storefront invite panel, landing banner, cart reward row.
6. Integration tests, docs and copy guards; then release through the normal CI gate.

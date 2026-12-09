# DB Schema Plan

## Purpose

This document describes the current PostgreSQL data model for Savour Partner (Merchant), the design conventions behind it, and the planning rules for future schema changes. It is grounded in the live Drizzle schema in `src/db/schema.ts` and migrations in `drizzle/` / `supabase/migrations/`.

## Scope and boundaries

- **Database**: Supabase-managed PostgreSQL, accessed server-side through `pg` + Drizzle.
- **Auth model**: App-managed users/sessions/tokens; not Supabase Auth and not browser Data API.
- **Marketplace boundary**: Paired outlets proxy authoritative Marketplace data. Merchant stores local operational data, encrypted Marketplace link credentials, mirrored settlement/invoice metadata, and local-only ledgers where Marketplace does not own the flow.
- **Money boundary**: Monetary values are stored as integer paise. Authoritative paired settlement/payment state comes from Marketplace/provider feeds; Merchant mirrors/derives but does not rewrite source-of-truth money.

## Design principles

- **Outlet scoping first**: Operational records are keyed by `business_id`. Queries and mutations must scope by the authenticated business/outlet.
- **Authoritative source clarity**: Tables/columns distinguish local records, mirrored Marketplace records, provider events, and derived reports.
- **Immutable/auditable history**: Audit logs, order/delivery/provider events, reconciliation runs, agreement acceptances, and settlement statements are append-oriented or immutable after creation.
- **Idempotency**: External/provider sync paths use unique keys, hashes, event IDs, idempotency hashes, or source timestamps to prevent duplicate application.
- **Security by default**: Passwords/tokens/secrets are never stored raw; sensitive fields are hashed/encrypted/masked. RLS is enabled and direct anon/authenticated Data API access is revoked.
- **Explicit state machines**: Order, payment, refund, cancellation, reconciliation, compliance, and payout flows use explicit status fields and validated transitions in service code.
- **Safe evolution**: Schema changes ship as ordered migrations, kept in parity between Drizzle and Supabase migrations.

## Domain map

```mermaid
erDiagram
    USERS ||--o{ SESSIONS : has
    USERS ||--o{ ACCOUNT_TOKENS : has
    USERS ||--o{ BUSINESSES : owns
    USERS ||--o{ STAFF_MEMBERS : assigned
    BUSINESSES ||--o{ STAFF_MEMBERS : employs
    BUSINESSES ||--|| BUSINESS_MARKETPLACE_LINKS : may_pair
    BUSINESSES ||--o{ MENU_ITEMS : has
    BUSINESSES ||--o{ MENU_MODIFIER_GROUPS : has
    MENU_MODIFIER_GROUPS ||--o{ MENU_MODIFIER_OPTIONS : contains
    MENU_ITEMS ||--o{ MENU_ITEM_MODIFIER_GROUPS : links
    MENU_MODIFIER_GROUPS ||--o{ MENU_ITEM_MODIFIER_GROUPS : links
    BUSINESSES ||--o{ OFFERS : has
    BUSINESSES ||--|| LOYALTY_PROGRAMS : configures
    BUSINESSES ||--o{ LOYALTY_ACCOUNTS : enrolls
    LOYALTY_ACCOUNTS ||--o{ LOYALTY_LEDGER_ENTRIES : records
    ORDERS ||--o{ LOYALTY_LEDGER_ENTRIES : references
    BUSINESSES ||--o{ ORDERS : receives
    ORDERS ||--o{ ORDER_ITEMS : contains
    ORDERS ||--o{ ORDER_EVENTS : logs
    ORDERS ||--o{ DELIVERY_EVENTS : logs
    ORDERS ||--o{ PROVIDER_EVENTS : receives
    ORDERS ||--o{ PAYMENT_ATTEMPTS : has
    PAYMENT_ATTEMPTS ||--o{ REFUNDS : refunded_by
    ORDERS ||--o{ REFUNDS : has
    ORDERS ||--o{ CANCELLATIONS : may_have
    ORDERS ||--o{ CUSTOMER_NOTIFICATIONS : notifies
    BUSINESSES ||--o{ SETTLEMENTS : mirrors
    SETTLEMENTS ||--o{ SETTLEMENT_LINES : derives
    SETTLEMENT_LINES ||--o{ PAYOUT_ALLOCATIONS : allocated
    PAYOUTS ||--o{ PAYOUT_ALLOCATIONS : pays
    BUSINESSES ||--o{ SETTLEMENT_STATEMENTS : generates
    BUSINESSES ||--o{ RECONCILIATION_RUNS : runs
    RECONCILIATION_RUNS ||--o{ RECONCILIATION_EXCEPTIONS : finds
    BUSINESSES ||--|| BUSINESS_COMPLIANCE : has
    BUSINESSES ||--o{ COMPLIANCE_DOCUMENTS : stores
    COMPLIANCE_AGREEMENTS ||--o{ COMPLIANCE_AGREEMENT_ACCEPTANCES : accepted
    BUSINESSES ||--o{ COMPLIANCE_AGREEMENT_ACCEPTANCES : accepts
    BUSINESSES ||--o{ TAX_INVOICES : has
```

## Table inventory

### Identity and access

| Table | Purpose | Key fields / notes |
|---|---|---|
| `users` | App accounts. | `email` unique, `password_hash` (scrypt salt:hash), `email_verified_at`. |
| `sessions` | Browser sessions. | `token_hash` PK, `user_id`, `active_business_id`, `expires_at`; raw session token never stored. |
| `account_tokens` | Email verification/password reset tokens. | Hashed token PK, `purpose`, `expires_at`, `consumed_at`; single-use. |
| `staff_members` | Outlet-scoped non-owner roles. | Unique `(business_id, user_id)`, `role`, `status`; soft removal via status. |
| `audit_logs` | Append-only security/audit trail. | Event/outcome/request metadata; actor/email/IP/UA hashes; JSONB detail with redaction in app code. No update/delete app path. |

### Business and Marketplace integration

| Table | Purpose | Key fields / notes |
|---|---|---|
| `businesses` | Outlet/profile/configuration. | Owner, approval/open state, fulfilment, hours/closures/leaves, location/radius/zones, weekly hours, day parts. |
| `business_marketplace_links` | One-to-one Marketplace pairing per outlet. | Unique `business_id`, unique `marketplace_restaurant_id`, encrypted access token, settlement sync timestamps. |

### Catalog and offers

| Table | Purpose | Key fields / notes |
|---|---|---|
| `menu_items` | Local/demo menu items; paired outlets proxy upstream. | Price integer paise, availability/archive flags, optional stock quantity. |
| `menu_modifier_groups` | Modifier groups. | Min/max select, active flag, business scoped. |
| `menu_modifier_options` | Options inside modifier groups. | `price_cents`/paise delta, veg/available flags. |
| `menu_item_modifier_groups` | Many-to-many item/group link. | Composite PK `(menu_item_id, modifier_group_id)`. |
| `offers` | Local promotions and generated friend rewards. | Unique `(business_id, code)`, percent/flat discount, schedule, usage limit, active/archive. Reward offers are private through `referral_rewards`. |

### Rewards (bundled storefront)

| Table | Purpose | Key fields / notes |
|---|---|---|
| `loyalty_programs` | One optional rewards configuration per outlet. | Integer paise per earned point and per redeemed point, minimum redemption, absolute/percentage caps, per-order and rolling 24-hour earn caps; a missing row means disabled defaults. |
| `loyalty_accounts` | Anonymous browser-scoped membership per outlet. | Unique `(business_id, member_hash)` where `member_hash` is SHA-256 of the high-entropy inbox token; raw token is never stored. Integer `balance` is mutated only under a row lock. |
| `loyalty_ledger_entries` | Append-only points history. | Unique `(business_id, dedupe_key)` makes earns/redemptions/reversals replay-safe; signed `points`, `balance_after`, optional `order_id` (`set null` on order deletion). |

`orders` also snapshots `loyalty_points_spent`, `loyalty_discount` (integer paise) and `loyalty_points_earned` so reports and customer tracking do not depend on a live ledger join. Paired outlets have no local rewards rows because Marketplace owns their orders.

### Orders and customer communication

| Table | Purpose | Key fields / notes |
|---|---|---|
| `orders` | Local order records and mirrored order metadata where applicable. | Status/fulfilment/payment/courier/delivery fields, prep minutes, feedback/reply, idempotency/request hashes, optional `customer_inbox_hash` and `referral_invite_id`. |
| `order_items` | Snapshot line items for an order. | Item name, quantity, unit price at order time. |
| `order_events` | Order status/audit trail. | From/to status, actor, reason, timestamp. |
| `delivery_events` | Append-only delivery fact audit. | Action/state/status transitions, reference, idempotency key, source. |
| `customer_notifications` | Browser-token inbox notifications. | Hashed inbox token, dedupe key unique per inbox, read timestamp; `referral_reward` messages are addressed to the inviter's hash. |
| `referral_invites` | Inviter's outlet-scoped invite links. | Unique code hash, inviter inbox hash, 90-day expiry, optional revocation; one active invite per browser/outlet. |
| `referral_conversions` | Friend attribution for a first completed order. | Unique order, inviter/referred hashes, `pending → rewarded/void/capped`, one live conversion per friend/outlet. |
| `referral_rewards` | One-use discount entitlement generated from a conversion. | Unique conversion and offer, mirrored code/terms, inviter hash, `active → redeemed/expired/void`. |

### Payments, refunds, and provider events

| Table | Purpose | Key fields / notes |
|---|---|---|
| `provider_events` | Signed/idempotent provider webhook/event log. | Unique `(provider, event_id)`, outcome/reason, payload hash, optional payment attempt/amount/failure fields. |
| `payment_attempts` | Local/unpaired payment attempt ledger. | Business/order/reference unique tuple, amount paise, status, failure details, last event metadata. |
| `refunds` | Refund request/review/settlement records. | Amount paise, status lifecycle, provider refund ID, requester/reviewer, settlement timestamp. |
| `cancellations` | Order cancellation decisions. | Unique per business+order; optional refund link, reason, actor. |

### Settlements, finance, and reconciliation

| Table | Purpose | Key fields / notes |
|---|---|---|
| `settlements` | Authoritative mirrored Marketplace settlement rows. | Net/gross/commission/refund/adjustment paise, status, reference, paid/capture time, `source_updated_at`; unique external/order identifiers per business. |
| `settlement_lines` | Derived gross-to-net breakdown per settlement. | Unique per settlement; component amounts, source, source timestamp. |
| `fee_schedules` | Versioned outlet fee rules. | Basis points/fixed paise/gst; effective date; used for projections/reconciliation. |
| `payouts` | Payout ledger rows (marketplace/manual as available). | Reference unique per business, status, amount paise, source, initiated/completed timestamps. |
| `payout_allocations` | Settlement-to-payout allocation join. | Unique `(payout_id, settlement_id)`; allocation amount paise. |
| `settlement_statements` | Immutable generated statements. | Period, totals, line count, checksum, frozen `line_ids`, generator. |
| `reconciliation_runs` | Reconciliation execution summary. | Counts, status, trigger actor, detail JSON. |
| `reconciliation_exceptions` | Typed reconciliation mismatches. | Kind/severity, linked entities, expected/actual paise, resolution workflow. |

### Compliance and documents

| Table | Purpose | Key fields / notes |
|---|---|---|
| `business_compliance` | Outlet compliance/profile summary. | Legal/tax/FSSAI fields, status summaries, masked payout label/reference only. |
| `compliance_documents` | Private document metadata/vault index. | Kind, file metadata, SHA-256, private storage bucket/key, expiry/status. Raw bank/UPI details not stored. |
| `compliance_agreements` | Versioned agreement content. | Unique version, content hash, effective/published timestamps; append-only versions. |
| `compliance_agreement_acceptances` | Owner acceptance records. | Unique per business+agreement; accepted timestamp, IP/UA hashes. |
| `tax_invoices` | Mirrored invoices and local pro forma records. | Source/external IDs, invoice number unique per business, tax amount components, storage metadata. |

## Relationships and integrity rules

- **Primary identity**: UUID PKs for most business entities; serial/identity used only where appropriate (`orders.order_number`, event serial IDs).
- **Cascade strategy**: Use `cascade` for owned child records (sessions, tokens, staff, menu modifiers, notifications, local ledgers). Use `set null` for actor/history references where records should survive user deletion/removal.
- **Uniqueness/idempotency**:
  - `sessions.token_hash`, `account_tokens.token_hash` are PKs.
  - `business_marketplace_links.business_id` and `marketplace_restaurant_id` unique.
  - `staff_members (business_id, user_id)` unique.
  - `orders (business_id, idempotency_hash)` unique.
  - `loyalty_accounts (business_id, member_hash)` unique; only the token hash is stored.
  - `loyalty_ledger_entries (business_id, dedupe_key)` unique; one earn/redeem/reversal per order.
  - `provider_events (provider, event_id)` unique.
  - `settlements` unique by business+external/order identifiers.
  - `payout_allocations (payout_id, settlement_id)` unique.
  - `settlement_statements (business_id, number)` unique.
- **Indexes**: Add indexes for business/time/status access paths, lookup paths, and reconciliation/reporting filters. Every new high-read query should be checked against existing indexes.

## Security and privacy planning

- **No raw secrets**: Store only password hashes, session/token hashes, encrypted Marketplace tokens, and masked payout labels/references. Rewards members are identified only by the SHA-256 hash of the existing browser inbox token; there is no customer profile, phone number or email in the loyalty tables.
- **PII minimization**: Audit and acceptance tables store IP/UA hashes, not raw values. Avoid duplicating sensitive personal/payment data.
- **RLS/Data API**: Keep RLS enabled; do not expose tables through Supabase Data API policies. Server uses private DB credentials only.
- **Authorization rule**: Every ID-based read/write must be scoped by authenticated `business_id` (and role permission where applicable). New routes/tables must not fetch by object ID alone.
- **Document storage**: Compliance files remain in private storage; metadata in DB; access only through authenticated proxy routes.

## Migration and change management

1. **Design before migration**: define owner of data, source of truth, lifecycle, idempotency key, retention, and access path.
2. **Schema change**: update `src/db/schema.ts` first, then generate/write Drizzle migration.
3. **Parity**: add matching Supabase migration; keep `drizzle/` and `supabase/migrations/` in sync.
4. **Safety checks**: validate nullability/default/backfill, index impact, lock risk, and rollback/forward-fix plan for large tables.
5. **App compatibility**: deploy code that can read old/new shapes during transition when needed; avoid destructive drops until unused.
6. **Verification**: run migration/parity checks and relevant tests; confirm RLS/grants for new tables.

## Operational considerations

- **Retention**: Audit logs and event tables can grow quickly; pruning/archival must be explicit jobs, never ad-hoc app deletes.
- **Large reports**: Statements/exports/reconciliation should use limits, pagination, or capped windows; avoid unbounded scans.
- **Clock/timezone**: Store timestamps with timezone; business-day logic uses Asia/Kolkata where required.
- **JSONB usage**: Use JSONB for flexible snapshots/config (`detail`, delivery zones, weekly hours, day parts, statement line IDs) only when relational normalization adds little value.

## Future schema planning backlog

- **Schema ERD artifact**: Generate a maintained ERD image/doc from Drizzle schema or migration metadata.
- **Data dictionary**: Add field-level docs for status enums, money semantics, and source-of-truth ownership.
- **Explicit enums/checks**: Where stable, consider Postgres enums/check constraints for status/type fields to complement app validation.
- **Partition/archive strategy**: Plan retention/partitioning for high-volume append-only tables (`audit_logs`, `provider_events`, `delivery_events`, notifications).
- **Cross-outlet reporting model**: If needed later, design a separate org/brand rollup model without weakening outlet-level authorization boundaries.
- **Marketplace contract versioning**: Track external payload versions for mirrored settlement/invoice/provider feeds to make migrations safer.
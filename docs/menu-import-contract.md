# Menu import / full replace contract

Status: **Merchant side implemented; Marketplace endpoint in contract, not verified here**  
Date: 2026-11-23  
Scope: one outlet at a time. Marketplace is authoritative for paired outlets; Merchant's local database is authoritative for unpaired outlets.

## 1. Goal

Allow a restaurant owner to upload one CSV that describes the **complete desired menu**. Applying it must:

- create items that are new,
- update all fields of existing items, including price,
- soft-archive items removed from the file,
- apply modifier group/option changes,
- preserve historical orders and reports,
- be previewable, idempotent, and safe to retry,
- be applied atomically.

This is **full replace** semantics, not merge semantics. A file is a statement of the final menu, not a list of changes.

## 2. Decisions locked for v1

| Decision | Choice |
| --- | --- |
| File format | CSV, UTF-8, RFC 4180 quoting |
| Apply mode | Full replace |
| Removed items | Soft archive (`archived = true`, `available = false`) |
| Identity | Stable `externalId` / `sku` supplied by the owner |
| Money | Integer paise only; no rupee floats in the API |
| Confirmation | Mandatory preview then explicit owner confirmation |
| Paired outlets | Marketplace applies the replacement atomically |
| Unpaired outlets | Merchant applies the same replacement locally in one transaction |

## 3. Out of scope for v1

- PDF/image menu parsing or OCR.
- Menu image file uploads; v1 accepts HTTPS image URLs only.
- Hard deletes.
- Cross-outlet or brand-level uploads.
- Background import jobs/queues.
- Automatic application without preview.
- Recalculating historical order totals or old offer redemptions.

## 4. CSV template

The CSV must contain a header row. Header names are case-insensitive after trimming, but all listed columns must be present. Columns may appear in any order. Unknown columns are a validation error.

```csv
recordType,externalId,name,groupExternalId,category,description,pricePaise,dietary,available,stockQuantity,imageUrl,modifierGroupKeys,groupName,minSelect,maxSelect,isActive,optionExternalId,optionName,optionPricePaise,optionIsVeg,optionAvailable
item,ITEM-001,Masala Dosa,,Main,Crisp dosa with potato filling,18000,veg,true,,https://example.com/dosa.jpg,SIZE,,,,,,,,
item,ITEM-002,Chicken Biryani,,Main,Hyderabadi style,26000,nonveg,true,25,,SPICE,,,,,,,,
modifierGroup,SIZE,Size,,,,,,,,,,Size,1,1,true,,,,
modifierOption,SIZE-M,Medium,SIZE,,,,,,,,,,,,,M,Medium,0,true,true
modifierGroup,SPICE,Spice level,,,,,,,,,,Spice level,0,1,true,,,,
modifierOption,SPICE-MILD,Mild,SPICE,,,,,,,,,,,,,Mild,0,true,true
```

### 4.1 Row types

#### `recordType = item`

| Column | Required | Rules |
| --- | --- | --- |
| `externalId` | yes | 1–64 chars, `A-Za-z0-9._:-` only. Unique per item namespace. Case-insensitive uniqueness after trim. |
| `name` | yes | 1–120 chars. |
| `category` | no | 1–80 chars; blank defaults to `Other`. |
| `description` | no | <= 500 chars; blank clears it. |
| `pricePaise` | yes | Integer 100–10,000,000 (₹1–₹100,000). |
| `dietary` | no | `veg`, `nonveg`, or `unspecified`; blank defaults to `unspecified`. |
| `available` | no | `true`/`false`, case-insensitive; blank defaults to `true`. |
| `stockQuantity` | no | Blank = untracked (`null`); integer 0–100,000 otherwise. |
| `imageUrl` | no | Blank clears it; otherwise a valid HTTPS URL <= 1,000 chars. |
| `modifierGroupKeys` | no | Pipe-separated modifier group `externalId` values, e.g. `SIZE|SPICE`. Max 50. Blank means no groups. Must resolve to a `modifierGroup` row in the same file. |

`recordType`, `groupExternalId`, `groupName`, `minSelect`, `maxSelect`, `isActive`, `optionExternalId`, `optionName`, `optionPricePaise`, `optionIsVeg`, and `optionAvailable` should be blank on item rows.

#### `recordType = modifierGroup`

| Column | Required | Rules |
| --- | --- | --- |
| `externalId` | yes | Group key. Same character rules as item `externalId`; unique within modifier groups. |
| `groupName` | yes | 1–60 chars. |
| `minSelect` | yes | Integer 0–20. |
| `maxSelect` | yes | Integer 1–20; must be >= `minSelect`. |
| `isActive` | no | `true`/`false`; blank defaults to `true`. |

#### `recordType = modifierOption`

| Column | Required | Rules |
| --- | --- | --- |
| `groupExternalId` | yes | Must match a `modifierGroup.externalId` in the same file. |
| `optionExternalId` | yes | Unique within the group. Same character rules. |
| `optionName` | yes | 1–60 chars. |
| `optionPricePaise` | yes | Integer 0–1,000,000. |
| `optionIsVeg` | no | `true`/`false`; blank defaults to `true`. |
| `optionAvailable` | no | `true`/`false`; blank defaults to `true`. |

### 4.2 Limits

| Limit | Value |
| --- | --- |
| File size | 5 MB |
| Item rows | 5,000 |
| Modifier group rows | 500 |
| Modifier option rows | 30 per group, 15,000 total |
| Modifier group keys per item | 50 |
| Import preview retention | 24 hours |

Rows beyond these limits are rejected with a structured validation issue.

## 5. Normalisation and validation

Merchant performs these steps before any write:

1. Decode UTF-8, allowing an optional BOM.
2. Parse according to RFC 4180.
3. Trim leading/trailing whitespace from every cell.
4. Lowercase `recordType`, `dietary`, booleans, and keys for comparison purposes; preserve original display values.
5. Validate required columns, types, ranges, uniqueness, and references.
6. Canonicalise the parsed result into the JSON payload in section 7.
7. Compute `contentHash = sha256(businessId + rawFileBytes)`.
8. Fetch the current authoritative menu and its `revision`.

Validation errors must include CSV row number, column, and machine-readable code. The whole preview fails if any row is invalid. There is no partial import.

Duplicate keys are errors, never last-row-wins.

## 6. Diff rules

Comparison is by normalised `externalId`.

### Items

| Desired file | Live menu | Action |
| --- | --- | --- |
| present | absent | `create` |
| present | present, any field differs | `update` |
| present | present, all fields equal | `unchanged` |
| absent | present | `archive` |

For `update`, every field present in the v1 item contract is authoritative. Blank optional fields clear/default the stored value. Existing item IDs never change.

For `archive`:

```text
archived = true
available = false
```

Other item fields are preserved. Historical order item snapshots are never modified.

### Modifier groups and options

| Desired file | Live menu | Action |
| --- | --- | --- |
| present | absent | `create` |
| present | present, changed | `update` |
| present | present, unchanged | `unchanged` |
| absent | present | `disable` (`isActive = false`) |
| option absent from present group | option present | `disable` (`available = false`) |

Hard deletion is not used in v1.

### Day parts and offers

- Archived items must be removed from active day-part selections by Marketplace.
- Day-part definitions themselves are not deleted.
- Offer codes and historical discount records are not rewritten.
- Merchant preview should warn when an item to be archived is referenced by a day part, if that reference is visible to Merchant.

## 7. Merchant API contract

### 7.1 Preview

```http
POST /api/merchant/menu/import/preview
Content-Type: multipart/form-data
```

Field: `file` — the CSV file.

Response `200`:

```json
{
  "importId": "sha256-or-server-generated-opaque-id",
  "contentHash": "…",
  "expectedRevision": 41,
  "expiresAt": "2026-11-24T10:00:00.000Z",
  "summary": {
    "items": { "create": 4, "update": 12, "archive": 3, "unchanged": 86 },
    "modifierGroups": { "create": 1, "update": 0, "disable": 0, "unchanged": 2 },
    "modifierOptions": { "create": 3, "update": 1, "disable": 1, "unchanged": 5 }
  },
  "issues": [],
  "warnings": [],
  "changes": [
    {
      "recordType": "item",
      "externalId": "ITEM-002",
      "name": "Chicken Biryani",
      "action": "update",
      "fields": ["pricePaise", "stockQuantity"],
      "before": { "pricePaise": 24000, "stockQuantity": null },
      "after": { "pricePaise": 26000, "stockQuantity": 25 }
    }
  ]
}
```

Preview performs **no writes**. Merchant stores the normalised desired payload against `importId` for 24 hours.

### 7.2 Apply

```http
POST /api/merchant/menu/import
Content-Type: application/json
```

```json
{
  "importId": "…",
  "confirmPhrase": "REPLACE"
}
```

Rules:

- Owner-only; manager, kitchen, and server are rejected.
- `confirmPhrase` must be exactly `REPLACE`.
- The server reloads the stored payload; the client cannot resubmit a different payload under the same `importId`.
- The server re-checks `expectedRevision` immediately before apply.
- For paired outlets, Merchant calls the Marketplace bulk endpoint in section 8.
- For unpaired outlets, Merchant applies the same payload locally in one transaction.
- On success, Merchant bumps the menu cache epoch, records an audit entry, and returns the final counts.

Response `200`:

```json
{
  "importId": "…",
  "revision": 42,
  "applied": {
    "items": { "created": 4, "updated": 12, "archived": 3, "unchanged": 86 },
    "modifierGroups": { "created": 1, "updated": 0, "disabled": 0, "unchanged": 2 },
    "modifierOptions": { "created": 3, "updated": 1, "disabled": 1, "unchanged": 5 }
  },
  "message": "Menu replaced successfully."
}
```

## 8. Marketplace integration contract

### Endpoint

```http
POST /api/integration/merchant/menu/replace
Authorization: Bearer <per-business token>
Content-Type: application/json
Idempotency-Key: <importId>
```

### Request

```json
{
  "importId": "…",
  "expectedRevision": 41,
  "mode": "replace",
  "items": [
    {
      "externalId": "ITEM-001",
      "name": "Masala Dosa",
      "category": "Main",
      "description": "Crisp dosa with potato filling",
      "price": 18000,
      "dietary": "veg",
      "available": true,
      "stockQuantity": null,
      "imageUrl": "https://example.com/dosa.jpg",
      "modifierGroupKeys": ["SIZE"]
    }
  ],
  "modifierGroups": [
    {
      "externalId": "SIZE",
      "name": "Size",
      "minSelect": 1,
      "maxSelect": 1,
      "isActive": true,
      "options": [
        {
          "externalId": "M",
          "name": "Medium",
          "priceCents": 0,
          "isVeg": true,
          "available": true
        }
      ]
    }
  ]
}
```

Field naming deliberately matches the existing Marketplace menu DTO where possible (`price`, `priceCents`, `isVeg`, `available`). Stable keys are new and required.

### Response `200`

```json
{
  "revision": 42,
  "applied": {
    "items": { "created": 4, "updated": 12, "archived": 3, "unchanged": 86 },
    "modifierGroups": { "created": 1, "updated": 0, "disabled": 0, "unchanged": 2 },
    "modifierOptions": { "created": 3, "updated": 1, "disabled": 1, "unchanged": 5 }
  },
  "items": [
    { "externalId": "ITEM-001", "id": "123", "action": "created" }
  ],
  "modifierGroups": [
    { "externalId": "SIZE", "id": "9", "action": "updated" }
  ],
  "warnings": []
}
```

### Required Marketplace behaviour

1. Authenticate the per-business token and scope all rows to that business.
2. Validate the full payload before mutating anything.
3. Reject `expectedRevision` if it does not match the current menu revision.
4. Treat `Idempotency-Key` / `importId` as authoritative for retries:
   - same key + same payload → return the original result,
   - same key + different payload → `409 idempotency_conflict`.
5. Upsert by `(businessId, externalId)`.
6. Soft-archive items absent from the payload.
7. Disable modifier groups/options absent from the payload.
8. Remove archived items from active day-part selections.
9. Increment the menu revision exactly once.
10. Commit all changes in one database transaction.
11. Audit the event with `importId`, counts, old/new revision, and token identity. Never log the full menu payload or secrets.

### Error responses

| Status | Code | Meaning |
| --- | --- | --- |
| `400` | `validation_failed` | Malformed payload or invalid field; include `issues`. |
| `401` | `invalid_token` | Missing/revoked pairing token. |
| `409` | `revision_conflict` | Stale upload; include `currentRevision`. |
| `409` | `idempotency_conflict` | Same `importId`, different payload. |
| `409` | `duplicate_key` | Duplicate `externalId` after normalisation. |
| `413` | `payload_too_large` | Row/option/file limits exceeded. |
| `422` | `unresolved_reference` | `modifierGroupKeys` or `groupExternalId` does not resolve. |
| `500` | `replace_failed` | Transaction rolled back; safe to retry with same key. |

## 9. Required schema changes

### Paired outlets, in Marketplace

- Unique `(business_id, external_id)` on menu items.
- Unique `(business_id, external_id)` on modifier groups.
- Unique `(group_id, external_id)` on modifier options.
- Menu revision counter per business.
- Import/idempotency ledger keyed by `(business_id, import_id)`.
- Audit event for full menu replacement.

### Unpaired outlets, in Merchant

- Add `external_id` to `menu_items`, `menu_modifier_groups`, and `menu_modifier_options`.
- Add matching unique indexes scoped by business/group.
- Add a menu revision counter per business.
- Add `menu_imports` audit table with `importId`, `contentHash`, `expectedRevision`, `resultRevision`, status, counts, actor, timestamps, and error.
- All changes must be covered by matching Supabase and Drizzle migrations.

## 10. Security and audit requirements

- Same-origin check on both Merchant import routes.
- Rate limit preview and apply separately.
- Owner role required for apply; preview may be allowed for owner/manager if product decides later, but v1 recommendation is owner-only for both.
- Audit log must record counts, content hash, revision transition, and actor, but not raw file bytes.
- Formula-like CSV cells are treated as text and neutralised on export; no formula evaluation occurs.
- No token, secret, or raw file content is returned to the browser after preview.

## 11. Acceptance criteria

1. A valid CSV produces a preview with no writes.
2. An invalid CSV produces row-level issues and writes nothing.
3. Apply creates, updates, and soft-archives exactly as previewed.
4. Removed items become `archived = true` and `available = false`, never hard-deleted.
5. Historical order rows and line items are byte-for-byte unchanged.
6. Replaying the same `importId` returns the same result without duplicates.
7. A stale `expectedRevision` is rejected with `409 revision_conflict`.
8. A partial failure rolls back completely; no half-updated menu is visible.
9. New prices affect only orders placed after the apply.
10. Merchant refreshes the menu and clears stale caches after a successful apply.

## 12. Resolved implementation choices

- Preview and apply are both owner-only.
- The downloadable template pre-generates suggested stable ids (`ITEM-001`, `SIZE`, `SIZE-M`, …).
- Row-level issues block preview; advisory warnings (for example legacy rows without a stable id) do not, but they are shown before confirmation.
- Day-part membership stays derived from existing selections; an explicit `dayPartKeys` column is deferred to v2. Archived items are removed from active day parts on apply.
- Marketplace must publish a menu revision. Paired previews fail with `502 MARKETPLACE_BAD_RESPONSE` when it is missing or malformed, because a stale apply could not be detected otherwise.
- Apply claims the preview atomically (`status = applying`) and locks the local business row; a pairing change between preview and apply invalidates the preview.
- This repository contains the Merchant half only. Paired imports stay disabled in practice until Marketplace implements and deploys `POST /api/integration/merchant/menu/replace` from §8.

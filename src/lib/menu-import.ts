import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import { businesses, menuImports, menuItems, menuItemModifierGroups, menuModifierGroups, menuModifierOptions } from "@/db/schema";
import {
  buildMarketplaceMenuReplacePayload,
  diffMenuImport,
  MENU_IMPORT_CONFIRM_PHRASE,
  MENU_IMPORT_LIMITS,
  menuStateFromDtos,
  normalizeMenuImportKey,
  parseMarketplaceMenuReplaceResponse,
  parseMenuImportCsv,
  parseRemoteMenuRevision,
  type MenuImportApplyResponse,
  type MenuImportIssue,
  type MenuImportLiveState,
  type MenuImportPayload,
  type MenuImportPreview,
} from "@/lib/menu-import-core";
import {
  getMarketplaceLink,
  marketplaceFetch,
  parseMarketplaceResponse,
  parseRemoteMenuItems,
  parseRemoteMenuModifierGroups,
} from "@/lib/marketplace-bridge";
import type { AppRole } from "@/lib/roles";
import { ApiError, recordAudit } from "@/lib/server";
import type { MenuItem, MenuModifierGroup } from "@/lib/types";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class MenuImportValidationError extends ApiError {
  constructor(public readonly issues: MenuImportIssue[]) {
    super("Fix the highlighted CSV rows and upload the file again.", 400, "MENU_IMPORT_VALIDATION_FAILED");
  }
}

function menuImportOwner(role: AppRole) {
  if (role !== "owner") throw new ApiError("Only the outlet owner can replace the whole menu.", 403);
}

function hashMenuImportFile(businessId: string, bytes: Uint8Array) {
  return createHash("sha256").update(businessId).update("\0").update(Buffer.from(bytes)).digest("hex");
}

function revisionConflict(currentRevision: number) {
  return new ApiError(`The menu changed since preview (revision ${currentRevision}). Refresh and try again.`, 409, "REVISION_CONFLICT");
}

/** Marketplace uses several 409 codes; only one of them means "stale preview". */
function mapMarketplaceConflict(error: unknown): unknown {
  if (!(error instanceof ApiError) || error.status !== 409) return error;
  switch ((error.code ?? "").toLowerCase()) {
    case "revision_conflict":
      return new ApiError("The menu changed since preview. Refresh and try again.", 409, "REVISION_CONFLICT");
    case "idempotency_conflict":
      return new ApiError("This preview was already used for a different menu. Upload the CSV again.", 409, "MENU_IMPORT_IDEMPOTENCY_CONFLICT");
    case "duplicate_key":
      return new ApiError("Marketplace rejected a duplicate stable key. Refresh the preview and try again.", 409, "MENU_IMPORT_DUPLICATE_KEY");
    default:
      return error;
  }
}

function fromRowKey(value: string | null | undefined, fallback: string) {
  return normalizeMenuImportKey((value || fallback).trim());
}

async function loadLocalMenuState(businessId: string): Promise<{ state: MenuImportLiveState; warnings: string[]; revision: number }> {
  const [rows, groups, options, links, business] = await Promise.all([
    db.select().from(menuItems).where(and(eq(menuItems.businessId, businessId), eq(menuItems.archived, false))).orderBy(menuItems.category, menuItems.name),
    db.select().from(menuModifierGroups).where(eq(menuModifierGroups.businessId, businessId)).orderBy(menuModifierGroups.name),
    db.select().from(menuModifierOptions).where(eq(menuModifierOptions.businessId, businessId)).orderBy(menuModifierOptions.name),
    db.select().from(menuItemModifierGroups).where(eq(menuItemModifierGroups.businessId, businessId)),
    db.select({ menuRevision: businesses.menuRevision }).from(businesses).where(eq(businesses.id, businessId)).limit(1),
  ]);
  const dtoItems: MenuItem[] = rows.map((row) => ({
    id: row.id,
    businessId: row.businessId,
    externalId: row.externalId ?? undefined,
    name: row.name,
    description: row.description,
    price: row.price,
    category: row.category,
    imageUrl: row.imageUrl,
    dietary: row.dietary,
    available: row.available,
    archived: row.archived,
    stockQuantity: row.stockQuantity,
    modifierGroupIds: links.filter((link) => link.menuItemId === row.id).map((link) => link.modifierGroupId),
  }));
  const groupIds = new Set(groups.map((group) => group.id));
  const dtoGroups: MenuModifierGroup[] = groups.map((group) => ({
    id: group.id,
    externalId: group.externalId ?? undefined,
    name: group.name,
    minSelect: group.minSelect,
    maxSelect: group.maxSelect,
    isActive: group.isActive,
    posSynced: false,
    options: options.filter((option) => option.groupId === group.id && groupIds.has(option.groupId)).map((option) => ({
      id: option.id,
      externalId: option.externalId ?? undefined,
      name: option.name,
      priceCents: option.priceCents,
      isVeg: option.isVeg,
      available: option.available,
      posSynced: false,
    })),
  }));
  const converted = menuStateFromDtos(dtoItems, dtoGroups);
  return { state: converted.state, warnings: converted.warnings, revision: business[0]?.menuRevision ?? 0 };
}

/** Paired outlets always read Marketplace first; the local copy is never the source of truth. */
async function loadMarketplaceMenuState(businessId: string): Promise<{ state: MenuImportLiveState; warnings: string[]; revision: number }> {
  const payload = await marketplaceFetch(businessId, "/api/integration/merchant/menu/items");
  try {
    const parsed = parseMarketplaceResponse(payload, (body) => ({
      items: parseRemoteMenuItems(body, businessId, MENU_IMPORT_LIMITS.items),
      modifierGroups: parseRemoteMenuModifierGroups(body, MENU_IMPORT_LIMITS.modifierGroups),
      // A missing revision is a hard error: without it a stale preview cannot
      // be detected, so paired imports must not be offered at all.
      revision: parseRemoteMenuRevision(body),
    }));
    const converted = menuStateFromDtos(parsed.items, parsed.modifierGroups);
    return { state: converted.state, warnings: converted.warnings, revision: parsed.revision };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(error instanceof Error ? error.message : "Marketplace returned an invalid menu.", 502, "MARKETPLACE_BAD_RESPONSE");
  }
}

async function authoritativeMenu(businessId: string, paired: boolean) {
  return paired ? loadMarketplaceMenuState(businessId) : loadLocalMenuState(businessId);
}

export async function createMenuImportPreview(input: {
  business: typeof businesses.$inferSelect;
  role: AppRole;
  userId: string;
  fileBytes: Uint8Array;
  fileName: string;
  request?: NextRequest;
}): Promise<MenuImportPreview> {
  menuImportOwner(input.role);
  const { business } = input;
  try {
    if (input.fileBytes.byteLength > MENU_IMPORT_LIMITS.fileBytes) throw new ApiError("CSV files must be 5 MB or smaller.", 413);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(input.fileBytes);
    } catch {
      throw new ApiError("The CSV file must be valid UTF-8.", 400, "MENU_IMPORT_INVALID_ENCODING");
    }
    const parsed = parseMenuImportCsv(text);
    if (parsed.issues.length) throw new MenuImportValidationError(parsed.issues);

    const link = await getMarketplaceLink(business.id);
    const live = await authoritativeMenu(business.id, Boolean(link));
    const diff = diffMenuImport(parsed.payload, live.state);
    const importId = randomUUID();
    const contentHash = hashMenuImportFile(business.id, input.fileBytes);
    const expiresAt = new Date(Date.now() + MENU_IMPORT_LIMITS.previewTtlMs);
    const preview: MenuImportPreview = {
      importId,
      contentHash,
      expectedRevision: live.revision,
      expiresAt: expiresAt.toISOString(),
      summary: diff.summary,
      issues: [],
      warnings: live.warnings,
      changes: diff.changes,
      source: link ? "marketplace" : "local",
    };

    await db.delete(menuImports).where(and(eq(menuImports.businessId, business.id), lt(menuImports.expiresAt, new Date())));
    await db.insert(menuImports).values({
      id: importId,
      businessId: business.id,
      contentHash,
      fileName: input.fileName.slice(0, 200),
      source: preview.source,
      status: "previewed",
      expectedRevision: live.revision,
      payload: parsed.payload,
      summary: diff.summary,
      warnings: preview.warnings,
      createdBy: input.userId,
      expiresAt,
      updatedAt: new Date(),
    });

    await recordAudit({
      request: input.request,
      event: "menu.import.previewed",
      outcome: "success",
      userId: input.userId,
      businessId: business.id,
      detail: {
        importId,
        contentHash,
        expectedRevision: live.revision,
        source: preview.source,
        itemCreate: diff.summary.items.create,
        itemUpdate: diff.summary.items.update,
        itemArchive: diff.summary.items.archive,
      },
    });
    return preview;
  } catch (error) {
    await recordAudit({
      request: input.request,
      event: "menu.import.preview",
      outcome: "failure",
      userId: input.userId,
      businessId: business.id,
      detail: { reason: error instanceof ApiError ? error.code ?? error.message : "unexpected_error" },
    });
    throw error;
  }
}

async function applyLocalMenu(tx: Tx, businessId: string, payload: MenuImportPayload, expectedRevision: number) {
  // Serialise concurrent applies for the same outlet: the second writer sees
  // the first writer's revision bump and fails with a revision conflict.
  const [business] = await tx.select({ menuRevision: businesses.menuRevision, dayParts: businesses.dayParts })
    .from(businesses).where(eq(businesses.id, businessId)).limit(1).for("update");
  if (!business) throw new ApiError("Business not found.", 404);
  if (business.menuRevision !== expectedRevision) throw revisionConflict(business.menuRevision);
  const nextRevision = expectedRevision + 1;
  await tx.update(businesses).set({ menuRevision: nextRevision, updatedAt: new Date() }).where(eq(businesses.id, businessId));

  const [existingItems, existingGroups, existingOptions] = await Promise.all([
    tx.select().from(menuItems).where(eq(menuItems.businessId, businessId)),
    tx.select().from(menuModifierGroups).where(eq(menuModifierGroups.businessId, businessId)),
    tx.select().from(menuModifierOptions).where(eq(menuModifierOptions.businessId, businessId)),
  ]);
  const itemsByKey = new Map(existingItems.map((row) => [fromRowKey(row.externalId, row.id), row]));
  const groupsByKey = new Map(existingGroups.map((row) => [fromRowKey(row.externalId, row.id), row]));
  const groupKeyById = new Map(existingGroups.map((row) => [row.id, fromRowKey(row.externalId, row.id)]));
  const optionsByKey = new Map(existingOptions.map((row) => [
    `${groupKeyById.get(row.groupId) ?? fromRowKey(row.id, row.id)}\u0000${fromRowKey(row.externalId, row.id)}`,
    row,
  ]));
  const groupIdByKey = new Map<string, string>();
  const now = new Date();
  const applied = {
    items: { created: 0, updated: 0, archived: 0, unchanged: 0 },
    modifierGroups: { created: 0, updated: 0, disabled: 0, unchanged: 0 },
    modifierOptions: { created: 0, updated: 0, disabled: 0, unchanged: 0 },
  };

  for (const group of payload.modifierGroups) {
    let groupId: string;
    const current = groupsByKey.get(group.key);
    if (current) {
      groupId = current.id;
      if (current.externalId === group.externalId && current.name === group.name && current.minSelect === group.minSelect
        && current.maxSelect === group.maxSelect && current.isActive === group.isActive) {
        applied.modifierGroups.unchanged++;
      } else {
        await tx.update(menuModifierGroups).set({
          externalId: group.externalId,
          name: group.name,
          minSelect: group.minSelect,
          maxSelect: group.maxSelect,
          isActive: group.isActive,
          updatedAt: now,
        }).where(eq(menuModifierGroups.id, current.id));
        applied.modifierGroups.updated++;
      }
    } else {
      const [created] = await tx.insert(menuModifierGroups).values({
        businessId,
        externalId: group.externalId,
        name: group.name,
        minSelect: group.minSelect,
        maxSelect: group.maxSelect,
        isActive: group.isActive,
      }).returning({ id: menuModifierGroups.id });
      groupId = created.id;
      groupIdByKey.set(group.key, groupId);
      groupKeyById.set(groupId, group.key);
      applied.modifierGroups.created++;
    }
    if (!groupIdByKey.has(group.key)) groupIdByKey.set(group.key, groupId);

    const desiredOptions = new Set<string>();
    for (const option of group.options) {
      const optionKey = `${group.key}\u0000${option.key}`;
      desiredOptions.add(option.key);
      const existing = optionsByKey.get(optionKey);
      if (existing) {
        if (existing.externalId === option.externalId && existing.name === option.name && existing.priceCents === option.pricePaise
          && existing.isVeg === option.isVeg && existing.available === option.available) {
          applied.modifierOptions.unchanged++;
        } else {
          await tx.update(menuModifierOptions).set({
            externalId: option.externalId,
            name: option.name,
            priceCents: option.pricePaise,
            isVeg: option.isVeg,
            available: option.available,
          }).where(eq(menuModifierOptions.id, existing.id));
          applied.modifierOptions.updated++;
        }
      } else {
        await tx.insert(menuModifierOptions).values({
          businessId,
          groupId,
          externalId: option.externalId,
          name: option.name,
          priceCents: option.pricePaise,
          isVeg: option.isVeg,
          available: option.available,
        });
        applied.modifierOptions.created++;
      }
    }
    for (const existing of existingOptions.filter((option) => option.groupId === groupId && option.available)) {
      if (desiredOptions.has(fromRowKey(existing.externalId, existing.id))) continue;
      await tx.update(menuModifierOptions).set({ available: false }).where(eq(menuModifierOptions.id, existing.id));
      applied.modifierOptions.disabled++;
    }
  }
  for (const current of existingGroups) {
    const key = groupKeyById.get(current.id) ?? fromRowKey(current.externalId, current.id);
    if (payload.modifierGroups.some((group) => group.key === key) || !current.isActive) continue;
    await tx.update(menuModifierGroups).set({ isActive: false, updatedAt: now }).where(eq(menuModifierGroups.id, current.id));
    applied.modifierGroups.disabled++;
  }

  const desiredKeys = new Set(payload.items.map((item) => item.key));
  for (const item of payload.items) {
    const groupIds: string[] = [];
    for (const key of item.modifierGroupKeys) {
      const groupId = groupIdByKey.get(key);
      if (!groupId) throw new ApiError(`Modifier group "${key}" was not resolved. Refresh and try again.`, 422);
      groupIds.push(groupId);
    }
    const current = itemsByKey.get(item.key);
    let itemId: string;
    const values = {
      externalId: item.externalId,
      name: item.name,
      description: item.description,
      price: item.pricePaise,
      category: item.category,
      imageUrl: item.imageUrl,
      dietary: item.dietary,
      available: item.available,
      stockQuantity: item.stockQuantity,
      archived: false,
      updatedAt: now,
    };
    const unchanged = current && current.externalId === values.externalId && current.name === values.name
      && current.description === values.description && current.price === values.price
      && current.category === values.category && current.imageUrl === values.imageUrl
      && current.dietary === values.dietary && current.available === values.available
      && current.stockQuantity === values.stockQuantity && current.archived === values.archived;
    if (current) {
      itemId = current.id;
      if (unchanged) {
        applied.items.unchanged++;
      } else {
        await tx.update(menuItems).set(values).where(eq(menuItems.id, current.id));
        applied.items.updated++;
      }
    } else {
      const [created] = await tx.insert(menuItems).values({ ...values, businessId }).returning({ id: menuItems.id });
      itemId = created.id;
      itemsByKey.set(item.key, { ...created, ...values, businessId, createdAt: now });
      applied.items.created++;
    }
    await tx.delete(menuItemModifierGroups).where(and(eq(menuItemModifierGroups.menuItemId, itemId), eq(menuItemModifierGroups.businessId, businessId)));
    for (const modifierGroupId of groupIds) {
      await tx.insert(menuItemModifierGroups).values({ menuItemId: itemId, modifierGroupId, businessId });
    }
  }

  const archivedIds = existingItems
    .filter((row) => !desiredKeys.has(fromRowKey(row.externalId, row.id)) && !row.archived)
    .map((row) => row.id);
  if (desiredKeys.size === 0) {
    await tx.update(menuItems).set({ archived: true, available: false, updatedAt: now })
      .where(and(eq(menuItems.businessId, businessId), eq(menuItems.archived, false)));
  } else if (archivedIds.length) {
    await tx.update(menuItems).set({ archived: true, available: false, updatedAt: now })
      .where(and(eq(menuItems.businessId, businessId), eq(menuItems.archived, false), inArray(menuItems.id, archivedIds)));
  }
  if (archivedIds.length) {
    const archived = new Set(archivedIds);
    const nextDayParts = business.dayParts.map((part) => ({ ...part, itemIds: part.itemIds.filter((id) => !archived.has(id)) }));
    await tx.update(businesses).set({ dayParts: nextDayParts }).where(eq(businesses.id, businessId));
    applied.items.archived = archivedIds.length;
  }

  return { revision: nextRevision, applied };
}

export async function applyMenuImport(input: {
  businessId: string;
  role: AppRole;
  userId: string;
  importId: string;
  confirmPhrase: string;
  request?: NextRequest;
}): Promise<MenuImportApplyResponse> {
  menuImportOwner(input.role);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.importId)) throw new ApiError("Invalid import id.", 400);
  if (input.confirmPhrase !== MENU_IMPORT_CONFIRM_PHRASE) throw new ApiError(`Type ${MENU_IMPORT_CONFIRM_PHRASE} to confirm the full menu replacement.`, 400);

  const [row] = await db.select().from(menuImports).where(and(eq(menuImports.id, input.importId), eq(menuImports.businessId, input.businessId))).limit(1);
  if (!row) throw new ApiError("This menu preview was not found.", 404);
  if (row.status === "applied" && row.result) return row.result;

  try {
    // Claim the preview atomically. Two owners confirming the same import, or a
    // retry racing the first request, cannot both pass this guard.
    const [claimed] = await db.update(menuImports)
      .set({ status: "applying", updatedAt: new Date() })
      .where(and(
        eq(menuImports.id, row.id),
        eq(menuImports.businessId, input.businessId),
        eq(menuImports.status, "previewed"),
        gt(menuImports.expiresAt, new Date()),
      ))
      .returning();
    if (!claimed) {
      if (row.expiresAt.getTime() <= Date.now()) throw new ApiError("This menu preview expired. Upload the CSV again.", 410, "MENU_IMPORT_EXPIRED");
      throw new ApiError("This menu preview was already used.", 409, "MENU_IMPORT_ALREADY_APPLIED");
    }

    // The preview records which authority produced its diff. Never apply a
    // Marketplace-derived payload locally (or a local payload remotely) after
    // the pairing changes between preview and confirmation.
    const link = await getMarketplaceLink(input.businessId);
    if ((row.source === "marketplace") !== Boolean(link)) {
      throw new ApiError("The Marketplace connection changed since preview. Upload the CSV again.", 409, "MENU_IMPORT_PAIRING_CHANGED");
    }
    let outcome: { revision: number; applied: MenuImportApplyResponse["applied"] };
    if (row.source === "marketplace") {
      // Marketplace re-checks expectedRevision and owns the idempotency ledger.
      // Merchant must not refuse a retry just because its cached copy moved after
      // an upstream call whose response was lost.
      const body = buildMarketplaceMenuReplacePayload(row.payload, { importId: row.id, expectedRevision: row.expectedRevision });
      let remote: unknown;
      try {
        remote = await marketplaceFetch(input.businessId, "/api/integration/merchant/menu/replace", {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "Idempotency-Key": row.id },
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        throw mapMarketplaceConflict(error);
      }
      let parsed: ReturnType<typeof parseMarketplaceMenuReplaceResponse>;
      try {
        parsed = parseMarketplaceResponse(remote, (payload) => parseMarketplaceMenuReplaceResponse(payload, row.expectedRevision));
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(error instanceof Error ? error.message : "Marketplace returned an invalid import result.", 502, "MARKETPLACE_BAD_RESPONSE");
      }
      outcome = { revision: parsed.revision, applied: parsed.applied };
    } else {
      outcome = await db.transaction((tx) => applyLocalMenu(tx, input.businessId, row.payload, row.expectedRevision));
    }

    const result: MenuImportApplyResponse = {
      importId: row.id,
      revision: outcome.revision,
      applied: outcome.applied,
      message: "Menu replaced successfully.",
    };
    await db.update(menuImports).set({
      status: "applied",
      resultRevision: outcome.revision,
      result,
      error: null,
      appliedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(menuImports.id, row.id));
    await recordAudit({
      request: input.request,
      event: "menu.import.applied",
      outcome: "success",
      userId: input.userId,
      businessId: input.businessId,
      detail: {
        importId: row.id,
        contentHash: row.contentHash,
        expectedRevision: row.expectedRevision,
        resultRevision: outcome.revision,
        source: row.source,
        itemCreate: outcome.applied.items.created,
        itemUpdate: outcome.applied.items.updated,
        itemArchive: outcome.applied.items.archived,
      },
    });
    return result;
  } catch (error) {
    // Deterministic preview errors are terminal. Network/upstream/transaction
    // failures leave the preview retryable with the same idempotency key.
    const terminal = error instanceof ApiError && [400, 409, 410].includes(error.status);
    await db.update(menuImports).set({
      status: terminal ? "failed" : "previewed",
      error: error instanceof Error ? error.message.slice(0, 500) : "import_failed",
      updatedAt: new Date(),
    }).where(eq(menuImports.id, row.id));
    await recordAudit({
      request: input.request,
      event: "menu.import.applied",
      outcome: "failure",
      userId: input.userId,
      businessId: input.businessId,
      detail: { importId: row.id, reason: error instanceof ApiError ? error.code ?? error.message : "unexpected_error" },
    });
    throw error;
  }
}

/** Called by ordinary menu CRUD so local edits invalidate a previewed full replacement. */
export async function bumpLocalMenuRevision(businessId: string) {
  await db.update(businesses).set({
    menuRevision: sql`${businesses.menuRevision} + 1`,
    updatedAt: new Date(),
  }).where(eq(businesses.id, businessId));
}

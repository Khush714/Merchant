/**
 * Pure, dependency-free core for Merchant's full menu import.
 *
 * The route layer owns auth, database access and network calls. Everything here
 * can be unit tested with plain strings and objects, and is shared by preview,
 * apply and the Marketplace bulk-replace payload builder.
 */

import type { MenuItem, MenuModifierGroup } from "@/lib/types";

export const MENU_IMPORT_LIMITS = {
  fileBytes: 5 * 1024 * 1024,
  items: 5_000,
  modifierGroups: 500,
  modifierOptions: 15_000,
  optionsPerGroup: 30,
  groupKeysPerItem: 50,
  totalRows: 20_500,
  previewTtlMs: 24 * 60 * 60 * 1000,
} as const;

export const MENU_IMPORT_CONFIRM_PHRASE = "REPLACE";

export const MENU_IMPORT_COLUMNS = [
  "recordType", "externalId", "name", "groupExternalId", "category", "description",
  "pricePaise", "dietary", "available", "stockQuantity", "imageUrl",
  "modifierGroupKeys", "groupName", "minSelect", "maxSelect", "isActive",
  "optionExternalId", "optionName", "optionPricePaise", "optionIsVeg", "optionAvailable",
] as const;

const COLUMN_SET = new Set<string>(MENU_IMPORT_COLUMNS.map((column) => column.toLowerCase()));
const EXTERNAL_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const DIETARY = new Set(["veg", "nonveg", "unspecified"]);
const RECORD_TYPES = new Set(["item", "modifiergroup", "modifieroption"]);
/** Newlines inside quoted cells are allowed; other C0 controls and DEL are not. */
const UNSAFE_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export type MenuImportIssue = {
  row: number | null;
  column: string;
  code: string;
  message: string;
};

export type MenuImportItem = {
  externalId: string;
  key: string;
  name: string;
  description: string;
  category: string;
  pricePaise: number;
  dietary: string;
  available: boolean;
  stockQuantity: number | null;
  imageUrl: string;
  modifierGroupKeys: string[];
};

export type MenuImportOption = {
  externalId: string;
  key: string;
  name: string;
  pricePaise: number;
  isVeg: boolean;
  available: boolean;
};

export type MenuImportGroup = {
  externalId: string;
  key: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  isActive: boolean;
  options: MenuImportOption[];
};

export type MenuImportPayload = {
  items: MenuImportItem[];
  modifierGroups: MenuImportGroup[];
};

export type MenuImportItemSummary = { create: number; update: number; archive: number; unchanged: number };
export type MenuImportGroupSummary = { create: number; update: number; disable: number; unchanged: number };
export type MenuImportSummary = {
  items: MenuImportItemSummary;
  modifierGroups: MenuImportGroupSummary;
  modifierOptions: MenuImportGroupSummary;
};

export type MenuImportItemAppliedCount = { created: number; updated: number; archived: number; unchanged: number };
export type MenuImportDisableAppliedCount = { created: number; updated: number; disabled: number; unchanged: number };
export type MenuImportAppliedSummary = {
  items: MenuImportItemAppliedCount;
  modifierGroups: MenuImportDisableAppliedCount;
  modifierOptions: MenuImportDisableAppliedCount;
};

export type MenuImportChange = {
  recordType: "item" | "modifierGroup" | "modifierOption";
  externalId: string;
  name: string;
  action: "create" | "update" | "archive" | "disable" | "unchanged";
  fields: string[];
  before: Record<string, unknown>;
  after: Record<string, unknown>;
};

export type MenuImportLiveState = {
  items: MenuImportItem[];
  modifierGroups: MenuImportGroup[];
};

export type MenuImportParseResult = {
  payload: MenuImportPayload;
  issues: MenuImportIssue[];
};

export type MenuImportPreview = {
  importId: string;
  contentHash: string;
  expectedRevision: number;
  expiresAt: string;
  summary: MenuImportSummary;
  issues: MenuImportIssue[];
  warnings: string[];
  changes: MenuImportChange[];
  source: "marketplace" | "local";
};

export type MenuImportApplyResponse = {
  importId: string;
  revision: number;
  applied: MenuImportAppliedSummary;
  message: string;
};

export type MarketplaceMenuReplaceResponse = {
  revision: number;
  applied: MenuImportAppliedSummary;
  items: { externalId: string; id: string; action: string }[];
  modifierGroups: { externalId: string; id: string; action: string }[];
  warnings: string[];
};

export function normalizeMenuImportKey(value: string) {
  return value.trim().toLowerCase();
}

function issue(row: number | null, column: string, code: string, message: string): MenuImportIssue {
  return { row, column, message, code };
}

function textCell(value: string | undefined, max: number) {
  return (value ?? "").trim().slice(0, max + 1);
}

function integerCell(value: string, min: number, max: number): number | null {
  if (!/^-?\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function booleanCell(value: string, fallback: boolean): boolean | null {
  if (value === "") return fallback;
  const lower = value.toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  return null;
}

function idCell(value: string): string | null {
  const trimmed = value.trim();
  return EXTERNAL_ID.test(trimmed) ? trimmed : null;
}

function urlCell(value: string): boolean {
  if (value.length > 1000) return false;
  try { return new URL(value).protocol === "https:"; } catch { return false; }
}

type CsvRow = { cells: string[]; line: number };

/** RFC 4180-style parser: quoted commas/newlines and doubled quotes are supported. */
function parseCsvRows(text: string): { rows: CsvRow[]; issues: MenuImportIssue[] } {
  const rows: CsvRow[] = [];
  const issues: MenuImportIssue[] = [];
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let field = "", cells: string[] = [], inQuotes = false, line = 1, rowLine = 1, touched = false;

  const finishRow = () => {
    cells.push(field);
    if (!(cells.length === 1 && cells[0].trim() === "")) rows.push({ cells, line: rowLine });
    field = ""; cells = []; touched = false;
  };

  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    if (inQuotes) {
      if (character === '"') {
        if (input[index + 1] === '"') { field += '"'; index++; }
        else {
          inQuotes = false;
          const next = input[index + 1];
          if (next !== undefined && next !== "," && next !== "\r" && next !== "\n") {
            issues.push(issue(line, "", "CSV_UNEXPECTED_CHARACTER_AFTER_QUOTE", "A quoted cell must end at a comma or line break."));
          }
        }
      } else if (character === "\n") {
        line++; field += character;
      } else if (character === "\r") {
        if (input[index + 1] === "\n") index++;
        line++; field += "\n";
      } else field += character;
      continue;
    }
    if (character === '"') {
      if (field === "") { inQuotes = true; touched = true; continue; }
      issues.push(issue(line, "", "CSV_UNEXPECTED_QUOTE", "A quote inside an unquoted cell must be escaped by quoting the whole cell."));
      field += character;
      touched = true;
      continue;
    }
    if (character === ",") { cells.push(field); field = ""; touched = true; continue; }
    if (character === "\r" || character === "\n") {
      if (character === "\r" && input[index + 1] === "\n") index++;
      rowLine = line;
      finishRow();
      line++;
      continue;
    }
    field += character;
    touched = true;
  }
  if (inQuotes) issues.push(issue(rowLine, "", "CSV_UNTERMINATED_QUOTE", "A quoted CSV cell is not closed."));
  if (field.length > 0 || cells.length > 0 || touched) {
    rowLine = line;
    rows.push({ cells: [...cells, field], line: rowLine });
  }
  return { rows, issues };
}

type DraftOption = MenuImportOption & { groupKey: string; groupName: string; row: number };

export function parseMenuImportCsv(text: string): MenuImportParseResult {
  const { rows, issues } = parseCsvRows(text);
  const empty = (): MenuImportParseResult => ({ payload: { items: [], modifierGroups: [] }, issues });
  if (!rows.length) {
    issues.push(issue(1, "", "CSV_EMPTY", "The CSV file is empty."));
    return empty();
  }

  const header = rows[0].cells.map((cell) => cell.trim().toLowerCase());
  const headerSet = new Set(header);
  const reportedDuplicates = new Set<string>();
  for (const name of header) {
    if (!COLUMN_SET.has(name)) issues.push(issue(rows[0].line, name, "CSV_UNKNOWN_COLUMN", `Unknown column "${name}".`));
    if (header.filter((entry) => entry === name).length > 1 && !reportedDuplicates.has(name)) {
      reportedDuplicates.add(name);
      issues.push(issue(rows[0].line, name, "CSV_DUPLICATE_COLUMN", `Duplicate column "${name}".`));
    }
  }
  for (const name of MENU_IMPORT_COLUMNS) {
    if (!headerSet.has(name.toLowerCase())) issues.push(issue(rows[0].line, name, "CSV_MISSING_COLUMN", `Missing required column "${name}".`));
  }
  if (issues.length) return empty();

  const index = new Map(header.map((name, position) => [name, position]));
  const cell = (row: CsvRow, name: string) => (row.cells[index.get(name) ?? -1] ?? "").trim();

  const items: MenuImportItem[] = [];
  const groups: MenuImportGroup[] = [];
  const draftOptions: DraftOption[] = [];
  const itemKeys = new Set<string>();
  const groupKeys = new Set<string>();
  const itemRows = new Map<MenuImportItem, number>();
  const optionKeys = new Map<string, Set<string>>();
  const optionsPerGroup = new Map<string, number>();
  const add = (row: number | null, column: string, code: string, message: string) => issues.push(issue(row, column, code, message));

  if (rows.length - 1 > MENU_IMPORT_LIMITS.totalRows) {
    add(rows[1]?.line ?? 2, "", "MENU_IMPORT_LIMIT", `A menu import can contain at most ${MENU_IMPORT_LIMITS.totalRows} rows.`);
  }

  for (const row of rows.slice(1, MENU_IMPORT_LIMITS.totalRows + 1)) {
    if (row.cells.length > MENU_IMPORT_COLUMNS.length) {
      add(row.line, "", "CSV_TOO_MANY_CELLS", "This row has more cells than the header.");
    }
    if (row.cells.some((value) => UNSAFE_CONTROL.test(value))) {
      add(row.line, "", "INVALID_CONTROL_CHARACTER", "Cells cannot contain control characters.");
    }
    const recordType = cell(row, "recordtype").toLowerCase();
    if (!RECORD_TYPES.has(recordType)) {
      add(row.line, "recordType", "CSV_INVALID_RECORD_TYPE", "recordType must be item, modifierGroup or modifierOption.");
      continue;
    }

    if (recordType === "item") {
      if (items.length >= MENU_IMPORT_LIMITS.items) {
        add(row.line, "recordType", "MENU_IMPORT_LIMIT", `At most ${MENU_IMPORT_LIMITS.items} item rows are allowed.`);
        continue;
      }
      const externalId = idCell(cell(row, "externalid"));
      if (!externalId) add(row.line, "externalId", "INVALID_EXTERNAL_ID", "Use 1–64 letters, numbers, dots, underscores, colons or hyphens.");
      const name = textCell(cell(row, "name"), 120);
      if (!name || name.length > 120) add(row.line, "name", "INVALID_NAME", "Enter an item name of up to 120 characters.");
      const categoryRaw = textCell(cell(row, "category"), 80);
      if (categoryRaw.length > 80) add(row.line, "category", "INVALID_CATEGORY", "Category must be at most 80 characters.");
      const description = textCell(cell(row, "description"), 500);
      if (description.length > 500) add(row.line, "description", "INVALID_DESCRIPTION", "Description must be at most 500 characters.");
      const pricePaise = integerCell(cell(row, "pricepaise"), 100, 10_000_000);
      if (pricePaise === null) add(row.line, "pricePaise", "INVALID_PRICE", "pricePaise must be a whole number from 100 to 10000000.");
      const dietary = textCell(cell(row, "dietary"), 20).toLowerCase() || "unspecified";
      if (!DIETARY.has(dietary)) add(row.line, "dietary", "INVALID_DIETARY", "dietary must be veg, nonveg or unspecified.");
      const available = booleanCell(cell(row, "available"), true);
      if (available === null) add(row.line, "available", "INVALID_BOOLEAN", "available must be true or false.");
      const stockRaw = cell(row, "stockquantity");
      const stockQuantity = stockRaw === "" ? null : integerCell(stockRaw, 0, 100_000);
      if (stockRaw !== "" && stockQuantity === null) add(row.line, "stockQuantity", "INVALID_STOCK", "stockQuantity must be blank or a whole number from 0 to 100000.");
      const imageUrl = textCell(cell(row, "imageurl"), 1000);
      if (imageUrl && !urlCell(imageUrl)) add(row.line, "imageUrl", "INVALID_IMAGE_URL", "imageUrl must be a valid HTTPS URL of up to 1000 characters.");
      const rawGroups = cell(row, "modifiergroupkeys").split("|").map((value) => value.trim()).filter(Boolean);
      if (rawGroups.length > MENU_IMPORT_LIMITS.groupKeysPerItem) add(row.line, "modifierGroupKeys", "MENU_IMPORT_LIMIT", `An item can use at most ${MENU_IMPORT_LIMITS.groupKeysPerItem} modifier groups.`);
      const groupKeys: string[] = [];
      const seenGroups = new Set<string>();
      for (const rawGroup of rawGroups) {
        const groupKey = idCell(rawGroup);
        if (!groupKey) { add(row.line, "modifierGroupKeys", "INVALID_EXTERNAL_ID", `Invalid modifier group key "${rawGroup}".`); continue; }
        const canonical = normalizeMenuImportKey(groupKey);
        if (seenGroups.has(canonical)) continue;
        seenGroups.add(canonical);
        groupKeys.push(canonical);
      }
      if (externalId === null || !name || name.length > 120 || pricePaise === null || available === null || stockRaw !== "" && stockQuantity === null) continue;
      const key = normalizeMenuImportKey(externalId);
      if (itemKeys.has(key)) { add(row.line, "externalId", "DUPLICATE_KEY", `Duplicate item externalId "${externalId}".`); continue; }
      itemKeys.add(key);
      const item: MenuImportItem = {
        externalId, key, name, description,
        category: categoryRaw || "Other", pricePaise, dietary, available,
        stockQuantity, imageUrl, modifierGroupKeys: groupKeys,
      };
      items.push(item);
      itemRows.set(item, row.line);
      continue;
    }

    if (recordType === "modifiergroup") {
      if (groups.length >= MENU_IMPORT_LIMITS.modifierGroups) {
        add(row.line, "recordType", "MENU_IMPORT_LIMIT", `At most ${MENU_IMPORT_LIMITS.modifierGroups} modifier group rows are allowed.`);
        continue;
      }
      const externalId = idCell(cell(row, "externalid"));
      if (!externalId) add(row.line, "externalId", "INVALID_EXTERNAL_ID", "Use 1–64 letters, numbers, dots, underscores, colons or hyphens.");
      const name = textCell(cell(row, "groupname"), 60);
      if (!name || name.length > 60) add(row.line, "groupName", "INVALID_NAME", "Enter a group name of up to 60 characters.");
      const minSelect = integerCell(cell(row, "minselect"), 0, 20);
      if (minSelect === null) add(row.line, "minSelect", "INVALID_SELECTION", "minSelect must be a whole number from 0 to 20.");
      const maxSelect = integerCell(cell(row, "maxselect"), 1, 20);
      if (maxSelect === null || minSelect !== null && maxSelect < minSelect) add(row.line, "maxSelect", "INVALID_SELECTION", "maxSelect must be from 1 to 20 and at least minSelect.");
      const isActive = booleanCell(cell(row, "isactive"), true);
      if (isActive === null) add(row.line, "isActive", "INVALID_BOOLEAN", "isActive must be true or false.");
      if (externalId === null || !name || name.length > 60 || minSelect === null || maxSelect === null || maxSelect < minSelect || isActive === null) continue;
      const key = normalizeMenuImportKey(externalId);
      if (groupKeys.has(key)) { add(row.line, "externalId", "DUPLICATE_KEY", `Duplicate modifier group externalId "${externalId}".`); continue; }
      groupKeys.add(key);
      optionsPerGroup.set(key, 0);
      groups.push({ externalId, key, name, minSelect, maxSelect, isActive, options: [] });
      continue;
    }

    const groupExternalId = idCell(cell(row, "groupexternalid"));
    if (!groupExternalId) add(row.line, "groupExternalId", "INVALID_EXTERNAL_ID", "modifierOption rows must name a valid groupExternalId.");
    const optionExternalId = idCell(cell(row, "optionexternalid"));
    if (!optionExternalId) add(row.line, "optionExternalId", "INVALID_EXTERNAL_ID", "Use 1–64 letters, numbers, dots, underscores, colons or hyphens.");
    const name = textCell(cell(row, "optionname"), 60);
    if (!name || name.length > 60) add(row.line, "optionName", "INVALID_NAME", "Enter an option name of up to 60 characters.");
    const pricePaise = integerCell(cell(row, "optionpricepaise"), 0, 1_000_000);
    if (pricePaise === null) add(row.line, "optionPricePaise", "INVALID_PRICE", "optionPricePaise must be a whole number from 0 to 1000000.");
    const isVeg = booleanCell(cell(row, "optionisveg"), true);
    if (isVeg === null) add(row.line, "optionIsVeg", "INVALID_BOOLEAN", "optionIsVeg must be true or false.");
    const available = booleanCell(cell(row, "optionavailable"), true);
    if (available === null) add(row.line, "optionAvailable", "INVALID_BOOLEAN", "optionAvailable must be true or false.");
    if (draftOptions.length >= MENU_IMPORT_LIMITS.modifierOptions) {
      add(row.line, "recordType", "MENU_IMPORT_LIMIT", `At most ${MENU_IMPORT_LIMITS.modifierOptions} modifier option rows are allowed.`);
      continue;
    }
    if (groupExternalId === null || optionExternalId === null || !name || name.length > 60 || pricePaise === null || isVeg === null || available === null) continue;
    const groupKey = normalizeMenuImportKey(groupExternalId);
    const groupOptionKeys = optionKeys.get(groupKey) ?? new Set<string>();
    const optionKey = normalizeMenuImportKey(optionExternalId);
    if (groupOptionKeys.has(optionKey)) {
      add(row.line, "optionExternalId", "DUPLICATE_KEY", `Duplicate option externalId "${optionExternalId}" in group "${groupExternalId}".`);
      continue;
    }
    groupOptionKeys.add(optionKey);
    optionKeys.set(groupKey, groupOptionKeys);
    const count = (optionsPerGroup.get(groupKey) ?? 0) + 1;
    optionsPerGroup.set(groupKey, count);
    if (count > MENU_IMPORT_LIMITS.optionsPerGroup) {
      add(row.line, "groupExternalId", "MENU_IMPORT_LIMIT", `A modifier group can have at most ${MENU_IMPORT_LIMITS.optionsPerGroup} options.`);
      continue;
    }
    draftOptions.push({ externalId: optionExternalId, key: optionKey, name, pricePaise, isVeg, available, groupKey, groupName: groupExternalId, row: row.line });
  }

  const groupMap = new Map(groups.map((group) => [group.key, group]));
  for (const draft of draftOptions) {
    const group = groupMap.get(draft.groupKey);
    if (!group) {
      add(draft.row, "groupExternalId", "UNRESOLVED_REFERENCE", `Modifier option "${draft.externalId}" refers to missing group "${draft.groupName}".`);
      continue;
    }
    group.options.push({
      externalId: draft.externalId, key: draft.key, name: draft.name,
      pricePaise: draft.pricePaise, isVeg: draft.isVeg, available: draft.available,
    });
  }
  for (const item of items) {
    item.modifierGroupKeys = item.modifierGroupKeys.map((key) => {
      const group = groupMap.get(key);
      if (!group) add(itemRows.get(item) ?? null, "modifierGroupKeys", "UNRESOLVED_REFERENCE", `Item "${item.name}" refers to missing modifier group "${key}".`);
      return group?.key ?? key;
    });
  }

  return { payload: { items, modifierGroups: groups }, issues };
}

/** Convert the existing DTOs into the same canonical shape used by the CSV parser. */
export function menuStateFromDtos(items: MenuItem[], modifierGroups: MenuModifierGroup[]): { state: MenuImportLiveState; warnings: string[] } {
  const warnings: string[] = [];
  let itemFallback = 0, groupFallback = 0, optionFallback = 0;
  const groupByOldId = new Map(modifierGroups.map((group) => [group.id, group]));

  const groups = modifierGroups.map((group) => {
    if (!group.externalId) groupFallback++;
    const externalId = (group.externalId || group.id).trim();
    return {
      externalId,
      key: normalizeMenuImportKey(externalId),
      name: group.name,
      minSelect: group.minSelect,
      maxSelect: group.maxSelect,
      isActive: group.isActive,
      options: group.options.map((option) => {
        if (!option.externalId) optionFallback++;
        const optionId = (option.externalId || option.id).trim();
        return {
          externalId: optionId,
          key: normalizeMenuImportKey(optionId),
          name: option.name,
          pricePaise: option.priceCents,
          isVeg: option.isVeg,
          available: option.available,
        };
      }),
    };
  });

  const liveItems = items.filter((item) => !item.archived).map((item) => {
    if (!item.externalId) itemFallback++;
    const externalId = (item.externalId || item.id).trim();
    const modifierGroupKeys = item.modifierGroupIds.map((id) => {
      const group = groupByOldId.get(id);
      return group ? normalizeMenuImportKey(group.externalId || group.id) : normalizeMenuImportKey(id);
    }).filter(Boolean);
    return {
      externalId,
      key: normalizeMenuImportKey(externalId),
      name: item.name,
      description: item.description,
      category: item.category,
      pricePaise: item.price,
      dietary: item.dietary,
      available: item.available,
      stockQuantity: item.stockQuantity ?? null,
      imageUrl: item.imageUrl,
      modifierGroupKeys,
    };
  });

  if (itemFallback) warnings.push(`${itemFallback} current menu item(s) have no stable externalId; their current ids were used. Include those ids in the CSV to keep them, or expect them to be archived.`);
  if (groupFallback) warnings.push(`${groupFallback} current modifier group(s) have no stable externalId; their current ids were used.`);
  if (optionFallback) warnings.push(`${optionFallback} current modifier option(s) have no stable externalId; their current ids were used.`);
  return { state: { items: liveItems, modifierGroups: groups }, warnings };
}

function changedFields(before: Record<string, unknown>, after: Record<string, unknown>) {
  return Object.keys(after).filter((field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]));
}

function itemValues(item: MenuImportItem) {
  return {
    name: item.name,
    description: item.description,
    category: item.category,
    pricePaise: item.pricePaise,
    dietary: item.dietary,
    available: item.available,
    stockQuantity: item.stockQuantity,
    imageUrl: item.imageUrl,
    modifierGroupKeys: [...item.modifierGroupKeys].sort(),
  };
}

function groupValues(group: MenuImportGroup) {
  return { name: group.name, minSelect: group.minSelect, maxSelect: group.maxSelect, isActive: group.isActive };
}

function optionValues(option: MenuImportOption) {
  return { name: option.name, pricePaise: option.pricePaise, isVeg: option.isVeg, available: option.available };
}

export function diffMenuImport(desired: MenuImportPayload, live: MenuImportLiveState): { summary: MenuImportSummary; changes: MenuImportChange[] } {
  const summary: MenuImportSummary = {
    items: { create: 0, update: 0, archive: 0, unchanged: 0 },
    modifierGroups: { create: 0, update: 0, disable: 0, unchanged: 0 },
    modifierOptions: { create: 0, update: 0, disable: 0, unchanged: 0 },
  };
  const changes: MenuImportChange[] = [];
  const push = (change: MenuImportChange) => changes.push(change);
  const groupMap = new Map(live.modifierGroups.map((group) => [group.key, group]));
  const liveItems = new Map(live.items.map((item) => [item.key, item]));

  const desiredItems = new Map(desired.items.map((item) => [item.key, item]));
  for (const item of desired.items) {
    const current = liveItems.get(item.key);
    if (!current) {
      summary.items.create++;
      push({ recordType: "item", externalId: item.externalId, name: item.name, action: "create", fields: [], before: {}, after: itemValues(item) });
      continue;
    }
    const before = itemValues(current), after = itemValues(item), fields = changedFields(before, after);
    if (!fields.length) {
      summary.items.unchanged++;
      push({ recordType: "item", externalId: item.externalId, name: item.name, action: "unchanged", fields, before, after });
    } else {
      summary.items.update++;
      push({ recordType: "item", externalId: item.externalId, name: item.name, action: "update", fields, before, after });
    }
  }
  for (const current of live.items) {
    if (desiredItems.has(current.key)) continue;
    summary.items.archive++;
    push({
      recordType: "item", externalId: current.externalId, name: current.name, action: "archive",
      fields: ["archived", "available"],
      before: { archived: false, available: current.available },
      after: { archived: true, available: false },
    });
  }

  const desiredGroups = new Map(desired.modifierGroups.map((group) => [group.key, group]));
  for (const group of desired.modifierGroups) {
    const current = groupMap.get(group.key);
    if (!current) {
      summary.modifierGroups.create++;
      push({ recordType: "modifierGroup", externalId: group.externalId, name: group.name, action: "create", fields: [], before: {}, after: groupValues(group) });
    } else {
      const before = groupValues(current), after = groupValues(group), fields = changedFields(before, after);
      summary.modifierGroups[fields.length ? "update" : "unchanged"]++;
      push({ recordType: "modifierGroup", externalId: group.externalId, name: group.name, action: fields.length ? "update" : "unchanged", fields, before, after });
    }
    const currentOptions = new Map(current?.options.map((option) => [option.key, option]) ?? []);
    const desiredOptions = new Map(group.options.map((option) => [option.key, option]));
    for (const option of group.options) {
      const existing = currentOptions.get(option.key);
      if (!existing) {
        summary.modifierOptions.create++;
        push({ recordType: "modifierOption", externalId: `${group.externalId}/${option.externalId}`, name: option.name, action: "create", fields: [], before: {}, after: optionValues(option) });
        continue;
      }
      const before = optionValues(existing), after = optionValues(option), fields = changedFields(before, after);
      summary.modifierOptions[fields.length ? "update" : "unchanged"]++;
      push({ recordType: "modifierOption", externalId: `${group.externalId}/${option.externalId}`, name: option.name, action: fields.length ? "update" : "unchanged", fields, before, after });
    }
    for (const existing of currentOptions.values()) {
      if (desiredOptions.has(existing.key) || !existing.available) continue;
      summary.modifierOptions.disable++;
      push({
        recordType: "modifierOption", externalId: `${current?.externalId ?? group.externalId}/${existing.externalId}`, name: existing.name, action: "disable",
        fields: ["available"], before: { available: true }, after: { available: false },
      });
    }
  }
  for (const current of live.modifierGroups) {
    if (desiredGroups.has(current.key) || !current.isActive) continue;
    summary.modifierGroups.disable++;
    push({
      recordType: "modifierGroup", externalId: current.externalId, name: current.name, action: "disable",
      fields: ["isActive"], before: { isActive: true }, after: { isActive: false },
    });
  }

  return { summary, changes };
}

function assertCount(value: unknown, label: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error(`${label} is invalid.`);
  return value;
}

function appliedCount(value: unknown, label: string, removable: "archived" | "disabled") {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  const row = value as Record<string, unknown>;
  return {
    created: assertCount(row.created, `${label}.created`),
    updated: assertCount(row.updated, `${label}.updated`),
    [removable]: assertCount(row[removable], `${label}.${removable}`),
    unchanged: assertCount(row.unchanged, `${label}.unchanged`),
  };
}

export function buildMarketplaceMenuReplacePayload(payload: MenuImportPayload, input: { importId: string; expectedRevision: number }) {
  return {
    importId: input.importId,
    expectedRevision: input.expectedRevision,
    mode: "replace" as const,
    items: payload.items.map((item) => ({
      externalId: item.externalId,
      name: item.name,
      category: item.category,
      description: item.description,
      price: item.pricePaise,
      dietary: item.dietary,
      available: item.available,
      stockQuantity: item.stockQuantity,
      imageUrl: item.imageUrl,
      modifierGroupKeys: [...item.modifierGroupKeys],
    })),
    modifierGroups: payload.modifierGroups.map((group) => ({
      externalId: group.externalId,
      name: group.name,
      minSelect: group.minSelect,
      maxSelect: group.maxSelect,
      isActive: group.isActive,
      options: group.options.map((option) => ({
        externalId: option.externalId,
        name: option.name,
        priceCents: option.pricePaise,
        isVeg: option.isVeg,
        available: option.available,
      })),
    })),
  };
}

export function parseMarketplaceMenuReplaceResponse(payload: unknown, expectedRevision?: number): MarketplaceMenuReplaceResponse {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Marketplace menu replace response must be an object.");
  const root = payload as Record<string, unknown>;
  const revision = root.revision;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) throw new Error("Marketplace menu replace revision is invalid.");
  if (expectedRevision !== undefined && revision <= expectedRevision) {
    throw new Error(`Marketplace menu replace revision did not advance from ${expectedRevision}.`);
  }
  const applied = root.applied;
  if (!applied || typeof applied !== "object" || Array.isArray(applied)) throw new Error("Marketplace menu replace counts must be an object.");
  const counts = applied as Record<string, unknown>;
  const readRow = (value: unknown, label: string) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} is invalid.`);
    const row = value as Record<string, unknown>;
    if (typeof row.externalId !== "string" || typeof row.id !== "string" || typeof row.action !== "string") throw new Error(`${label} is invalid.`);
    return { externalId: row.externalId, id: row.id, action: row.action };
  };
  const warnings = (root.warnings ?? []);
  if (!Array.isArray(warnings) || warnings.some((value) => typeof value !== "string")) throw new Error("Marketplace menu replace warnings are invalid.");
  return {
    revision,
    applied: {
      items: appliedCount(counts.items, "Marketplace item counts", "archived") as MenuImportItemAppliedCount,
      modifierGroups: appliedCount(counts.modifierGroups, "Marketplace modifier group counts", "disabled") as MenuImportDisableAppliedCount,
      modifierOptions: appliedCount(counts.modifierOptions, "Marketplace modifier option counts", "disabled") as MenuImportDisableAppliedCount,
    },
    items: Array.isArray(root.items) ? root.items.map((value, index) => readRow(value, `Marketplace item result ${index + 1}`)) : [],
    modifierGroups: Array.isArray(root.modifierGroups) ? root.modifierGroups.map((value, index) => readRow(value, `Marketplace modifier group result ${index + 1}`)) : [],
    warnings: warnings as string[],
  };
}

export function parseRemoteMenuRevision(payload: unknown): number {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Marketplace menu response must be an object.");
  const root = payload as Record<string, unknown>;
  const raw = root.revision ?? root.menuRevision ?? root.menu_revision;
  if (raw === undefined || raw === null) throw new Error("Marketplace menu revision is missing; paired imports need a revision guard.");
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw)) return Number(raw);
  throw new Error("Marketplace menu revision is invalid.");
}

export function menuImportTemplate() {
  const example = [
    ["item", "ITEM-001", "Masala Dosa", "", "Main", "Crisp dosa with potato filling", "18000", "veg", "true", "", "https://example.com/dosa.jpg", "SIZE", "", "", "", "", "", "", "", "", ""],
    ["item", "ITEM-002", "Chicken Biryani", "", "Main", "Hyderabadi style", "26000", "nonveg", "true", "25", "", "SPICE", "", "", "", "", "", "", "", "", ""],
    ["modifierGroup", "SIZE", "Size", "", "", "", "", "", "", "", "", "", "Size", "1", "1", "true", "", "", "", "", ""],
    ["modifierOption", "SIZE-M", "Medium", "SIZE", "", "", "", "", "", "", "", "", "", "", "", "", "SIZE-M", "Medium", "0", "true", "true"],
    ["modifierGroup", "SPICE", "Spice level", "", "", "", "", "", "", "", "", "", "Spice level", "0", "1", "true", "", "", "", "", ""],
    ["modifierOption", "SPICE-MILD", "Mild", "SPICE", "", "", "", "", "", "", "", "", "", "", "", "", "SPICE-MILD", "Mild", "0", "true", "true"],
  ];
  return `\uFEFF${MENU_IMPORT_COLUMNS.join(",")}\r\n${example.map((row) => row.join(",")).join("\r\n")}\r\n`;
}

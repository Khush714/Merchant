import assert from "node:assert/strict";
import {
  MENU_IMPORT_COLUMNS,
  buildMarketplaceMenuReplacePayload,
  diffMenuImport,
  menuImportTemplate,
  menuStateFromDtos,
  normalizeMenuImportKey,
  parseMarketplaceMenuReplaceResponse,
  parseMenuImportCsv,
  parseRemoteMenuRevision,
} from "../src/lib/menu-import-core.ts";
import { parseRemoteMenuItems, parseRemoteMenuModifierGroups } from "../src/lib/marketplace-payload.ts";

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function document(columns, rows) {
  return [columns.map(csvCell).join(","), ...rows.map((row) => {
    const values = new Map(Object.entries(row).map(([column, value]) => [column.toLowerCase(), value]));
    return columns.map((column) => csvCell(values.get(column.toLowerCase()) ?? "")).join(",");
  })].join("\r\n") + "\r\n";
}

const csv = (...rows) => document(MENU_IMPORT_COLUMNS, rows);

const template = parseMenuImportCsv(menuImportTemplate());
assert.deepEqual(template.issues, [], `template issues: ${JSON.stringify(template.issues)}`);
assert.equal(template.payload.items.length, 2);
assert.equal(template.payload.modifierGroups.length, 2);
assert.equal(template.payload.modifierGroups[0].options.length, 1);
assert.deepEqual(template.payload.items[1].modifierGroupKeys, ["spice"]);

const quoted = parseMenuImportCsv(csv({
  recordType: "item",
  externalId: "ITEM-1",
  name: "Dosa, special",
  description: 'Crisp "dosa"\nwith chutney',
  pricePaise: "18000",
}));
assert.deepEqual(quoted.issues, []);
assert.equal(quoted.payload.items[0].name, "Dosa, special");
assert.equal(quoted.payload.items[0].description, 'Crisp "dosa"\nwith chutney');

const reversedColumns = [...MENU_IMPORT_COLUMNS].reverse();
const reordered = parseMenuImportCsv(document(reversedColumns.map((name) => name.toUpperCase()), [{
  recordType: "item", externalId: "ITEM-2", name: "Biryani", pricePaise: "26000", dietary: "NONVEG", available: "FALSE",
}]));
assert.deepEqual(reordered.issues, []);
assert.equal(reordered.payload.items[0].dietary, "nonveg");
assert.equal(reordered.payload.items[0].available, false);

const invalid = parseMenuImportCsv(csv(
  {
    recordType: "item", externalId: "BAD ID", name: "", category: "x".repeat(81), pricePaise: "99",
    dietary: "halal", available: "maybe", stockQuantity: "-1", imageUrl: "http://example.com/x", modifierGroupKeys: "MISSING",
  },
  { recordType: "item", externalId: "REF", name: "Ref", pricePaise: "10000", modifierGroupKeys: "MISSING" },
  { recordType: "item", externalId: "dup", name: "One", pricePaise: "10000" },
  { recordType: "item", externalId: "DUP", name: "Two", pricePaise: "10000" },
));
const codes = new Set(invalid.issues.map((issue) => issue.code));
for (const code of [
  "INVALID_EXTERNAL_ID", "INVALID_NAME", "INVALID_CATEGORY", "INVALID_PRICE", "INVALID_DIETARY",
  "INVALID_BOOLEAN", "INVALID_STOCK", "INVALID_IMAGE_URL", "UNRESOLVED_REFERENCE", "DUPLICATE_KEY",
]) {
  assert.ok(codes.has(code), `expected ${code}, got ${[...codes].join(", ")}`);
}
assert.ok(invalid.issues.every((issue) => "row" in issue && "column" in issue && "message" in issue));

const missingColumns = parseMenuImportCsv("recordType,externalId\r\nitem,X\r\n");
assert.ok(missingColumns.issues.some((issue) => issue.code === "CSV_MISSING_COLUMN"));
const unknownColumn = parseMenuImportCsv([
  MENU_IMPORT_COLUMNS.join(",") + ",surprise",
  ["item", "X", ...Array(MENU_IMPORT_COLUMNS.length - 2).fill("")].join(","),
].join("\r\n"));
assert.ok(unknownColumn.issues.some((issue) => issue.code === "CSV_UNKNOWN_COLUMN"));

const tooManyOptions = parseMenuImportCsv(csv(
  { recordType: "modifierGroup", externalId: "SIZE", groupName: "Size", minSelect: "0", maxSelect: "1" },
  ...Array.from({ length: 31 }, (_, index) => ({
    recordType: "modifierOption", groupExternalId: "SIZE", optionExternalId: `O${index}`,
    optionName: `Option ${index}`, optionPricePaise: "0",
  })),
));
assert.ok(tooManyOptions.issues.some((issue) => issue.code === "MENU_IMPORT_LIMIT" && issue.column === "groupExternalId"));

const desired = parseMenuImportCsv(csv(
  {
    recordType: "item", externalId: "KEEP", name: "Keep", category: "Main", description: "Same",
    pricePaise: "10000", dietary: "veg", available: "true", imageUrl: "https://example.com/keep.jpg", modifierGroupKeys: "SIZE",
  },
  {
    recordType: "item", externalId: "UPDATE", name: "New name", category: "Main", description: "New",
    pricePaise: "25000", dietary: "nonveg", available: "false",
  },
  { recordType: "item", externalId: "NEW", name: "Fresh", pricePaise: "15000" },
  { recordType: "modifierGroup", externalId: "SIZE", groupName: "Size", minSelect: "1", maxSelect: "1" },
  {
    recordType: "modifierOption", groupExternalId: "SIZE", optionExternalId: "M", optionName: "Medium",
    optionPricePaise: "0", optionIsVeg: "true", optionAvailable: "true",
  },
)).payload;

const baseItem = {
  name: "Keep", description: "Same", category: "Main", pricePaise: 10_000, dietary: "veg",
  available: true, stockQuantity: null, imageUrl: "https://example.com/keep.jpg", modifierGroupKeys: ["size"],
};
const live = {
  items: [
    { externalId: "KEEP", key: normalizeMenuImportKey("KEEP"), ...baseItem },
    { externalId: "UPDATE", key: normalizeMenuImportKey("UPDATE"), ...baseItem, name: "Old name", description: "Old", pricePaise: 20_000, dietary: "veg", available: true, imageUrl: "", modifierGroupKeys: [] },
    { externalId: "REMOVE", key: normalizeMenuImportKey("REMOVE"), ...baseItem, name: "Gone" },
  ],
  modifierGroups: [
    {
      externalId: "SIZE", key: normalizeMenuImportKey("SIZE"), name: "Size", minSelect: 1, maxSelect: 1, isActive: true,
      options: [
        { externalId: "M", key: "m", name: "Medium", pricePaise: 0, isVeg: true, available: true },
        { externalId: "L", key: "l", name: "Large", pricePaise: 3_000, isVeg: true, available: true },
      ],
    },
    { externalId: "OLD", key: normalizeMenuImportKey("OLD"), name: "Old group", minSelect: 0, maxSelect: 1, isActive: true, options: [] },
  ],
};

const diff = diffMenuImport(desired, live);
assert.deepEqual(diff.summary.items, { create: 1, update: 1, archive: 1, unchanged: 1 });
assert.deepEqual(diff.summary.modifierGroups, { create: 0, update: 0, disable: 1, unchanged: 1 });
assert.deepEqual(diff.summary.modifierOptions, { create: 0, update: 0, disable: 1, unchanged: 1 });
assert.equal(diff.changes.find((change) => change.externalId === "REMOVE")?.action, "archive");
assert.equal(diff.changes.find((change) => change.externalId === "OLD")?.action, "disable");
assert.deepEqual(diff.changes.find((change) => change.externalId === "UPDATE")?.fields.sort(), ["available", "description", "dietary", "name", "pricePaise"]);

const legacy = menuStateFromDtos([{
  id: "legacy-item", businessId: "biz", name: "Legacy", description: "", price: 10_000, category: "Main",
  imageUrl: "", dietary: "veg", available: true, archived: false, stockQuantity: null, modifierGroupIds: ["legacy-group"],
}], [{
  id: "legacy-group", name: "Size", minSelect: 1, maxSelect: 1, isActive: true, posSynced: false,
  options: [{ id: "legacy-option", name: "Medium", priceCents: 0, isVeg: true, available: true, posSynced: false }],
}]);
assert.match(legacy.warnings.join(" "), /no stable externalId/);
assert.equal(legacy.state.items[0].key, "legacy-item");
assert.deepEqual(legacy.state.items[0].modifierGroupKeys, ["legacy-group"]);
assert.equal(legacy.state.modifierGroups[0].options[0].externalId, "legacy-option");

const request = buildMarketplaceMenuReplacePayload(desired, { importId: "import-1", expectedRevision: 41 });
assert.equal(request.importId, "import-1");
assert.equal(request.expectedRevision, 41);
assert.equal(request.mode, "replace");
assert.equal(request.items[0].price, 10_000);
assert.equal("pricePaise" in request.items[0], false);
assert.deepEqual(request.modifierGroups[0].options[0], {
  externalId: "M", name: "Medium", priceCents: 0, isVeg: true, available: true,
});

const applied = {
  revision: 42,
  applied: {
    items: { created: 1, updated: 2, archived: 3, unchanged: 4 },
    modifierGroups: { created: 1, updated: 0, disabled: 1, unchanged: 0 },
    modifierOptions: { created: 1, updated: 0, disabled: 1, unchanged: 0 },
  },
  items: [{ externalId: "NEW", id: "123", action: "created" }],
  modifierGroups: [{ externalId: "SIZE", id: "9", action: "updated" }],
  warnings: [],
};
assert.equal(parseMarketplaceMenuReplaceResponse(applied, 41).revision, 42);
assert.throws(() => parseMarketplaceMenuReplaceResponse({ ...applied, revision: -1 }), /revision/);
assert.throws(() => parseMarketplaceMenuReplaceResponse(applied, 42), /did not advance/);
assert.throws(() => parseMarketplaceMenuReplaceResponse({
  ...applied,
  applied: { ...applied.applied, items: { created: 1, updated: 2, unchanged: 4 } },
}), /archived/);
assert.throws(() => parseMarketplaceMenuReplaceResponse({ ...applied, items: [null] }), /item result/);

assert.equal(parseRemoteMenuRevision({ menuRevision: "7" }), 7);
assert.equal(parseRemoteMenuRevision({ revision: 0 }), 0);
assert.throws(() => parseRemoteMenuRevision({}), /missing/);
assert.throws(() => parseRemoteMenuRevision({ revision: "recent" }), /revision/);

const remoteItem = parseRemoteMenuItems({ items: [{
  id: "42", businessId: "biz", externalId: "ITEM-1", name: "Bowl", description: "", price: 30_000,
  category: "Mains", imageUrl: "", dietary: "veg", available: true, archived: false,
  stockQuantity: null, modifierGroupIds: [], posSynced: false,
}] }, "biz", 5_000)[0];
assert.equal(remoteItem.externalId, "ITEM-1");
const remoteGroup = parseRemoteMenuModifierGroups({ modifierGroups: [{
  id: 7, externalId: "SIZE", name: "Size", minSelect: 1, maxSelect: 1, isActive: true, posSynced: false,
  options: [{ id: 70, externalId: "M", name: "Medium", priceCents: 0, isVeg: true, available: true, posSynced: false }],
}] }, 500)[0];
assert.equal(remoteGroup.externalId, "SIZE");
assert.equal(remoteGroup.options[0].externalId, "M");

console.log("PASS: menu import CSV parsing, diff, Marketplace payload and stable ids");

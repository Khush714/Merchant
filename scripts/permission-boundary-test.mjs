/**
 * Exhaustive role/permission invariants plus a static audit of the authorization guards on the
 * money- and staff-critical routes. The existing role test only samples a handful of permissions.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ALL_PERMISSIONS, ROLE_LABELS, ROLE_PERMISSIONS, STAFF_ROLES,
  can, isStaffRole, permissionsFor,
} from "../src/lib/roles.ts";

const source = (relative) => readFileSync(new URL(`../src/app/api/${relative}`, import.meta.url), "utf8");
// --- Permission model -------------------------------------------------------------------------
assert.equal(new Set(ALL_PERMISSIONS).size, ALL_PERMISSIONS.length, "permissions must be unique");
assert.ok(ALL_PERMISSIONS.every((permission) => typeof permission === "string" && /^[a-z]+\.[a-z]+$/.test(permission)));
assert.deepEqual(Object.keys(ROLE_PERMISSIONS), [...STAFF_ROLES], "every staff role needs an explicit matrix");
assert.deepEqual(Object.keys(ROLE_LABELS), ["owner", ...STAFF_ROLES]);

for (const permission of ALL_PERMISSIONS) {
  assert.equal(can("owner", permission), true, `owner must be allowed ${permission}`);
}
for (const role of STAFF_ROLES) {
  assert.deepEqual(permissionsFor(role), ROLE_PERMISSIONS[role]);
  assert.ok(ROLE_PERMISSIONS[role].every((permission) => ALL_PERMISSIONS.includes(permission)), `${role} has an unknown permission`);
  for (const denied of ["payments.refund", "payments.write", "finance.write", "staff.write", "integration.write"]) {
    assert.equal(can(role, denied), false, `${role} must not be allowed ${denied}`);
  }
}

// Managers run the outlet; kitchen and server stay inside their lane.
for (const allowed of ["menu.write", "offers.write", "settings.write", "settlements.read", "payments.read", "compliance.read"]) {
  assert.equal(can("manager", allowed), true, `manager needs ${allowed}`);
}
for (const denied of ["compliance.write", "finance.write"]) assert.equal(can("manager", denied), false);
assert.deepEqual([...ROLE_PERMISSIONS.kitchen].sort(), ["orders.pause", "orders.read", "orders.write", "overview.read"].sort());
assert.equal(can("server", "menu.availability"), true);
assert.equal(can("server", "menu.write"), false);
assert.equal(can("server", "feedback.write"), true);
assert.equal(can("server", "offers.read"), false);
for (const role of ["owner", ...STAFF_ROLES]) assert.equal(can(role, "orders.pause"), true, "any active role can pause the line");

for (const role of STAFF_ROLES) assert.equal(isStaffRole(role), true);
for (const invalid of ["owner", "Owner", "", "manager ", null, undefined, 1, {}]) {
  assert.equal(isStaffRole(invalid), false, `isStaffRole must reject ${String(invalid)}`);
}

// --- Static guard audit -----------------------------------------------------------------------
function functionBody(file, method) {
  const text = source(file);
  const start = text.indexOf(`export async function ${method}(`);
  assert.notEqual(start, -1, `${file} must export ${method}`);
  const remainder = text.slice(start + 1);
  const next = [...remainder.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\(/g)][0];
  return next ? remainder.slice(0, next.index) : remainder;
}

const guardedEndpoints = [
  ["merchant/payments/checkout/route.ts", { POST: "payments.write" }],
  ["merchant/payments/verify/route.ts", { POST: "payments.write" }],
  ["merchant/payments/[id]/confirm/route.ts", { POST: "payments.write" }],
  ["merchant/refunds/route.ts", { GET: "payments.read", POST: "payments.refund" }],
  ["merchant/refunds/[id]/review/route.ts", { POST: "payments.refund" }],
  ["merchant/refunds/[id]/settle/route.ts", { POST: "payments.refund" }],
  ["merchant/payouts/route.ts", { GET: "settlements.read", POST: "finance.write" }],
  ["merchant/payouts/sync/route.ts", { POST: "finance.write" }],
  ["merchant/payout-automation/route.ts", { GET: "settlements.read" }],
  ["merchant/payout-automation/settings/route.ts", { POST: "finance.write" }],
  ["merchant/payout-automation/batches/route.ts", { POST: "finance.write" }],
  ["merchant/payout-automation/batches/[reference]/approve/route.ts", { POST: "finance.write" }],
  ["merchant/statements/route.ts", { GET: "settlements.read", POST: "finance.write" }],
  ["merchant/fees/route.ts", { GET: "settlements.read", POST: "finance.write" }],
  ["merchant/reconciliation/route.ts", { GET: "settlements.read", POST: "finance.write" }],
  ["merchant/reconciliation/[id]/resolve/route.ts", { POST: "finance.write" }],
  ["merchant/staff/route.ts", { GET: "staff.write", POST: "staff.write", PATCH: "staff.write", DELETE: "staff.write" }],
  ["merchant/business/route.ts", { PATCH: "settings.write" }],
  ["merchant/marketplace-link/route.ts", { POST: "integration.write", DELETE: "integration.write" }],
  ["merchant/compliance/documents/route.ts", { GET: "compliance.read", POST: "compliance.write" }],
  ["merchant/compliance/documents/[id]/route.ts", { GET: "compliance.read", DELETE: "compliance.write" }],
  ["merchant/offers/route.ts", { POST: "offers.write", PATCH: "offers.write", DELETE: "offers.write" }],
  ["merchant/menu/route.ts", { POST: "menu.write" }],
  ["merchant/orders/pause/route.ts", { POST: "orders.pause" }],
  ["merchant/workspace/route.ts", { GET: "overview.read" }],
  ["merchant/events/route.ts", { GET: "orders.read" }],
];
for (const [file, expected] of guardedEndpoints) {
  for (const [method, permission] of Object.entries(expected)) {
    const body = functionBody(file, method);
    assert.ok(
      body.includes(`requireBusiness("${permission}")`),
      `${file} ${method} must require "${permission}"`,
    );
  }
}

// Every merchant route handler must resolve an authenticated context (the marketplace-link GET is
// intentionally unscoped: it only returns link state for the active outlet).
function routeFiles(directory) {
  const result = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) result.push(...routeFiles(path));
    else if (entry.name === "route.ts") result.push(path);
  }
  return result;
}
const merchantRoot = fileURLToPath(new URL("../src/app/api/merchant", import.meta.url));
for (const file of routeFiles(merchantRoot)) {
  const text = readFileSync(file, "utf8");
  assert.match(text, /requireBusiness\(|requireUser\(/, `${file} has no authorization guard`);
}
for (const file of ["admin/approval/route.ts", "admin/owner/route.ts"]) {
  assert.match(source(file), /requireAdmin\(request,/, `${file} must use the shared admin token check`);
}

console.log("permission-boundary: role matrix and route authorization guards OK");

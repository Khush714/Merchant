import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EXPECTED_SCHEMA_VERSION } from "../src/lib/schema-version.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// Each paired migration records the version it introduced; readiness requires the latest.
const migrations = [
  ["../drizzle/0026_loyalty.sql", "../supabase/migrations/20261203000000_loyalty.sql", "2026-12-03"],
  ["../drizzle/0026_referral_engine.sql", "../supabase/migrations/20261203000000_referral_engine.sql", "2026-12-03"],
  ["../drizzle/0027_marketplace_customer_auth.sql", "../supabase/migrations/20261204000000_marketplace_customer_auth.sql", "2026-12-04"],
  ["../drizzle/0028_savour_rider_delivery.sql", "../supabase/migrations/20261204100000_savour_rider_delivery.sql", "2026-12-04-rider"],
];
for (const [drizzlePath, supabasePath, version] of migrations) {
  const insert = `('${version}')`;
  assert.ok(read(drizzlePath).includes(insert), `${drizzlePath} must record ${version}`);
  assert.ok(read(supabasePath).includes(insert), `${supabasePath} must record ${version}`);
}
assert.equal(EXPECTED_SCHEMA_VERSION, "2026-12-04-rider", "readiness must require the newest paired migration");

const readiness = read("../src/app/api/health/ready/route.ts");
assert.ok(readiness.includes("EXPECTED_SCHEMA_VERSION"), "readiness must check the shared expected schema version");
assert.ok(readiness.includes("schema,"), "readiness must expose a schema boolean");

console.log("PASS: schema status version matches both migration paths and readiness");

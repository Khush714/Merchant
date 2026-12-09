import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import pg from "pg";

const { Client } = pg;

/**
 * CI/local semantic migration parity check. It builds two disposable databases,
 * applies each checked-in migration history end to end, and compares the final
 * catalog shape. This complements the credential-free textual footprint check.
 */
const databaseUrl = process.env.DATABASE_URL ?? "";
if (!databaseUrl) throw new Error("The semantic migration check requires DATABASE_URL.");
const target = new URL(databaseUrl);
if (!["127.0.0.1", "localhost", "::1"].includes(target.hostname)) {
  throw new Error("Refusing to create disposable databases on a non-local DATABASE_URL.");
}
const adminConfig = { connectionString: databaseUrl, database: "postgres" };

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const drizzleDir = join(root, "drizzle");
const supabaseDir = join(root, "supabase/migrations");
const suffix = randomBytes(5).toString("hex");
const names = {
  drizzle: `savour_parity_drizzle_${suffix}`,
  supabase: `savour_parity_supabase_${suffix}`,
};

function databaseUrlFor(name) {
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  return url.toString();
}
async function withClient(config, run) {
  const client = new Client(config);
  await client.connect();
  try { return await run(client); }
  finally { await client.end().catch(() => {}); }
}
async function applyMigrations(url, files) {
  await withClient({ connectionString: url }, async (client) => {
    for (const file of files) await client.query(readFileSync(file, "utf8"));
  });
}
async function snapshot(url) {
  return withClient({ connectionString: url }, async (client) => {
    const queries = {
      columns: `select table_name, column_name, data_type, is_nullable, coalesce(column_default, '') as column_default
        from information_schema.columns where table_schema = 'public' order by 1, 2, 3, 4, 5`,
      indexes: `select schemaname, tablename, indexname, indexdef
        from pg_indexes where schemaname = 'public' order by 1, 2, 3, 4`,
      constraints: `select n.nspname, c.relname, con.conname, pg_get_constraintdef(con.oid) as definition
        from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' order by 1, 2, 3, 4`,
      rls: `select tablename, rowsecurity::text as row_security from pg_tables where schemaname = 'public' order by 1, 2`,
      grants: `select table_name, grantee, privilege_type
        from information_schema.role_table_grants where table_schema = 'public' order by 1, 2, 3`,
      triggers: `select event_object_table, trigger_name, action_timing, event_manipulation, action_statement
        from information_schema.triggers where trigger_schema = 'public' order by 1, 2, 3, 4, 5`,
    };
    const result = {};
    for (const [key, query] of Object.entries(queries)) {
      const response = await client.query(query);
      result[key] = response.rows;
    }
    return result;
  });
}
async function dropDatabase(name) {
  await withClient(adminConfig, async (client) => {
    // Names are generated above; this never accepts caller input.
    await client.query(`DROP DATABASE IF EXISTS ${name}`);
  });
}

for (const name of Object.values(names)) await dropDatabase(name);
let snapshots;
try {
  await withClient(adminConfig, async (client) => {
    for (const name of Object.values(names)) await client.query(`CREATE DATABASE ${name}`);
  });
  const journal = JSON.parse(readFileSync(join(drizzleDir, "meta/_journal.json"), "utf8"));
  const drizzleFiles = journal.entries.map((entry) => join(drizzleDir, `${entry.tag}.sql`));
  const supabaseFiles = readdirSync(supabaseDir).filter((file) => file.endsWith(".sql")).sort()
    .map((file) => join(supabaseDir, file));
  await applyMigrations(databaseUrlFor(names.drizzle), drizzleFiles);
  await applyMigrations(databaseUrlFor(names.supabase), supabaseFiles);
  snapshots = {
    drizzle: await snapshot(databaseUrlFor(names.drizzle)),
    supabase: await snapshot(databaseUrlFor(names.supabase)),
  };
} finally {
  for (const name of Object.values(names)) {
    try { await dropDatabase(name); }
    catch { /* Best-effort cleanup; a failed run still reports the real assertion. */ }
  }
}

// Drizzle generates long FK names while the hand-written Supabase migrations
// rely on PostgreSQL defaults. Those names are not part of the schema contract;
// the enforced definition is. Keep names out of the comparison so a real
// difference in columns, actions, uniqueness or access is still reported.
function normalize(key, rows) {
  if (key === "constraints") {
    return rows.map(({ nspname, relname, definition }) => ({ nspname, relname, definition }));
  }
  if (key === "indexes") {
    return rows.map((row) => ({
      ...row,
      indexdef: row.indexdef.replace(/^(CREATE (?:UNIQUE )?INDEX )\S+( ON )/, "$1<index>$2"),
    }));
  }
  return rows;
}

for (const key of Object.keys(snapshots.drizzle)) {
  assert.deepEqual(
    normalize(key, snapshots.drizzle[key]),
    normalize(key, snapshots.supabase[key]),
    `final schema drift in ${key}`,
  );
}
console.log("PASS: drizzle and supabase histories build the same database catalog");

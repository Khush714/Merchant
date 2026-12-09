// Temporary deploy-time migration runner for the Merchant production database.
// Applies the pending rider/loyalty/referral migrations idempotently before the
// Next.js build so the deployed route handlers match the live schema.
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import pg from "pg";

const files = [
  "0024_schema_status.sql",
  "0025_auto_resolution.sql",
  "0026_loyalty.sql",
  "0026_referral_engine.sql",
  "0027_marketplace_customer_auth.sql",
  "0028_savour_rider_delivery.sql",
];

function connectionString(raw) {
  const url = new URL(raw);
  const loopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname);
  if (!loopback && !url.searchParams.has("sslmode") && !url.searchParams.has("ssl")) {
    url.searchParams.set("sslmode", "require");
    url.searchParams.set("uselibpqcompat", "true");
  }
  url.searchParams.set("application_name", "savour-partner-migrate");
  return url.toString();
}

function statements(sql) {
  const referralConstraint =
    'ALTER TABLE public.orders ADD CONSTRAINT orders_referral_invite_id_referral_invites_id_fk FOREIGN KEY (referral_invite_id) REFERENCES public.referral_invites(id) ON DELETE set null;';
  const guardedConstraint = `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_referral_invite_id_referral_invites_id_fk'
  ) THEN
    ${referralConstraint}
  END IF;
END $$;`;
  const normalized = sql.replace(referralConstraint, () => guardedConstraint);
  return normalized.includes("--> statement-breakpoint")
    ? normalized.split("--> statement-breakpoint").map((part) => part.trim()).filter(Boolean)
    : [normalized.trim()].filter(Boolean);
}

const raw = (process.env.DATABASE_URL ?? "").trim();
if (!raw) {
  console.error("[merchant-migrate] DATABASE_URL is missing");
  process.exit(1);
}

const client = new pg.Client({ connectionString: connectionString(raw) });
await client.connect();
try {
  for (const file of files) {
    const full = path.join(process.cwd(), "drizzle", file);
    if (!existsSync(full)) {
      console.error(`[merchant-migrate] MISSING ${file}`);
      process.exitCode = 1;
      continue;
    }
    const sql = await readFile(full, "utf8");
    for (const statement of statements(sql)) {
      await client.query("BEGIN");
      try {
        await client.query(statement);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        console.error(`[merchant-migrate] FAILED ${file}: ${error?.message ?? error}`);
        console.error(`[merchant-migrate] STATEMENT ${JSON.stringify(statement.slice(0, 120))}`);
        throw error;
      }
    }
    console.log(`[merchant-migrate] APPLY ${file} ... ok`);
  }
  const result = await client.query("select version from public.schema_status order by version");
  console.log(`[merchant-migrate] schema_status=${result.rows.map((row) => row.version).join(",")}`);
} finally {
  await client.end();
}

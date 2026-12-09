import assert from "node:assert/strict";
import { prepareDatabaseConnectionString, validateProductionConfig } from "../src/lib/config.ts";

const required = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://user:pass@db.example.com:5432/app?sslmode=require",
  APP_ORIGIN: "https://savour-partner.vercel.app",
  MARKETPLACE_API_URL: "https://marketplace-xyz.vercel.app",
  MERCHANT_APP_INTEGRATION_SECRET: "a".repeat(40),
  MERCHANT_APP_TOKEN_ENCRYPTION_KEY: "b".repeat(40),
};

const valid = validateProductionConfig(required);
assert.deepEqual(valid.errors, [], "the documented production configuration must pass");
assert.ok(valid.ok);
assert.ok(valid.warnings.some((line) => line.includes("Shared rate limiting")), "optional gaps are warnings, not errors");
assert.ok(valid.warnings.some((line) => line.includes("Private compliance document storage")), "storage is an optional warning");
assert.ok(valid.warnings.some((line) => line.includes("Email verification is not required in production")), "an ungated production deployment is flagged");
assert.ok(valid.warnings.some((line) => line.includes("Event-driven auto-resolution is disabled")), "the auto-resolution kill switch is reported");
assert.ok(valid.warnings.some((line) => line.includes("Savour Rider is not configured")), "optional Rider setup is visible");

const ci = validateProductionConfig({
  ...required,
  APP_ORIGIN: "http://127.0.0.1:3000",
  MARKETPLACE_API_URL: "http://127.0.0.1:4100",
  VERCEL: "1",
});
assert.deepEqual(ci.errors, [], "loopback URLs remain valid for local start validation");

const missing = validateProductionConfig({ NODE_ENV: "production" });
for (const key of ["DATABASE_URL", "APP_ORIGIN", "MARKETPLACE_API_URL", "MERCHANT_APP_INTEGRATION_SECRET", "MERCHANT_APP_TOKEN_ENCRYPTION_KEY"]) {
  assert.ok(missing.errors.some((line) => line.includes(key)), `${key} must be reported missing`);
}
assert.equal(missing.ok, false);

const bareDb = validateProductionConfig({ ...required, DATABASE_URL: "postgresql://user:pass@db.example.com:5432/app" });
assert.deepEqual(bareDb.errors, [], "a bare hosted URL is upgraded to TLS by the connection layer");
const disabledDb = validateProductionConfig({ ...required, DATABASE_URL: "postgresql://user:pass@db.example.com:5432/app?sslmode=disable" });
assert.ok(disabledDb.errors.some((line) => line.includes("DATABASE_URL must use sslmode")), "an explicit sslmode=disable is rejected");
const verifiedDb = validateProductionConfig({ ...required, DATABASE_URL: "postgresql://user:pass@db.example.com:5432/app?sslmode=verify-full" });
assert.deepEqual(verifiedDb.errors, [], "verify-full is accepted");
const localDb = validateProductionConfig({ ...required, DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/app_db", VERCEL: "1" });
assert.deepEqual(localDb.errors, [], "loopback development and CI stay plaintext");
const supabaseDirect = validateProductionConfig({ ...required, DATABASE_URL: "postgresql://user:pass@db.abcdef.supabase.com:5432/postgres?sslmode=require" });
assert.ok(supabaseDirect.warnings.some((line) => line.includes("transaction pooler")), "direct Supabase connections are flagged");

const insecure = validateProductionConfig({ ...required, APP_ORIGIN: "http://merchant.example.com", MARKETPLACE_API_URL: "http://market.example.com/api" });
assert.ok(insecure.errors.some((line) => line.includes("APP_ORIGIN must use HTTPS")));
assert.ok(insecure.errors.some((line) => line.includes("MARKETPLACE_API_URL must use HTTPS")));
assert.ok(insecure.errors.some((line) => line.includes("MARKETPLACE_API_URL must be a bare origin")));

const reused = validateProductionConfig({ ...required, MERCHANT_APP_TOKEN_ENCRYPTION_KEY: required.MERCHANT_APP_INTEGRATION_SECRET });
assert.ok(reused.errors.some((line) => line.includes("must differ")));

const short = validateProductionConfig({ ...required, MERCHANT_APP_INTEGRATION_SECRET: "short" });
assert.ok(short.errors.some((line) => line.includes("at least 32 characters")));

const halfRedis = validateProductionConfig({ ...required, UPSTASH_REDIS_REST_URL: "https://example.upstash.io" });
assert.ok(halfRedis.errors.some((line) => line.includes("Redis REST URL and token")));

const halfStorage = validateProductionConfig({ ...required, SUPABASE_URL: "https://example.supabase.co" });
assert.ok(halfStorage.errors.some((line) => line.includes("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")));

const configuredStorage = validateProductionConfig({
  ...required,
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "d".repeat(60),
});
assert.deepEqual(configuredStorage.errors, []);
assert.ok(!configuredStorage.warnings.some((line) => line.includes("Private compliance document storage")));
const emailReady = validateProductionConfig({ ...required, RESEND_API_KEY: "re_test_key", EMAIL_FROM: "noreply@example.com" });
assert.ok(!emailReady.warnings.some((line) => line.includes("Email verification is not required")), "email-ready production defaults to a verification gate");

const halfDispatch = validateProductionConfig({ ...required, COURIER_DISPATCH_SECRET: "c".repeat(40) });
assert.ok(halfDispatch.errors.some((line) => line.includes("COURIER_DISPATCH_URL and COURIER_DISPATCH_SECRET")));
const riderSecret = "r".repeat(40);
const riderMerchantSecret = "m".repeat(40);
const configuredRider = validateProductionConfig({
  ...required,
  SAVOUR_RIDER_API_URL: "https://rider.example.com",
  SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET: riderSecret,
  SAVOUR_RIDER_MERCHANT_API_SECRET: riderMerchantSecret,
});
assert.deepEqual(configuredRider.errors, []);
assert.ok(!configuredRider.warnings.some((line) => line.includes("Savour Rider is not configured")));
const halfRider = validateProductionConfig({ ...required, SAVOUR_RIDER_API_URL: "https://rider.example.com" });
assert.ok(halfRider.errors.some((line) => line.includes("SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET")));
const reusedRiderSecrets = validateProductionConfig({
  ...required,
  SAVOUR_RIDER_API_URL: "https://rider.example.com",
  SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET: riderSecret,
  SAVOUR_RIDER_MERCHANT_API_SECRET: riderSecret,
});
assert.ok(reusedRiderSecrets.errors.some((line) => line.includes("secrets must differ")));
const reusedMerchantSecret = validateProductionConfig({
  ...required,
  SAVOUR_RIDER_API_URL: "https://rider.example.com",
  SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET: required.MERCHANT_APP_INTEGRATION_SECRET,
  SAVOUR_RIDER_MERCHANT_API_SECRET: riderMerchantSecret,
});
assert.ok(reusedMerchantSecret.errors.some((line) => line.includes("must differ from MERCHANT_APP_INTEGRATION_SECRET")));

const autoSecret = "e".repeat(48);
const cronSecret = "f".repeat(48);
const autoEnabled = validateProductionConfig({ ...required, AUTO_RESOLVE_ENABLED: "true", AUTO_RESOLVE_WEBHOOK_SECRET: autoSecret, CRON_SECRET: cronSecret });
assert.deepEqual(autoEnabled.errors, []);
assert.ok(!autoEnabled.warnings.some((line) => line.includes("Event-driven auto-resolution is disabled")));
const autoDryRun = validateProductionConfig({ ...required, AUTO_RESOLVE_ENABLED: "true", AUTO_RESOLVE_WEBHOOK_SECRET: autoSecret, CRON_SECRET: cronSecret, AUTO_RESOLVE_DRY_RUN: "true" });
assert.ok(autoDryRun.warnings.some((line) => line.includes("dry-run mode")));
const autoMissingSecret = validateProductionConfig({ ...required, AUTO_RESOLVE_ENABLED: "true", CRON_SECRET: cronSecret });
assert.ok(autoMissingSecret.errors.some((line) => line.includes("AUTO_RESOLVE_WEBHOOK_SECRET is required")));
const autoMissingCron = validateProductionConfig({ ...required, AUTO_RESOLVE_ENABLED: "true", AUTO_RESOLVE_WEBHOOK_SECRET: autoSecret });
assert.ok(autoMissingCron.errors.some((line) => line.includes("CRON_SECRET is required")));
const autoShortSecret = validateProductionConfig({ ...required, AUTO_RESOLVE_WEBHOOK_SECRET: "short" });
assert.ok(autoShortSecret.errors.some((line) => line.includes("AUTO_RESOLVE_WEBHOOK_SECRET must contain at least 32")));
const autoReusedSecret = validateProductionConfig({ ...required, AUTO_RESOLVE_WEBHOOK_SECRET: required.MERCHANT_APP_INTEGRATION_SECRET });
assert.ok(autoReusedSecret.errors.some((line) => line.includes("must differ from other integration secrets")));
const autoBadFlag = validateProductionConfig({ ...required, AUTO_RESOLVE_ENABLED: "yes" });
assert.ok(autoBadFlag.errors.some((line) => line.includes("AUTO_RESOLVE_ENABLED must be true or false")));
const autoBadDryRun = validateProductionConfig({ ...required, AUTO_RESOLVE_DRY_RUN: "1" });
assert.ok(autoBadDryRun.errors.some((line) => line.includes("AUTO_RESOLVE_DRY_RUN must be true or false")));
const shortCron = validateProductionConfig({ ...required, CRON_SECRET: "short" });
assert.ok(shortCron.errors.some((line) => line.includes("CRON_SECRET must contain at least 32")));
const reusedCron = validateProductionConfig({ ...required, AUTO_RESOLVE_WEBHOOK_SECRET: autoSecret, CRON_SECRET: autoSecret });
assert.ok(reusedCron.errors.some((line) => line.includes("CRON_SECRET must differ from AUTO_RESOLVE_WEBHOOK_SECRET")));
const adminToken = "ci-only-admin-token-0123456789";
const reusedAdminSecret = validateProductionConfig({ ...required, MARKETPLACE_ADMIN_TOKEN: adminToken, AUTO_RESOLVE_WEBHOOK_SECRET: adminToken });
assert.ok(reusedAdminSecret.errors.some((line) => line.includes("must differ from other integration secrets")));

const badHeader = validateProductionConfig({ ...required, TRUSTED_PROXY_IP_HEADER: "x fake header" });
assert.ok(badHeader.errors.some((line) => line.includes("TRUSTED_PROXY_IP_HEADER")));

const devGateway = validateProductionConfig({ ...required, NODE_ENV: "development" });
assert.ok(devGateway.warnings.some((line) => line.includes("simulator")), "dev mode must be labelled when credentials are absent");
const localGateway = validateProductionConfig({ ...required });
assert.ok(localGateway.warnings.some((line) => line.includes("Online payments are unavailable in production")), "production must warn instead of simulating");
const liveGateway = validateProductionConfig({ ...required, RAZORPAY_KEY_ID: "rzp_live_x", RAZORPAY_KEY_SECRET: "s".repeat(30) });
assert.deepEqual(liveGateway.errors, []);
assert.ok(!liveGateway.warnings.some((line) => line.includes("Online payments are unavailable")));
const halfGateway = validateProductionConfig({ ...required, RAZORPAY_KEY_ID: "rzp_live_x" });
assert.ok(halfGateway.errors.some((line) => line.includes("RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET")));
const forcedDev = validateProductionConfig({ ...required, PAYMENT_PROVIDER: "dev" });
assert.ok(forcedDev.errors.some((line) => line.includes("PAYMENT_PROVIDER=dev")));
const badProvider = validateProductionConfig({ ...required, PAYMENT_PROVIDER: "stripe" });
assert.ok(badProvider.errors.some((line) => line.includes("PAYMENT_PROVIDER must be")));

const hosted = new URL(prepareDatabaseConnectionString("postgresql://user:pass@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres"));
assert.equal(hosted.searchParams.get("sslmode"), "require", "hosted connections get TLS even from a bare pooler URL");
assert.equal(hosted.searchParams.get("uselibpqcompat"), "true", "TLS uses libpq semantics for self-signed Postgres certificates");
assert.equal(hosted.searchParams.get("application_name"), "savour-partner");
const local = new URL(prepareDatabaseConnectionString("postgresql://postgres:postgres@127.0.0.1:5432/app_db"));
assert.equal(local.searchParams.get("sslmode"), null, "loopback development stays plaintext");
assert.equal(local.searchParams.get("application_name"), "savour-partner");
const explicit = new URL(prepareDatabaseConnectionString("postgresql://user:pass@db.example.com:5432/app?sslmode=verify-full"));
assert.equal(explicit.searchParams.get("sslmode"), "verify-full", "an explicit SSL mode is preserved");

console.log("PASS: production configuration preflight");

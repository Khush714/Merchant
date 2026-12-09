/**
 * Pure production configuration checks shared by the startup preflight and tests.
 * No server-only imports here so the exact same rules can be asserted in CI.
 */

/** Mirrors `@/lib/urls` without pulling a path alias into the standalone test runner. */
export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
}
function isLoopbackUrl(url: URL): boolean {
  return isLoopbackHostname(url.hostname);
}

/**
 * Normalise the private database URL for `pg`: hosted databases get encrypted TLS,
 * loopback stays plaintext, and every connection is labelled in the pooler's logs.
 * `uselibpqcompat` keeps libpq semantics for `sslmode=require` (encrypt without
 * certificate verification), matching managed Postgres endpoints that present a
 * self-signed certificate; newer pg-connection-string versions otherwise alias
 * `require` to `verify-full` and reject those chains.
 */
export function prepareDatabaseConnectionString(raw: string): string {
  const url = new URL(raw);
  if (!isLoopbackUrl(url) && !url.searchParams.has("sslmode") && !url.searchParams.has("ssl")) {
    url.searchParams.set("sslmode", "require");
    url.searchParams.set("uselibpqcompat", "true");
  }
  url.searchParams.set("application_name", "savour-partner");
  return url.toString();
}

export type ConfigReport = {
  ok: boolean;
  errors: string[];
  warnings: string[];
};

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const MIN_SECRET = 32;

function value(env: NodeJS.ProcessEnv, key: string): string {
  return (env[key] ?? "").trim();
}

function httpUrl(raw: string, label: string, production: boolean, errors: string[]): URL | null {
  if (!raw) {
    errors.push(`${label} is required.`);
    return null;
  }
  let url: URL;
  try { url = new URL(raw); }
  catch { errors.push(`${label} must be a valid absolute URL.`); return null; }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    errors.push(`${label} must use HTTP or HTTPS.`);
    return null;
  }
  // Loopback stays allowed for local `next start` validation of the paired bridge.
  if (production && url.protocol !== "https:" && !isLoopbackUrl(url)) {
    errors.push(`${label} must use HTTPS in production.`);
  }
  if (url.username || url.password) errors.push(`${label} must not contain URL credentials.`);
  return url;
}

/**
 * Critical values fail fast; optional integrations are warnings unless they are
 * configured incompletely. This mirrors how the app already degrades at request time.
 */
export function validateProductionConfig(env: NodeJS.ProcessEnv = process.env, options: { production?: boolean } = {}): ConfigReport {
  const production = options.production ?? env.NODE_ENV === "production";
  const errors: string[] = [];
  const warnings: string[] = [];

  const databaseUrl = value(env, "DATABASE_URL");
  if (!databaseUrl) errors.push("DATABASE_URL is required.");
  else {
    try {
      const url = new URL(databaseUrl);
      if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") errors.push("DATABASE_URL must be a PostgreSQL connection string.");
      if (!url.hostname) errors.push("DATABASE_URL must include a host.");
      // The connection layer upgrades a bare hosted URL to verified TLS automatically.
      // Validate that prepared string so operators need not duplicate sslmode in config,
      // while still rejecting an explicit sslmode=disable (or a bare `ssl` flag).
      const prepared = new URL(prepareDatabaseConnectionString(databaseUrl));
      const sslmode = (prepared.searchParams.get("sslmode") ?? "").toLowerCase();
      if (production && !isLoopbackUrl(url) && !(sslmode === "require" || sslmode === "verify-full" || sslmode === "verify-ca")) {
        errors.push("DATABASE_URL must use sslmode=require or verify-full for a hosted PostgreSQL connection.");
      }
      if (/supabase\.com$/i.test(url.hostname) && (url.port === "5432" || !url.port)) {
        warnings.push("DATABASE_URL uses Supabase's direct connection; use the transaction pooler (port 6543) for serverless deployments.");
      }
    } catch { errors.push("DATABASE_URL must be a valid connection string."); }
  }

  const originRaw = value(env, "APP_ORIGIN");
  const origin = httpUrl(originRaw, "APP_ORIGIN", production, errors);
  if (origin && (origin.pathname !== "/" || origin.search || origin.hash)) errors.push("APP_ORIGIN must be a bare origin without a path.");

  const marketplaceRaw = value(env, "MARKETPLACE_API_URL");
  const marketplace = httpUrl(marketplaceRaw, "MARKETPLACE_API_URL", production, errors);
  if (marketplace && (marketplace.pathname !== "/" || marketplace.search || marketplace.hash)) errors.push("MARKETPLACE_API_URL must be a bare origin without a path.");

  const pairingSecret = value(env, "MERCHANT_APP_INTEGRATION_SECRET");
  if (pairingSecret.length < MIN_SECRET) errors.push("MERCHANT_APP_INTEGRATION_SECRET must contain at least 32 characters.");

  const encryptionKey = value(env, "MERCHANT_APP_TOKEN_ENCRYPTION_KEY");
  if (encryptionKey.length < MIN_SECRET) errors.push("MERCHANT_APP_TOKEN_ENCRYPTION_KEY must contain at least 32 characters.");
  else if (encryptionKey === pairingSecret) errors.push("MERCHANT_APP_TOKEN_ENCRYPTION_KEY must differ from MERCHANT_APP_INTEGRATION_SECRET.");

  // Private compliance documents need both values; a half-configured pair is a silent failure.
  const supabaseUrl = value(env, "SUPABASE_URL");
  const supabaseKey = value(env, "SUPABASE_SERVICE_ROLE_KEY");
  if (Boolean(supabaseUrl) !== Boolean(supabaseKey)) errors.push("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set together (merchant-compliance bucket).");
  else if (supabaseUrl) {
    const storage = httpUrl(supabaseUrl, "SUPABASE_URL", production, errors);
    if (storage && (storage.pathname !== "/" || storage.search || storage.hash)) errors.push("SUPABASE_URL must be a bare origin without a path.");
    if (supabaseKey.length < MIN_SECRET) errors.push("SUPABASE_SERVICE_ROLE_KEY must contain at least 32 characters.");
  } else warnings.push("Private compliance document storage is not configured; uploads and downloads return 503.");

  // Optional integrations must be complete pairs; a half-configured pair is a silent failure.
  const upstashUrl = value(env, "UPSTASH_REDIS_REST_URL") || value(env, "KV_REST_API_URL");
  const upstashToken = value(env, "UPSTASH_REDIS_REST_TOKEN") || value(env, "KV_REST_API_TOKEN");
  if (Boolean(upstashUrl) !== Boolean(upstashToken)) errors.push("Redis REST URL and token must be set together (UPSTASH_* or KV_*).");
  else if (!upstashUrl) warnings.push("Shared rate limiting is not configured; limits are per instance.");

  const dispatchUrl = value(env, "COURIER_DISPATCH_URL");
  const dispatchSecret = value(env, "COURIER_DISPATCH_SECRET");
  if (Boolean(dispatchUrl) !== Boolean(dispatchSecret)) errors.push("COURIER_DISPATCH_URL and COURIER_DISPATCH_SECRET must be set together.");
  else if (dispatchUrl) {
    httpUrl(dispatchUrl, "COURIER_DISPATCH_URL", production, errors);
    if (dispatchSecret.length < MIN_SECRET) errors.push("COURIER_DISPATCH_SECRET must contain at least 32 characters.");
  } else warnings.push("Outbound courier dispatch is not configured; handoff stays manual.");

  const riderUrl = value(env, "SAVOUR_RIDER_API_URL");
  const riderMarketplaceSecret = value(env, "SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET");
  const riderMerchantSecret = value(env, "SAVOUR_RIDER_MERCHANT_API_SECRET");
  const riderValues = [riderUrl, riderMarketplaceSecret, riderMerchantSecret];
  if (riderValues.some(Boolean)) {
    if (!riderUrl) errors.push("SAVOUR_RIDER_API_URL is required when the Savour Rider integration is configured.");
    if (!riderMarketplaceSecret) errors.push("SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET is required for Rider delivery requests.");
    if (!riderMerchantSecret) errors.push("SAVOUR_RIDER_MERCHANT_API_SECRET is required for Rider ready handshakes.");
    if (riderUrl) {
      const rider = httpUrl(riderUrl, "SAVOUR_RIDER_API_URL", production, errors);
      if (rider && (rider.pathname !== "/" || rider.search || rider.hash)) errors.push("SAVOUR_RIDER_API_URL must be a bare origin without a path.");
    }
    if (riderMarketplaceSecret && riderMarketplaceSecret.length < MIN_SECRET) errors.push("SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET must contain at least 32 characters.");
    if (riderMerchantSecret && riderMerchantSecret.length < MIN_SECRET) errors.push("SAVOUR_RIDER_MERCHANT_API_SECRET must contain at least 32 characters.");
    if (riderMarketplaceSecret && riderMarketplaceSecret === riderMerchantSecret) errors.push("Savour Rider marketplace and merchant secrets must differ.");
    for (const [secretName, secret] of [
      ["SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET", riderMarketplaceSecret],
      ["SAVOUR_RIDER_MERCHANT_API_SECRET", riderMerchantSecret],
    ]) {
      for (const otherName of ["MERCHANT_APP_INTEGRATION_SECRET", "COURIER_WEBHOOK_SECRET", "PAYMENT_WEBHOOK_SECRET", "COURIER_DISPATCH_SECRET"]) {
        if (secret && secret === value(env, otherName)) errors.push(`${secretName} must differ from ${otherName}.`);
      }
    }
  } else warnings.push("Savour Rider is not configured; ready delivery orders will not be sent to rider dispatch.");

  for (const key of ["COURIER_WEBHOOK_SECRET", "PAYMENT_WEBHOOK_SECRET"] as const) {
    const secret = value(env, key);
    if (secret && secret.length < MIN_SECRET) errors.push(`${key} must contain at least 32 characters.`);
    if (!secret) warnings.push(`${key} is not configured; signed webhook endpoints return 503.`);
  }

  // Auto-resolution is off unless explicitly enabled. A separate secret keeps a
  // provider webhook compromise from becoming a remediation trigger.
  const autoResolveEnabled = value(env, "AUTO_RESOLVE_ENABLED").toLowerCase();
  if (autoResolveEnabled && !["true", "false"].includes(autoResolveEnabled)) {
    errors.push("AUTO_RESOLVE_ENABLED must be true or false.");
  }
  const autoResolveDryRun = value(env, "AUTO_RESOLVE_DRY_RUN").toLowerCase();
  if (autoResolveDryRun && !["true", "false"].includes(autoResolveDryRun)) {
    errors.push("AUTO_RESOLVE_DRY_RUN must be true or false.");
  }
  const autoResolveSecret = value(env, "AUTO_RESOLVE_WEBHOOK_SECRET");
  if (autoResolveSecret && autoResolveSecret.length < MIN_SECRET) {
    errors.push("AUTO_RESOLVE_WEBHOOK_SECRET must contain at least 32 characters.");
  }
  const cronSecret = value(env, "CRON_SECRET");
  if (cronSecret && cronSecret.length < MIN_SECRET) errors.push("CRON_SECRET must contain at least 32 characters.");
  const serviceSecretKeys = [
    "MERCHANT_APP_INTEGRATION_SECRET", "MERCHANT_APP_TOKEN_ENCRYPTION_KEY", "MARKETPLACE_ADMIN_TOKEN",
    "COURIER_WEBHOOK_SECRET", "PAYMENT_WEBHOOK_SECRET", "COURIER_DISPATCH_SECRET",
    "SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET", "SAVOUR_RIDER_MERCHANT_API_SECRET",
    "SUPABASE_SERVICE_ROLE_KEY", "RAZORPAY_KEY_SECRET", "RESEND_API_KEY",
  ] as const;
  if (autoResolveSecret) {
    for (const key of serviceSecretKeys) {
      if (autoResolveSecret === value(env, key)) errors.push("AUTO_RESOLVE_WEBHOOK_SECRET must differ from other integration secrets.");
    }
  }
  if (cronSecret) {
    if (autoResolveSecret && cronSecret === autoResolveSecret) errors.push("CRON_SECRET must differ from AUTO_RESOLVE_WEBHOOK_SECRET.");
    for (const key of serviceSecretKeys) {
      if (cronSecret === value(env, key)) errors.push("CRON_SECRET must differ from other integration secrets.");
    }
  }
  if (autoResolveEnabled === "true") {
    if (!autoResolveSecret) errors.push("AUTO_RESOLVE_WEBHOOK_SECRET is required when AUTO_RESOLVE_ENABLED=true.");
    if (!cronSecret) errors.push("CRON_SECRET is required when AUTO_RESOLVE_ENABLED=true so Vercel Cron can authenticate the retry tick.");
    if (autoResolveDryRun === "true") warnings.push("Auto-resolution is enabled in dry-run mode; playbooks will not act.");
  } else {
    warnings.push("Event-driven auto-resolution is disabled; known errors require manual action.");
  }

  // Payment gateway credentials are optional because paired outlets pay through Marketplace.
  // A local gateway is live only with a complete key pair; the simulator is non-production only.
  const paymentProvider = value(env, "PAYMENT_PROVIDER") || "auto";
  if (!["auto", "razorpay", "dev"].includes(paymentProvider)) errors.push("PAYMENT_PROVIDER must be auto, razorpay or dev.");
  if (paymentProvider === "dev" && production) errors.push("PAYMENT_PROVIDER=dev is not allowed in production.");
  const razorpayKeyId = value(env, "RAZORPAY_KEY_ID");
  const razorpayKeySecret = value(env, "RAZORPAY_KEY_SECRET");
  if (Boolean(razorpayKeyId) !== Boolean(razorpayKeySecret)) errors.push("RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be set together.");
  if (razorpayKeySecret && razorpayKeySecret.length < 16) errors.push("RAZORPAY_KEY_SECRET must contain at least 16 characters.");
  if (paymentProvider === "razorpay" && (!razorpayKeyId || !razorpayKeySecret)) errors.push("PAYMENT_PROVIDER=razorpay requires both Razorpay credentials.");
  if (!razorpayKeyId && production) warnings.push("Online payments are unavailable in production until Razorpay credentials are configured; paired outlets continue through Marketplace.");
  if (!razorpayKeyId && !production && paymentProvider === "auto") warnings.push("RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not configured; local checkouts use the clearly labelled simulator.");

  const proxyHeader = value(env, "TRUSTED_PROXY_IP_HEADER");
  if (proxyHeader && !HEADER_NAME.test(proxyHeader)) errors.push("TRUSTED_PROXY_IP_HEADER must be a valid HTTP header name.");
  if (!proxyHeader && !env.VERCEL) warnings.push("No TRUSTED_PROXY_IP_HEADER is configured; clients share one rate-limit bucket.");

  const emailKey = value(env, "RESEND_API_KEY");
  const emailFrom = value(env, "EMAIL_FROM");
  if (Boolean(emailKey) !== Boolean(emailFrom)) warnings.push("RESEND_API_KEY and EMAIL_FROM should be set together.");
  if (!emailKey) warnings.push("Transactional email is not configured; account emails are skipped.");

  const verification = value(env, "REQUIRE_EMAIL_VERIFICATION").toLowerCase();
  const gateOn = verification === "true" || (!verification && production && Boolean(emailKey && emailFrom));
  if (production && !gateOn) warnings.push("Email verification is not required in production; unverified accounts can use merchant APIs.");

  return { ok: errors.length === 0, errors, warnings };
}

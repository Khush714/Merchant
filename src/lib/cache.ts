import { logError, warn } from "./telemetry.ts";

type CacheValue<T> = { value: T; expiresAt: number };

const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL ?? "").trim().replace(/\/$/, "");
const UPSTASH_TOKEN = (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "").trim();
const HAS_UPSTASH = Boolean(UPSTASH_URL && UPSTASH_TOKEN);

const mem = new Map<string, CacheValue<unknown>>();
const MAX_MEM_ENTRIES = 500;
let cacheOps = 0;

function now() { return Date.now(); }

function memGet<T>(key: string): T | null {
  const entry = mem.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now()) {
    mem.delete(key);
    return null;
  }
  // LRU touch
  mem.delete(key);
  mem.set(key, entry);
  return entry.value as T;
}

function memSet<T>(key: string, value: T, ttlSeconds: number) {
  const expiresAt = now() + Math.max(1, ttlSeconds) * 1000;
  if (mem.has(key)) mem.delete(key);
  mem.set(key, { value, expiresAt });
  while (mem.size > MAX_MEM_ENTRIES) {
    const oldest = mem.keys().next().value;
    if (!oldest) break;
    mem.delete(oldest);
  }
}

function memDelete(key: string) { mem.delete(key); }

function memDeleteByPrefix(prefix: string): number {
  let count = 0;
  for (const key of [...mem.keys()]) {
    if (key.startsWith(prefix)) { mem.delete(key); count++; }
  }
  return count;
}

function sweepMem() {
  if (++cacheOps % 100 !== 0) return;
  const t = now();
  for (const [key, entry] of mem) if (entry.expiresAt <= t) mem.delete(key);
}

async function upstash<T>(command: unknown[]): Promise<T> {
  const response = await fetch(UPSTASH_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, "Content-Type": "application/json", "Cache-Control": "no-store" },
    body: JSON.stringify(command),
    cache: "no-store",
    signal: AbortSignal.timeout(3000),
  });
  const payload = (await response.json().catch(() => null)) as { result?: T; error?: string } | null;
  if (!response.ok || payload?.error) throw new Error(payload?.error || `Upstash ${response.status}`);
  return payload?.result as T;
}

async function upstashPipeline(commands: unknown[][]): Promise<unknown[]> {
  const response = await fetch(`${UPSTASH_URL}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, "Content-Type": "application/json", "Cache-Control": "no-store" },
    body: JSON.stringify(commands),
    cache: "no-store",
    signal: AbortSignal.timeout(4000),
  });
  const payload = (await response.json().catch(() => null)) as Array<{ result?: unknown; error?: string }> | null;
  if (!response.ok || !Array.isArray(payload)) throw new Error(`Upstash pipeline ${response.status}`);
  const err = payload.find((p) => p?.error);
  if (err?.error) throw new Error(err.error);
  return payload.map((p) => p?.result);
}

function observe(event: string, detail: Record<string, unknown>) {
  // Lightweight observability; no secrets/payloads.
  if (event.endsWith("error") || event.endsWith("fallback")) warn(`cache.${event}`, detail);
}

export type CacheOptions = {
  ttlSeconds: number;
  /** If false, skip shared cache and use process memory only. Default true. */
  shared?: boolean;
};

export async function cacheGet<T>(key: string, options?: { shared?: boolean; memoryTtlSeconds?: number }): Promise<T | null> {
  sweepMem();
  const shared = options?.shared !== false;
  const local = memGet<T>(key);
  if (local !== null) {
    observe("hit", { key: namespace(key), layer: "memory" });
    return local;
  }
  if (!shared || !HAS_UPSTASH) {
    observe("miss", { key: namespace(key), layer: "memory" });
    return null;
  }
  try {
    const raw = await upstash<string | null>(["GET", key]);
    if (typeof raw !== "string") {
      observe("miss", { key: namespace(key), layer: "shared" });
      return null;
    }
    const parsed = JSON.parse(raw) as T;
    // Populate local memory with a short TTL to avoid hot shared reads. The
    // shared TTL is unknown here, so callers with short-lived keys (change
    // signals) cap the local window themselves.
    memSet(key, parsed, Math.min(options?.memoryTtlSeconds ?? 30, 30));
    observe("hit", { key: namespace(key), layer: "shared" });
    return parsed;
  } catch (error) {
    observe("error", { key: namespace(key), op: "get" });
    logError("cache.get_failed", error, { key: namespace(key) });
    return null;
  }
}

export async function cacheSet<T>(key: string, value: T, options: CacheOptions): Promise<void> {
  sweepMem();
  const ttlSeconds = Math.max(1, Math.floor(options.ttlSeconds));
  memSet(key, value, Math.min(ttlSeconds, 60));
  if (options.shared === false || !HAS_UPSTASH) return;
  try {
    await upstash(["SET", key, JSON.stringify(value), "EX", ttlSeconds]);
  } catch (error) {
    observe("error", { key: namespace(key), op: "set" });
    logError("cache.set_failed", error, { key: namespace(key) });
  }
}

export async function cacheDelete(key: string, options?: { shared?: boolean }): Promise<void> {
  sweepMem();
  memDelete(key);
  const shared = options?.shared !== false;
  if (!shared || !HAS_UPSTASH) return;
  try {
    await upstash(["DEL", key]);
    observe("invalidation", { key: namespace(key), op: "delete" });
  } catch (error) {
    observe("error", { key: namespace(key), op: "delete" });
    logError("cache.delete_failed", error, { key: namespace(key) });
  }
}

export async function cacheDeleteByPrefix(prefix: string, options?: { shared?: boolean; maxKeys?: number }): Promise<number> {
  sweepMem();
  let deleted = memDeleteByPrefix(prefix);
  const shared = options?.shared !== false;
  if (!shared || !HAS_UPSTASH) return deleted;
  const maxKeys = Math.max(1, Math.min(options?.maxKeys ?? 200, 500));
  try {
    let cursor = "0";
    let loops = 0;
    const keys: string[] = [];
    do {
      const [next, batch] = await upstash<[string, string[]]>(["SCAN", cursor, "MATCH", `${prefix}*`, "COUNT", "100"]);
      cursor = String(next);
      if (Array.isArray(batch)) for (const k of batch) if (typeof k === "string") keys.push(k);
      loops++;
    } while (cursor !== "0" && keys.length < maxKeys && loops < 10);
    const unique = [...new Set(keys)].slice(0, maxKeys);
    if (unique.length) {
      await upstashPipeline(unique.map((k) => ["DEL", k]));
      deleted += unique.length;
    }
    observe("invalidation", { key: namespace(prefix), op: "deleteByPrefix", count: deleted });
    return deleted;
  } catch (error) {
    observe("error", { key: namespace(prefix), op: "deleteByPrefix" });
    logError("cache.delete_prefix_failed", error, { key: namespace(prefix) });
    return deleted;
  }
}

function namespace(key: string): string {
  // Log only namespace/resource type, not full key with ids where possible.
  const parts = key.split(":");
  return parts.slice(0, 4).join(":");
}

export const CACHE_VERSION = "v1";

export function merchantCacheKey(resource: string, businessId: string, scope = "default") {
  return `sv:${CACHE_VERSION}:${resource}:${businessId}:${scope}`;
}

/** Every resource invalidated after a merchant write. Keep cached GET routes registered here. */
export const CACHED_REPORT_RESOURCES = [
  "finance", "overview", "analytics", "item-analytics", "revenue", "reconciliation", "statements",
] as const;
export type CachedReportResource = (typeof CACHED_REPORT_RESOURCES)[number];

export const CACHED_REPORT_HEADERS = {
  "Cache-Control": "private, max-age=15, stale-while-revalidate=30",
} as const;

/** Cache-aside for merchant reports. The route owns auth, rate limits and response shape. */
export async function cachedMerchantReport<T>(
  resource: CachedReportResource,
  businessId: string,
  scope: string,
  ttlSeconds: number,
  load: () => Promise<T>,
): Promise<T> {
  const key = merchantCacheKey(resource, businessId, scope);
  const cached = await cacheGet<T>(key);
  if (cached !== null) return cached;
  const value = await load();
  await cacheSet(key, value, { ttlSeconds });
  return value;
}

export async function invalidateMerchantCaches(businessId: string, resources: readonly string[]) {
  await Promise.all(resources.map((resource) => cacheDeleteByPrefix(merchantCacheKey(resource, businessId, ""))));
}

export async function invalidateBusinessReadCaches(businessId: string) {
  await invalidateMerchantCaches(businessId, CACHED_REPORT_RESOURCES);
}

/** Cache invalidation must never turn a successful write into a failed request. */
export async function invalidateBusinessReadCachesBestEffort(businessId: string) {
  await invalidateBusinessReadCaches(businessId).catch(() => {});
}

import assert from "node:assert/strict";

process.env.REACT_SERVER = "1";

const cache = await import("../src/lib/cache.ts");

const { cacheGet, cacheSet, cacheDelete, cacheDeleteByPrefix, merchantCacheKey } = cache;

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function main() {
  // miss
  const miss = await cacheGet("sv:v1:test:miss:1");
  assert.equal(miss, null);

  // hit
  await cacheSet("sv:v1:test:hit:1", { ok: true }, { ttlSeconds: 5, shared: false });
  const hit = await cacheGet("sv:v1:test:hit:1", { shared: false });
  assert.deepEqual(hit, { ok: true });

  // delete
  await cacheDelete("sv:v1:test:hit:1", { shared: false });
  assert.equal(await cacheGet("sv:v1:test:hit:1", { shared: false }), null);

  // TTL expiration
  await cacheSet("sv:v1:test:ttl:1", { v: 1 }, { ttlSeconds: 1, shared: false });
  assert.deepEqual(await cacheGet("sv:v1:test:ttl:1", { shared: false }), { v: 1 });
  await sleep(1100);
  assert.equal(await cacheGet("sv:v1:test:ttl:1", { shared: false }), null);

  // prefix delete
  await cacheSet("sv:v1:test:pfx:a", 1, { ttlSeconds: 30, shared: false });
  await cacheSet("sv:v1:test:pfx:b", 2, { ttlSeconds: 30, shared: false });
  await cacheSet("sv:v1:test:other:c", 3, { ttlSeconds: 30, shared: false });
  const deleted = await cacheDeleteByPrefix("sv:v1:test:pfx:", { shared: false });
  assert.equal(deleted >= 2, true);
  assert.equal(await cacheGet("sv:v1:test:pfx:a", { shared: false }), null);
  assert.equal(await cacheGet("sv:v1:test:pfx:b", { shared: false }), null);
  assert.equal(await cacheGet("sv:v1:test:other:c", { shared: false }), 3);

  // key separation / no cross-business leakage
  const k1 = merchantCacheKey("finance", "biz-1");
  const k2 = merchantCacheKey("finance", "biz-2");
  await cacheSet(k1, { total: 1 }, { ttlSeconds: 30, shared: false });
  await cacheSet(k2, { total: 2 }, { ttlSeconds: 30, shared: false });
  assert.deepEqual(await cacheGet(k1, { shared: false }), { total: 1 });
  assert.deepEqual(await cacheGet(k2, { shared: false }), { total: 2 });

  // shared unavailable fallback (no Upstash env in test) should not throw
  await cacheSet("sv:v1:test:shared:1", { ok: true }, { ttlSeconds: 5 });
  assert.deepEqual(await cacheGet("sv:v1:test:shared:1"), { ok: true });

  // malformed/missing values do not throw
  assert.equal(await cacheGet("sv:v1:test:missing:never-set"), null);

  console.log("PASS: cache get/set/delete/ttl/prefix/isolation");
}

main().catch((error) => { console.error(error); process.exit(1); });
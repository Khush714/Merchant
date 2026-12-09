/**
 * One cheap, shared change signal for the merchant workspace.
 *
 * Paired businesses read the version Marketplace computes from its
 * authoritative order table; unpaired businesses use the business version
 * counter which is incremented on every order change. The signal is cached
 * for a second so a room full of connected browsers collapses into roughly
 * one upstream check per second instead of one poll per browser, and
 * in-flight reads are shared per instance.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { businesses, orders } from "@/db/schema";
import { cacheGet, cacheSet, merchantCacheKey } from "@/lib/cache";
import { getMarketplaceLink, marketplaceFetch, parseMarketplaceResponse } from "@/lib/marketplace-bridge";
import { parseRemoteSyncVersion } from "@/lib/marketplace-payload";
import { workspaceSyncVersion, type WorkspaceSyncSnapshot, type WorkspaceSyncVersion } from "@/lib/sync-version";

/** How long a computed signal stays fresh. */
export const SIGNAL_TTL_SECONDS = 1;
/** How often an open stream re-checks the signal. */
export const SIGNAL_CHECK_MS = 1000;
/** How long one stream lives before the browser reconnects. */
export const STREAM_WINDOW_MS = 50_000;
/** Comment frames keep idle proxies from closing the stream. */
export const STREAM_HEARTBEAT_MS = 15_000;

function versionFromSnapshot(snapshot: WorkspaceSyncSnapshot): WorkspaceSyncVersion {
  return workspaceSyncVersion(snapshot);
}

async function readLocalSignal(businessId: string): Promise<WorkspaceSyncVersion> {
  const [row] = await db.select({ version: businesses.version }).from(businesses).where(eq(businesses.id, businessId));
  const version = row?.version ?? 0;
  return versionFromSnapshot({
    count: version,
    paidCount: 0,
    latestCreated: String(version),
    latestStatus: String(version),
    latestEvent: String(version),
    latestFeedback: null,
    latestReply: null,
  });
}

async function readRemoteSignal(businessId: string): Promise<WorkspaceSyncVersion> {
  const remote = await marketplaceFetch(businessId, "/api/integration/merchant/changes", {
    signal: AbortSignal.timeout(4000),
  });
  const parsed = parseMarketplaceResponse(remote, parseRemoteSyncVersion);
  return { orders: parsed.orders, feedback: parsed.feedback };
}

const inFlightSignals = new Map<string, Promise<WorkspaceSyncVersion>>();

/**
 * Reads the current version. `paired` is optional: pass it when the caller has
 * already resolved the pairing so the signal read stays a single lookup.
 */
export async function readWorkspaceSignal(businessId: string, paired?: boolean): Promise<WorkspaceSyncVersion> {
  const isPaired = paired ?? Boolean(await getMarketplaceLink(businessId));
  const key = merchantCacheKey("signal", businessId, isPaired ? "paired" : "local");

  const cached = await cacheGet<WorkspaceSyncVersion>(key, { memoryTtlSeconds: SIGNAL_TTL_SECONDS });
  if (cached) return cached;

  const pending = inFlightSignals.get(key);
  if (pending) return pending;

  const load = (isPaired ? readRemoteSignal(businessId) : readLocalSignal(businessId))
    .then(async (version) => {
      await cacheSet(key, version, { ttlSeconds: SIGNAL_TTL_SECONDS }).catch(() => {});
      return version;
    })
    .finally(() => { inFlightSignals.delete(key); });

  inFlightSignals.set(key, load);
  return load;
}

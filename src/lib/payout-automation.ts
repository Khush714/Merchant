import "server-only";

import { marketplaceFetch } from "@/lib/marketplace-bridge";
import { ApiError } from "@/lib/server";
import {
  normalizePayoutChecksum,
  normalizePayoutCycle,
  normalizePayoutEnabled,
  normalizePayoutReference,
  parsePayoutBatch,
  parsePayoutBatchList,
  parsePayoutPreview,
  parsePayoutSettings,
  PayoutAutomationPayloadError,
  type PayoutAutomationDto,
  type PayoutBatchDto,
  type PayoutCycle,
  type PayoutSettingsDto,
} from "@/lib/payout-automation-payload";

const TIMEOUT_MS = 15_000;
const NO_STORE = { headers: { "Cache-Control": "no-store" } } as const;

function upstream<T>(work: () => T): T {
  try { return work(); }
  catch (error) {
    if (error instanceof PayoutAutomationPayloadError) throw new ApiError(error.message, 502);
    throw error;
  }
}

function local<T>(work: () => T): T {
  try { return work(); }
  catch (error) {
    if (error instanceof PayoutAutomationPayloadError) throw new ApiError(error.message, 400);
    throw error;
  }
}

/** Read the owner's cadence and the exact money preview from authoritative Marketplace. */
export async function getPayoutAutomation(businessId: string): Promise<PayoutAutomationDto> {
  const [settingsPayload, previewPayload, batchesPayload] = await Promise.all([
    marketplaceFetch(businessId, "/api/integration/merchant/payout-settings", { signal: AbortSignal.timeout(TIMEOUT_MS) }, "settlements.read"),
    marketplaceFetch(businessId, "/api/integration/merchant/payouts/preview", { signal: AbortSignal.timeout(TIMEOUT_MS) }, "settlements.read"),
    marketplaceFetch(businessId, "/api/integration/merchant/payouts/batches", { signal: AbortSignal.timeout(TIMEOUT_MS) }, "settlements.read"),
  ]);
  const settings = upstream(() => parsePayoutSettings(settingsPayload));
  const preview = upstream(() => parsePayoutPreview(previewPayload));
  const batches = upstream(() => parsePayoutBatchList(batchesPayload));
  return {
    settings,
    preview,
    batches,
    notice: preview.notice || "Preview only. No bank transfer has been created.",
  };
}

/** Changing the cadence affects future previews; it never moves money. */
export async function updatePayoutSettings(
  businessId: string,
  input: { cycle: unknown; enabled: unknown },
): Promise<PayoutSettingsDto> {
  const cycle = local(() => normalizePayoutCycle(input.cycle));
  const enabled = local(() => normalizePayoutEnabled(input.enabled));
  const payload = await marketplaceFetch(businessId, "/api/integration/merchant/payout-settings", {
    method: "POST",
    body: JSON.stringify({ cycle, enabled } satisfies { cycle: PayoutCycle; enabled: boolean }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }, "finance.write");
  return upstream(() => parsePayoutSettings(payload));
}

/** Freeze the closed window as an immutable preview batch. No money moves here. */
export async function createPayoutBatch(businessId: string): Promise<PayoutBatchDto> {
  const payload = await marketplaceFetch(businessId, "/api/integration/merchant/payouts/batches", {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }, "finance.write");
  return upstream(() => parsePayoutBatch(payload));
}

/** Send back the exact checksum the owner saw. Marketplace reprices before queueing. */
export async function approvePayoutBatch(
  businessId: string,
  rawReference: unknown,
  rawChecksum: unknown,
): Promise<PayoutBatchDto> {
  const reference = local(() => normalizePayoutReference(rawReference));
  const checksum = local(() => normalizePayoutChecksum(rawChecksum));
  const payload = await marketplaceFetch(businessId, `/api/integration/merchant/payouts/batches/${reference}/approve`, {
    method: "POST",
    body: JSON.stringify({ checksum }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }, "finance.write");
  return upstream(() => parsePayoutBatch(payload));
}

export { NO_STORE as PAYOUT_AUTOMATION_NO_STORE };

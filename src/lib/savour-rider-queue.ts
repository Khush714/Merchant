import "server-only";

import { randomUUID } from "node:crypto";
import { pool } from "@/db";
import type { SavourRiderDeliveryInput } from "@/lib/savour-rider-core";
import {
  attemptSavourRiderDispatch,
  attemptSavourRiderReady,
  type SavourRiderHandshake,
} from "@/lib/savour-rider";
import { markMarketplaceOrderRiderManaged } from "@/lib/marketplace-bridge";

type RiderJobAction = "dispatch" | "ready";

type RiderJobPayload = {
  restaurantId: string;
  marketplaceLinked: boolean;
  delivery: SavourRiderDeliveryInput | undefined;
};

type RiderJobRow = {
  id: string;
  order_id: string;
  business_id: string;
  action: RiderJobAction;
  attempts: number;
  max_attempts: number;
  locked_by: string;
  payload: RiderJobPayload;
};

type MarkerJobRow = {
  id: string;
  order_id: string;
  business_id: string;
  marketplace_delivery_task_id: string | null;
  marketplace_marker_attempts: number;
  marketplace_marker_max_attempts: number;
  marketplace_marker_locked_by: string;
};

const STALE_LOCK_SECONDS = 90;
const MAX_JOBS_PER_RUN = 10;

function retryDelay(attempts: number) {
  return Math.min(900, 15 * (2 ** Math.max(0, attempts - 1)));
}

function validPayload(value: unknown): value is RiderJobPayload {
  if (!value || typeof value !== "object") return false;
  const payload = value as Partial<RiderJobPayload>;

  if (
    typeof payload.restaurantId !== "string"
    || payload.restaurantId.length === 0
    || typeof payload.marketplaceLinked !== "boolean"
  ) return false;

  if (payload.delivery === undefined) return true;
  if (!payload.delivery || typeof payload.delivery !== "object") return false;

  return typeof payload.delivery.orderId === "string"
    && typeof payload.delivery.restaurantId === "string";
}

export async function enqueueSavourRiderJob(input: {
  orderId: string;
  businessId: string;
  action: RiderJobAction;
  restaurantId: string;
  marketplaceLinked: boolean;
  delivery: SavourRiderDeliveryInput | undefined;
}): Promise<{ jobId: string; status: string }> {
  const dedupeKey = `rider:${input.orderId}:${input.action}`;
  const payload: RiderJobPayload = {
    restaurantId: input.restaurantId,
    marketplaceLinked: input.marketplaceLinked,
    delivery: input.delivery,
  };

  const result = await pool.query<{ id: string; status: string }>(
    `INSERT INTO savour_rider_jobs
      (dedupe_key, order_id, business_id, action, payload)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     ON CONFLICT (dedupe_key)
     DO UPDATE SET updated_at = now()
     RETURNING id, status`,
    [dedupeKey, input.orderId, input.businessId, input.action, JSON.stringify(payload)],
  );

  const row = result.rows[0];
  if (!row) throw new Error("Rider queue insert returned no job.");
  return { jobId: row.id, status: row.status };
}

async function claimNextJob(workerId: string): Promise<RiderJobRow | null> {
  await pool.query(
    `UPDATE savour_rider_jobs
       SET status = 'failed',
           last_error = COALESCE(last_error, 'Worker lease expired at retry limit'),
           locked_at = NULL,
           locked_by = NULL,
           updated_at = now()
     WHERE status = 'processing'
       AND locked_at < now() - ($1 * interval '1 second')
       AND attempts >= max_attempts`,
    [STALE_LOCK_SECONDS],
  );

  const result = await pool.query<RiderJobRow>(
    `WITH candidate AS (
       SELECT j.id
       FROM savour_rider_jobs j
       WHERE j.attempts < j.max_attempts
         AND (
           (j.status = 'pending' AND j.next_attempt_at <= now())
           OR
           (j.status = 'processing'
             AND j.locked_at < now() - ($1 * interval '1 second'))
         )
         AND (
           j.action <> 'ready'
           OR NOT EXISTS (
             SELECT 1
             FROM savour_rider_jobs d
             WHERE d.order_id = j.order_id
               AND d.action = 'dispatch'
               AND d.status IN ('pending', 'processing')
           )
         )
       ORDER BY j.created_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE savour_rider_jobs j
        SET status = 'processing',
            attempts = j.attempts + 1,
            locked_at = now(),
            locked_by = $2,
            updated_at = now()
       FROM candidate
      WHERE j.id = candidate.id
     RETURNING j.id, j.order_id, j.business_id, j.action,
               j.attempts, j.max_attempts, j.locked_by, j.payload`,
    [STALE_LOCK_SECONDS, workerId],
  );

  return result.rows[0] ?? null;
}

async function finishJob(
  job: RiderJobRow,
  outcome: SavourRiderHandshake,
  permanentFailure = false,
): Promise<"completed" | "failed" | "retried" | "stale"> {
  if (outcome.ok) {
    const result = await pool.query(
      `UPDATE savour_rider_jobs
          SET status = 'completed',
              completed_at = now(),
              last_error = NULL,
              marketplace_marker_status = CASE
                WHEN (payload->>'marketplaceLinked')::boolean = true
                  THEN 'pending'
                ELSE 'not_required'
              END,
              marketplace_marker_next_attempt_at = CASE
                WHEN (payload->>'marketplaceLinked')::boolean = true
                  THEN now()
                ELSE NULL
              END,
              marketplace_delivery_task_id = $3,
              locked_at = NULL,
              locked_by = NULL,
              updated_at = now()
        WHERE id = $1 AND status = 'processing' AND locked_by = $2`,
      [job.id, job.locked_by, outcome.deliveryTaskId ?? null],
    );

    return result.rowCount === 1 ? "completed" : "stale";
  }

  const terminal = permanentFailure || job.attempts >= job.max_attempts;
  const delaySeconds = retryDelay(job.attempts);
  const message = `${outcome.reason}${outcome.stage ? ` at ${outcome.stage}` : ""}${outcome.statusCode ? ` (HTTP ${outcome.statusCode})` : ""}`;

  const result = await pool.query(
    `UPDATE savour_rider_jobs
        SET status = $3,
            last_error = $4,
            next_attempt_at = CASE
              WHEN $3 = 'pending' THEN now() + ($5 * interval '1 second')
              ELSE next_attempt_at
            END,
            locked_at = NULL,
            locked_by = NULL,
            updated_at = now()
      WHERE id = $1 AND status = 'processing' AND locked_by = $2`,
    [job.id, job.locked_by, terminal ? "failed" : "pending", message, delaySeconds],
  );

  if (result.rowCount !== 1) return "stale";
  return terminal ? "failed" : "retried";
}
async function claimNextMarker(workerId: string): Promise<MarkerJobRow | null> {
  await pool.query(
    `UPDATE savour_rider_jobs
        SET marketplace_marker_status = 'failed',
            marketplace_marker_last_error = COALESCE(
              marketplace_marker_last_error,
              'Marketplace marker lease expired at retry limit'
            ),
            marketplace_marker_locked_at = NULL,
            marketplace_marker_locked_by = NULL,
            updated_at = now()
      WHERE status = 'completed'
        AND marketplace_marker_status = 'processing'
        AND marketplace_marker_locked_at < now() - ($1 * interval '1 second')
        AND marketplace_marker_attempts >= marketplace_marker_max_attempts`,
    [STALE_LOCK_SECONDS],
  );

  const result = await pool.query<MarkerJobRow>(
    `WITH candidate AS (
       SELECT id
       FROM savour_rider_jobs
       WHERE status = 'completed'
         AND marketplace_marker_attempts < marketplace_marker_max_attempts
         AND (
           (marketplace_marker_status = 'pending'
             AND marketplace_marker_next_attempt_at <= now())
           OR
           (marketplace_marker_status = 'processing'
             AND marketplace_marker_locked_at < now() - ($1 * interval '1 second'))
         )
       ORDER BY marketplace_marker_next_attempt_at ASC NULLS FIRST, created_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE savour_rider_jobs j
        SET marketplace_marker_status = 'processing',
            marketplace_marker_attempts = j.marketplace_marker_attempts + 1,
            marketplace_marker_locked_at = now(),
            marketplace_marker_locked_by = $2,
            updated_at = now()
       FROM candidate
      WHERE j.id = candidate.id
     RETURNING j.id, j.order_id, j.business_id,
               j.marketplace_delivery_task_id,
               j.marketplace_marker_attempts,
               j.marketplace_marker_max_attempts,
               j.marketplace_marker_locked_by`,
    [STALE_LOCK_SECONDS, workerId],
  );

  return result.rows[0] ?? null;
}

async function finishMarker(job: MarkerJobRow, error?: unknown, isFailure = false) {
  if (!isFailure) {
    const result = await pool.query(
      `UPDATE savour_rider_jobs
          SET marketplace_marker_status = 'completed',
              marketplace_marker_completed_at = now(),
              marketplace_marker_last_error = NULL,
              marketplace_marker_locked_at = NULL,
              marketplace_marker_locked_by = NULL,
              updated_at = now()
        WHERE id = $1
          AND status = 'completed'
          AND marketplace_marker_status = 'processing'
          AND marketplace_marker_locked_by = $2`,
      [job.id, job.marketplace_marker_locked_by],
    );
    return result.rowCount === 1 ? "completed" as const : "stale" as const;
  }

  const terminal = job.marketplace_marker_attempts >= job.marketplace_marker_max_attempts;
  const delaySeconds = retryDelay(job.marketplace_marker_attempts);
  const message = error instanceof Error
    ? error.message.slice(0, 500)
    : "Unknown Marketplace marker error";

  const result = await pool.query(
    `UPDATE savour_rider_jobs
        SET marketplace_marker_status = $3,
            marketplace_marker_last_error = $4,
            marketplace_marker_next_attempt_at = CASE
              WHEN $3 = 'pending' THEN now() + ($5 * interval '1 second')
              ELSE marketplace_marker_next_attempt_at
            END,
            marketplace_marker_locked_at = NULL,
            marketplace_marker_locked_by = NULL,
            updated_at = now()
      WHERE id = $1
        AND status = 'completed'
        AND marketplace_marker_status = 'processing'
        AND marketplace_marker_locked_by = $2`,
    [
      job.id,
      job.marketplace_marker_locked_by,
      terminal ? "failed" : "pending",
      message,
      delaySeconds,
    ],
  );

  if (result.rowCount !== 1) return "stale" as const;
  return terminal ? "failed" as const : "retried" as const;
}
export async function runSavourRiderQueue(limit = MAX_JOBS_PER_RUN) {
  const workerId = `merchant-${randomUUID()}`;
  const batchLimit = Math.min(Math.max(1, limit), MAX_JOBS_PER_RUN);

  let processed = 0;
  let completed = 0;
  let retried = 0;
  let failed = 0;
  let markerProcessed = 0;
  let markerCompleted = 0;
  let markerRetried = 0;
  let markerFailed = 0;

  async function processRiderJob(job: RiderJobRow) {
    processed += 1;

    try {
      if (!validPayload(job.payload)) {
        const result = await finishJob(job, { ok: false, reason: "missing_delivery_data" }, true);
        if (result === "failed") failed += 1;
        else if (result === "retried") retried += 1;
        return;
      }

      const input = {
        orderId: job.order_id,
        businessId: job.business_id,
        restaurantId: job.payload.restaurantId,
        delivery: job.payload.delivery,
      };

      const outcome = job.action === "dispatch"
        ? await attemptSavourRiderDispatch(undefined, input)
        : await attemptSavourRiderReady(undefined, input);

      const result = await finishJob(job, outcome);
      if (result === "completed") completed += 1;
      else if (result === "failed") failed += 1;
      else if (result === "retried") retried += 1;
    } catch (error) {
      const terminal = job.attempts >= job.max_attempts;
      const message = error instanceof Error
        ? error.message.slice(0, 500)
        : "Unknown Rider worker error";

      const result = await pool.query(
        `UPDATE savour_rider_jobs
            SET status = $3,
                last_error = $4,
                next_attempt_at = CASE
                  WHEN $3 = 'pending' THEN now() + ($5 * interval '1 second')
                  ELSE next_attempt_at
                END,
                locked_at = NULL,
                locked_by = NULL,
                updated_at = now()
          WHERE id = $1 AND status = 'processing' AND locked_by = $2`,
        [job.id, job.locked_by, terminal ? "failed" : "pending", message, retryDelay(job.attempts)],
      );

      if (result.rowCount === 1) {
        if (terminal) failed += 1;
        else retried += 1;
      }
    }
  }
  async function processMarkerJob(job: MarkerJobRow) {
    markerProcessed += 1;
    processed += 1;

    try {
      await markMarketplaceOrderRiderManaged({
        businessId: job.business_id,
        orderCode: job.order_id,
        deliveryTaskId: job.marketplace_delivery_task_id ?? undefined,
      });

      const result = await finishMarker(job);
      if (result === "completed") {
        markerCompleted += 1;
        completed += 1;
      }
    } catch (error) {
      const result = await finishMarker(job, error, true);
      if (result === "failed") {
        markerFailed += 1;
        failed += 1;
      } else if (result === "retried") {
        markerRetried += 1;
        retried += 1;
      }
    }
  }

  for (let index = 0; index < batchLimit; index += 1) {
    const preferMarker = index % 2 === 1;

    if (preferMarker) {
      const marker = await claimNextMarker(workerId);
      if (marker) {
        await processMarkerJob(marker);
        continue;
      }

      const riderJob = await claimNextJob(workerId);
      if (riderJob) {
        await processRiderJob(riderJob);
        continue;
      }
    } else {
      const riderJob = await claimNextJob(workerId);
      if (riderJob) {
        await processRiderJob(riderJob);
        continue;
      }

      const marker = await claimNextMarker(workerId);
      if (marker) {
        await processMarkerJob(marker);
        continue;
      }
    }

    break;
  }

  return {
    processed,
    completed,
    retried,
    failed,
    markerProcessed,
    markerCompleted,
    markerRetried,
    markerFailed,
  };
}


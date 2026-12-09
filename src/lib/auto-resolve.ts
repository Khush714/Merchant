import "server-only";

import { and, asc, eq, gte, isNull, lt, lte, or } from "drizzle-orm";
import { db } from "@/db";
import { autoResolutionIncidents, businesses, customerNotifications } from "@/db/schema";
import {
  MAX_AUTO_RESOLVE_ATTEMPTS, incidentFingerprint, nextAttemptAt, playbookForEvent,
  type AutoResolveEvent, type AutoResolveOutcome, type AutoResolvePlaybook, type ParsedIncident,
} from "@/lib/auto-resolve-core";
import {
  isKnownNotificationDetail, notificationDedupeKey, type CustomerNotificationKind,
} from "@/lib/customer-notification-copy";
import { recordOrderNotification } from "@/lib/customer-notifications";
import { syncMarketplaceSettlements } from "@/lib/settlements";
import { checkSharedRateLimitStore, recordAudit } from "@/lib/server";
import { reconcileExpiredPause } from "@/lib/store-pause";
import { log, logError, warn } from "@/lib/telemetry";

type PlaybookResult = {
  status: "resolved" | "retry" | "escalated";
  reason: string;
};

export type AutoResolveResult = {
  ok: true;
  fingerprint: string;
  status: AutoResolveOutcome;
  playbook: AutoResolvePlaybook | "none";
  attempts: number;
  reason: string;
};

const NOTIFICATION_KINDS = new Set<CustomerNotificationKind>([
  "order_placed", "order_status", "delivery", "payment", "feedback_reply", "loyalty_earned",
]);
const HANDLED_STATUSES = new Set<AutoResolveOutcome>(["resolved", "escalated", "dry_run"]);
const STALE_CLAIM_MS = 120_000;
type IncidentRow = typeof autoResolutionIncidents.$inferSelect;

function enabled() {
  return (process.env.AUTO_RESOLVE_ENABLED ?? "").trim().toLowerCase() === "true";
}

function dryRun() {
  return (process.env.AUTO_RESOLVE_DRY_RUN ?? "").trim().toLowerCase() === "true";
}

async function runPlaybook(incident: ParsedIncident, playbook: AutoResolvePlaybook, attempts: number): Promise<PlaybookResult> {
  if (playbook === "triage_only") {
    return { status: "escalated", reason: "classified for human review; no automatic action is safe" };
  }

  if (playbook === "replay_notification") {
    const orderId = incident.orderId;
    const kind = String(incident.detail.kind ?? "");
    const detail = String(incident.detail.detail ?? "");
    if (!orderId || !NOTIFICATION_KINDS.has(kind as CustomerNotificationKind)) {
      return { status: "escalated", reason: "notification replay needs an orderId and a known kind" };
    }
    const notificationKind = kind as CustomerNotificationKind;
    // Never render arbitrary webhook text into customer copy: only the exact
    // details the app itself emits are replayable.
    if (!isKnownNotificationDetail(notificationKind, detail)) {
      return { status: "escalated", reason: "notification replay needs a known copy detail" };
    }
    await recordOrderNotification({ orderId, kind: notificationKind, detail });
    const dedupeKey = notificationDedupeKey(orderId, notificationKind, detail);
    const [row] = await db.select({ id: customerNotifications.id }).from(customerNotifications)
      .where(and(eq(customerNotifications.orderId, orderId), eq(customerNotifications.dedupeKey, dedupeKey)))
      .limit(1);
    return row
      ? { status: "resolved", reason: "notification row restored" }
      : { status: attempts < MAX_AUTO_RESOLVE_ATTEMPTS ? "retry" : "escalated", reason: "notification row still missing after replay" };
  }

  if (playbook === "retry_settlement_sync") {
    if (!incident.businessId) return { status: "escalated", reason: "settlement retry needs a businessId" };
    const result = await syncMarketplaceSettlements(incident.businessId, { force: true });
    return result.lastSyncedAt
      ? { status: "resolved", reason: `settlements synced (${result.applied} applied)` }
      : { status: "retry", reason: "settlement sync returned no fresh timestamp" };
  }

  if (playbook === "retry_pause_resume") {
    if (!incident.businessId) return { status: "escalated", reason: "pause resume needs a businessId" };
    const [business] = await db.select().from(businesses).where(eq(businesses.id, incident.businessId)).limit(1);
    if (!business) return { status: "escalated", reason: "business no longer exists" };
    if (!business.closureUntil || new Date(business.closureUntil).getTime() > Date.now()) {
      return { status: "resolved", reason: "pause already cleared or not yet due" };
    }
    const updated = await reconcileExpiredPause(business);
    return updated.closureUntil === null
      ? { status: "resolved", reason: "expired pause resumed upstream" }
      : { status: attempts < MAX_AUTO_RESOLVE_ATTEMPTS ? "retry" : "escalated", reason: "Marketplace still reports the pause" };
  }

  if (playbook === "verify_rate_limit_store") {
    return await checkSharedRateLimitStore()
      ? { status: "resolved", reason: "shared rate-limit store is healthy again" }
      : { status: "escalated", reason: "shared rate-limit store is unavailable; per-instance fallback remains active" };
  }

  return { status: "escalated", reason: "unknown playbook" };
}

async function execute(incident: ParsedIncident, playbook: AutoResolvePlaybook, attempts: number, fingerprint: string): Promise<PlaybookResult> {
  try {
    return await runPlaybook(incident, playbook, attempts);
  } catch (error) {
    // Never echo driver messages into the incident row; the fingerprint is enough
    // to correlate the retry with the original log event.
    logError("auto_resolve.playbook_failed", error, { event: incident.event, playbook, fingerprint, attempts });
    return { status: "retry", reason: "playbook failed; will retry with backoff" };
  }
}

function fromRow(row: IncidentRow, reason: string): AutoResolveResult {
  return {
    ok: true,
    fingerprint: row.fingerprint,
    status: row.status as AutoResolveOutcome,
    playbook: row.playbook as AutoResolvePlaybook,
    attempts: row.attempts,
    reason,
  };
}

/**
 * Intake for signed, normalised log-drain incidents. Replays are idempotent:
 * one row per occurrence fingerprint, bounded retries, a stale-claim timeout,
 * and no action outside the explicit playbook allowlist.
 */
export async function handleIncident(incident: ParsedIncident): Promise<AutoResolveResult> {
  const playbook = playbookForEvent(incident.event);
  const fingerprint = incidentFingerprint(incident);
  if (!enabled()) {
    return { ok: true, fingerprint, status: "ignored", playbook: "none", attempts: 0, reason: "auto-resolution is disabled" };
  }
  if (!playbook) {
    return { ok: true, fingerprint, status: "ignored", playbook: "none", attempts: 0, reason: "event is not allowlisted" };
  }

  const now = new Date();
  const [created] = await db.insert(autoResolutionIncidents).values({
    fingerprint,
    event: incident.event,
    playbook,
    status: "open",
    attempts: 0,
    lastOutcome: "received",
    businessId: incident.businessId,
    orderId: incident.orderId,
    requestId: incident.requestId || null,
    occurredAt: new Date(incident.occurredAt),
    detail: incident.detail,
    nextAttemptAt: null,
    resolvedAt: null,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing().returning();
  let row = created;
  if (!row) {
    const [existing] = await db.select().from(autoResolutionIncidents)
      .where(eq(autoResolutionIncidents.fingerprint, fingerprint)).limit(1);
    if (!existing) return { ok: true, fingerprint, status: "escalated", playbook, attempts: 0, reason: "incident row could not be loaded" };
    row = existing;
  }

  if (HANDLED_STATUSES.has(row.status as AutoResolveOutcome)) return fromRow(row, "already handled");
  const staleBefore = new Date(now.getTime() - STALE_CLAIM_MS);
  if (row.status === "running" && row.updatedAt && row.updatedAt.getTime() > staleBefore.getTime()) {
    return fromRow(row, "already in progress");
  }
  if (row.status === "retry" && row.nextAttemptAt && row.nextAttemptAt.getTime() > now.getTime()) {
    return fromRow(row, "backoff active");
  }

  const attempts = row.attempts + 1;
  const [claimed] = await db.update(autoResolutionIncidents)
    .set({ status: "running", attempts, nextAttemptAt: null, updatedAt: now })
    .where(and(
      eq(autoResolutionIncidents.id, row.id),
      eq(autoResolutionIncidents.attempts, row.attempts),
      lt(autoResolutionIncidents.attempts, MAX_AUTO_RESOLVE_ATTEMPTS),
      or(
        eq(autoResolutionIncidents.status, "open"),
        eq(autoResolutionIncidents.status, "retry"),
        and(eq(autoResolutionIncidents.status, "running"), lt(autoResolutionIncidents.updatedAt, staleBefore)),
      ),
      or(isNull(autoResolutionIncidents.nextAttemptAt), lt(autoResolutionIncidents.nextAttemptAt, now)),
    ))
    .returning();
  if (!claimed) {
    const [fresh] = await db.select().from(autoResolutionIncidents)
      .where(eq(autoResolutionIncidents.fingerprint, fingerprint)).limit(1);
    return fresh
      ? fromRow(fresh, row.attempts >= MAX_AUTO_RESOLVE_ATTEMPTS ? "attempt limit reached" : "claimed by another worker")
      : { ok: true, fingerprint, status: "escalated", playbook, attempts, reason: "incident row disappeared" };
  }

  if (dryRun()) {
    await db.update(autoResolutionIncidents)
      .set({ status: "dry_run", lastOutcome: "dry run; no action executed", updatedAt: new Date() })
      .where(eq(autoResolutionIncidents.id, claimed.id));
    await recordAudit({
      event: "auto_resolve.dry_run",
      outcome: "success",
      businessId: claimed.businessId,
      detail: { event: incident.event, playbook, fingerprint, attempts },
    });
    return { ok: true, fingerprint, status: "dry_run", playbook, attempts, reason: "dry run; no action executed" };
  }

  const result = await execute(incident, playbook, attempts, fingerprint);
  const finalStatus: AutoResolveOutcome = result.status === "resolved" ? "resolved"
    : result.status === "retry" && attempts < MAX_AUTO_RESOLVE_ATTEMPTS ? "retry" : "escalated";
  const resolvedAt = finalStatus === "resolved" ? new Date() : null;
  const nextAttempt = finalStatus === "retry" ? nextAttemptAt(attempts - 1, now.getTime()) : null;
  // A stale claim can be reclaimed while a slow playbook is still running. Only
  // the worker that still owns this exact claim may write the final outcome.
  const [updated] = await db.update(autoResolutionIncidents).set({
    status: finalStatus,
    lastOutcome: result.reason,
    nextAttemptAt: nextAttempt,
    resolvedAt,
    updatedAt: new Date(),
  }).where(and(
    eq(autoResolutionIncidents.id, claimed.id),
    eq(autoResolutionIncidents.status, "running"),
    eq(autoResolutionIncidents.attempts, claimed.attempts),
  )).returning({ id: autoResolutionIncidents.id });
  if (!updated) {
    const [fresh] = await db.select().from(autoResolutionIncidents)
      .where(eq(autoResolutionIncidents.fingerprint, fingerprint)).limit(1);
    warn("auto_resolve.claim_superseded", { event: incident.event, playbook, fingerprint, attempts });
    return fresh
      ? fromRow(fresh, "claim superseded by a newer attempt")
      : { ok: true, fingerprint, status: "escalated", playbook, attempts, reason: "incident row disappeared" };
  }

  await recordAudit({
    event: finalStatus === "escalated" ? "auto_resolve.escalated" : "auto_resolve.decision",
    outcome: finalStatus === "escalated" ? "failure" : "success",
    businessId: claimed.businessId,
    detail: { event: incident.event, playbook, fingerprint, attempts, status: finalStatus },
  });
  if (finalStatus === "resolved") log("auto_resolve.resolved", { event: incident.event, playbook, fingerprint, attempts });
  else if (finalStatus === "escalated") warn("auto_resolve.escalated", { event: incident.event, playbook, fingerprint, attempts });
  else log("auto_resolve.retry_scheduled", { event: incident.event, playbook, fingerprint, attempts });

  return { ok: true, fingerprint, status: finalStatus, playbook, attempts, reason: result.reason };
}

export type AutoResolveSweepResult = {
  scanned: number;
  resolved: number;
  retry: number;
  escalated: number;
  ignored: number;
  running: number;
  dry_run: number;
  errors: number;
};

/**
 * Minute-tick worker for incidents that asked for a bounded retry. It never
 * invents new work: every row already came from a signed incident and carries
 * the same scope used to derive its fingerprint.
 */
export async function runDueAutoResolutions(limit = 20): Promise<AutoResolveSweepResult> {
  const counts: AutoResolveSweepResult = {
    scanned: 0, resolved: 0, retry: 0, escalated: 0,
    ignored: 0, running: 0, dry_run: 0, errors: 0,
  };
  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_CLAIM_MS);

  const expired = await db.update(autoResolutionIncidents).set({
    status: "escalated",
    lastOutcome: "claim expired after the attempt limit",
    updatedAt: now,
  }).where(and(
    eq(autoResolutionIncidents.status, "running"),
    lt(autoResolutionIncidents.updatedAt, staleBefore),
    gte(autoResolutionIncidents.attempts, MAX_AUTO_RESOLVE_ATTEMPTS),
  )).returning({ id: autoResolutionIncidents.id });
  counts.escalated += expired.length;

  const rows = await db.select().from(autoResolutionIncidents)
    .where(and(
      lt(autoResolutionIncidents.attempts, MAX_AUTO_RESOLVE_ATTEMPTS),
      or(
        and(
          eq(autoResolutionIncidents.status, "retry"),
          lte(autoResolutionIncidents.nextAttemptAt, now),
        ),
        and(
          eq(autoResolutionIncidents.status, "running"),
          lt(autoResolutionIncidents.updatedAt, staleBefore),
        ),
      ),
    ))
    .orderBy(asc(autoResolutionIncidents.nextAttemptAt))
    .limit(Math.min(50, Math.max(1, limit)));

  counts.scanned = rows.length;
  for (const row of rows) {
    if (!playbookForEvent(row.event)) {
      counts.ignored += 1;
      continue;
    }
    const incident: ParsedIncident = {
      event: row.event as AutoResolveEvent,
      occurredAt: row.occurredAt?.toISOString() ?? now.toISOString(),
      requestId: row.requestId ?? "",
      businessId: row.businessId,
      orderId: row.orderId,
      detail: row.detail,
    };
    try {
      const result = await handleIncident(incident);
      counts[result.status] += 1;
    } catch (error) {
      counts.errors += 1;
      logError("auto_resolve.sweep_failed", error, {
        event: row.event,
        playbook: row.playbook,
        fingerprint: row.fingerprint,
        attempts: row.attempts,
      });
    }
  }
  return counts;
}

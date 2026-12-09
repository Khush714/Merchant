/**
 * Pure policy for event-driven auto-remediation. No database, Next.js or server
 * imports here so the exact allowlist, parser and retry rules can be tested
 * without credentials. Only explicitly named, reversible playbooks may act.
 */
import { createHash } from "node:crypto";
import { CONTROL_CHARS, isoTimestamp, UUID_PATTERN } from "./validation/primitives.ts";

export const AUTO_RESOLVE_EVENTS = {
  "customer_notification.record_failed": "replay_notification",
  "settlement.fetch_failed": "retry_settlement_sync",
  "settlement.invalid_payload": "retry_settlement_sync",
  "store_pause.auto_resume_failed": "retry_pause_resume",
  "rate_limit.store_fallback": "verify_rate_limit_store",
  "rate_limit.memory_fallback": "triage_only",
  "health.ready_database_failed": "triage_only",
  "health.ready_schema_failed": "triage_only",
  "audit.write_failed": "triage_only",
  "provider_event.rejected": "triage_only",
  "api.unhandled_error": "triage_only",
} as const;

export type AutoResolveEvent = keyof typeof AUTO_RESOLVE_EVENTS;
export type AutoResolvePlaybook = (typeof AUTO_RESOLVE_EVENTS)[AutoResolveEvent];
export type AutoResolveOutcome = "resolved" | "retry" | "escalated" | "ignored" | "running" | "dry_run";
export type IncidentDetail = Record<string, string | number | boolean | null>;

export type ParsedIncident = {
  event: AutoResolveEvent;
  occurredAt: string;
  requestId: string;
  businessId: string | null;
  orderId: string | null;
  detail: IncidentDetail;
};

export class IncidentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IncidentError";
  }
}

const EVENT_ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const SENSITIVE_KEY = /pass(word)?|secret|token|code|authorization|cookie|key|email|ip|address/i;

function text(value: unknown, label: string, max: number, pattern?: RegExp): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || CONTROL_CHARS.test(value)) {
    throw new IncidentError(`${label} is invalid.`);
  }
  const trimmed = value.trim();
  if (pattern && !pattern.test(trimmed)) throw new IncidentError(`${label} is invalid.`);
  return trimmed;
}

function optionalId(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new IncidentError(`${label} is invalid.`);
  return value;
}

/** Only bounded scalars survive, and secret-looking keys are redacted before persistence. */
export function safeIncidentDetail(value: unknown): IncidentDetail {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const safe: IncidentDetail = {};
  for (const [key, raw] of Object.entries(value).slice(0, 20)) {
    if (SENSITIVE_KEY.test(key)) {
      safe[key.slice(0, 40)] = "[redacted]";
    } else if (typeof raw === "string") {
      safe[key.slice(0, 40)] = CONTROL_CHARS.test(raw) ? "[redacted]" : raw.slice(0, 200);
    } else if (typeof raw === "number" && Number.isFinite(raw)) {
      safe[key.slice(0, 40)] = raw;
    } else if (typeof raw === "boolean" || raw === null) {
      safe[key.slice(0, 40)] = raw;
    }
  }
  return safe;
}

export function playbookForEvent(event: string): AutoResolvePlaybook | null {
  return Object.prototype.hasOwnProperty.call(AUTO_RESOLVE_EVENTS, event)
    ? AUTO_RESOLVE_EVENTS[event as AutoResolveEvent]
    : null;
}

/** A webhook from a log drain is accepted only when it matches this narrow contract. */
export function parseIncident(payload: unknown, now = Date.now()): ParsedIncident {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new IncidentError("Incident payload must be an object.");
  const body = payload as Record<string, unknown>;
  const event = text(body.event, "event", 80, EVENT_ID);
  const occurredAt = body.occurredAt === undefined
    ? new Date(now).toISOString()
    : isoTimestamp(body.occurredAt);
  if (!occurredAt) throw new IncidentError("occurredAt must be an ISO timestamp.");
  return {
    event: event as AutoResolveEvent,
    occurredAt,
    requestId: body.requestId === undefined ? "" : text(body.requestId, "requestId", 64, REQUEST_ID),
    businessId: optionalId(body.businessId, "businessId"),
    orderId: optionalId(body.orderId, "orderId"),
    detail: safeIncidentDetail(body.detail),
  };
}

/**
 * Stable replay key. A log event's requestId identifies one occurrence, so a
 * retried webhook for that occurrence collapses into one incident while a new
 * occurrence remains actionable. Events without a requestId fall back to an
 * hourly bucket so a malformed flood cannot create unbounded incident rows.
 */
export function incidentFingerprint(input: ParsedIncident): string {
  const detail = [input.detail.kind, input.detail.detail, input.detail.bucket, input.detail.page];
  const occurrence = input.requestId || input.detail.bucket
    || String(Math.floor(Date.parse(input.occurredAt) / 3_600_000));
  const scope = [input.event, input.businessId ?? "", input.orderId ?? "", occurrence, ...detail]
    .filter((value) => value !== "" && value !== undefined && value !== null)
    .join("|");
  return createHash("sha256").update(scope).digest("hex");
}

export const MAX_AUTO_RESOLVE_ATTEMPTS = 3;

/** 5s, 10s, 20s; capped and deterministic so a replay storm cannot hammer upstream. */
export function nextAttemptDelayMs(attempts: number): number {
  const completed = Math.max(0, Math.floor(attempts));
  return Math.min(20_000, 5_000 * 2 ** completed);
}

export function nextAttemptAt(attempts: number, now = Date.now()): Date {
  return new Date(now + nextAttemptDelayMs(attempts));
}

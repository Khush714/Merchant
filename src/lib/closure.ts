/**
 * Temporary closures and planned leave days.
 *
 * `isOpen` stays the merchant's base switch so a timed closure can expire on its
 * own. A closure window or a leave on today's India calendar date overlays that
 * base state; neither side of a paired listing cancels existing orders.
 */

export type ScheduledLeave = { date: string; reason: string };
export type ClosureState = {
  closed: boolean;
  /** Which overlay closed the store, so the UI can label it without guessing. */
  source: "open" | "switch" | "pause" | "leave";
  reason: string;
  until: string | null;
  leavesToday: ScheduledLeave[];
};

/** Quick-pause presets; the merchant may still type a custom reason. */
export const QUICK_PAUSE_REASONS = ["Low staff", "Peak rush", "Private event", "Equipment down", "Other"] as const;
export const QUICK_PAUSE_MINUTES = [30, 60, 120] as const;
const MIN_PAUSE_MINUTES = 5;
const MAX_PAUSE_MINUTES = 30 * 24 * 60;

export type ClosureAwareBusiness = {
  isOpen: boolean;
  closureReason?: string | null;
  closureUntil?: string | Date | null;
  scheduledLeaves?: ScheduledLeave[] | null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const MAX_REASON = 120;
const MAX_LEAVE_REASON = 80;
const MAX_LEAVES = 60;
const MAX_CLOSURE_MS = 30 * 86_400_000;

export const indiaDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
});
const reopenFormatter = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});
export function indiaDate(now = new Date()): string {
  return indiaDateFormatter.format(now);
}

export function cleanClosureReason(value: unknown, max = MAX_REASON): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new Error("Enter a valid reason.");
  const reason = value.trim().slice(0, max);
  if (CONTROL.test(reason)) throw new Error("Enter a valid reason.");
  return reason;
}

/** Quick-pause duration, resolved on the server so a slow client cannot extend it. */
export function parseQuickPauseMinutes(value: unknown, now = new Date()): string {
  if (typeof value !== "number" || !Number.isInteger(value)) throw new Error("Choose a valid pause length.");
  if (value < MIN_PAUSE_MINUTES || value > MAX_PAUSE_MINUTES) throw new Error(`Choose a pause between ${MIN_PAUSE_MINUTES} minutes and 30 days.`);
  const until = parseClosureUntil(new Date(now.getTime() + value * 60_000).toISOString(), now);
  if (!until) throw new Error("Choose a reopening time in the future.");
  return until;
}

/** Returns a canonical ISO stamp for a future closure end, or null to clear it. */
export function parseClosureUntil(value: unknown, now = new Date()): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new Error("Choose a valid reopening time.");
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time <= now.getTime()) throw new Error("Choose a reopening time in the future.");
  if (time > now.getTime() + MAX_CLOSURE_MS) throw new Error("Temporary closures can last at most 30 days.");
  return new Date(time).toISOString();
}

function validDate(value: unknown): string {
  if (typeof value !== "string" || !DATE.test(value)) throw new Error("Choose valid leave dates.");
  const [year, month, day] = value.split("-").map(Number);
  const stamp = Date.UTC(year, month - 1, day);
  const check = new Date(stamp);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) {
    throw new Error("Choose valid leave dates.");
  }
  return value;
}

/** Deduplicates by date and refuses oversized or malformed leave lists. */
export function parseScheduledLeaves(value: unknown): ScheduledLeave[] {
  if (!Array.isArray(value)) throw new Error("Invalid leave schedule.");
  if (value.length > MAX_LEAVES) throw new Error(`Keep at most ${MAX_LEAVES} leave days.`);
  const seen = new Set<string>();
  const leaves: ScheduledLeave[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Invalid leave day.");
    const row = entry as Record<string, unknown>;
    const date = validDate(row.date);
    if (seen.has(date)) continue;
    seen.add(date);
    leaves.push({ date, reason: cleanClosureReason(row.reason, MAX_LEAVE_REASON) });
  }
  return leaves.sort((a, b) => a.date.localeCompare(b.date));
}

/** A timed pause that has not lapsed yet, regardless of the base switch. */
export function activePauseUntil(business: ClosureAwareBusiness, now = new Date()): string | null {
  const stamp = business.closureUntil ? new Date(business.closureUntil) : null;
  if (!stamp || Number.isNaN(stamp.getTime()) || stamp.getTime() <= now.getTime()) return null;
  return stamp.toISOString();
}

/** Effective state for the current moment, including auto-expiring closures. */
export function closureState(business: ClosureAwareBusiness, now = new Date()): ClosureState {
  const today = indiaDate(now);
  const leavesToday = (business.scheduledLeaves ?? []).filter((leave) => leave?.date === today);
  const pauseUntil = activePauseUntil(business, now);
  const timedClosure = pauseUntil !== null;
  const reason = timedClosure
    ? business.closureReason || "Closed temporarily"
    : leavesToday[0]?.reason || business.closureReason || "Closed right now";
  const source: ClosureState["source"] = !business.isOpen ? "switch"
    : timedClosure ? "pause"
      : leavesToday.length > 0 ? "leave" : "open";
  return {
    closed: source !== "open",
    source,
    reason,
    until: pauseUntil,
    leavesToday,
  };
}

/** Customer-facing copy: never exposes the merchant's internal reason. */
export function closedNotice(state: ClosureState): string {
  if (!state.closed) return "";
  if (!state.until) return "Not accepting new orders right now. Check back soon.";
  const reopen = reopenFormatter.format(new Date(state.until));
  return `Not accepting new orders right now. Back around ${reopen} IST.`;
}

/**
 * Small, dependency-free validation primitives shared by payload parsers and route guards.
 *
 * These helpers deliberately do not throw: each parser keeps its own error class and
 * message format. Centralising only the mechanics avoids the copy-paste drift that
 * previously left the UUID and control-character rules repeated across the codebase.
 */

/** Canonical UUID shape used for every persisted identifier. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** All C0 controls plus DEL. Suitable for single-line transport fields. */
export const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Controls excluding newline, carriage return and tab. Suitable for customer-authored multiline text. */
export const NON_WHITESPACE_CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function hasControlChars(value: string, preserveWhitespace = false): boolean {
  return (preserveWhitespace ? NON_WHITESPACE_CONTROL_CHARS : CONTROL_CHARS).test(value);
}

export function isSafeIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** Returns a normalised ISO timestamp, or `null` when the value is not parseable. */
export function isoTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

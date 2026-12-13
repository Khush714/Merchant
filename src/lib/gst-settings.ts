import type { GstRateBps, GstSettings, GstSettingsInput } from "@/lib/types";

/** GSTIN structure only; this does not claim registry verification. */
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const GST_RATE_BPS = [0, 500, 1200, 1800, 2800] as const satisfies readonly GstRateBps[];
export const HSN_SAC_PATTERN = /^\d{4,8}$/;
export const DEFAULT_GST_SETTINGS: GstSettings = {
  gstRegistered: false,
  gstin: "",
  gstStateCode: "",
  gstRateBps: 500,
  gstInclusive: false,
  hsnSacCode: "996331",
};

export class GstSettingsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GstSettingsValidationError";
  }
}

function invalid(message: string): never {
  throw new GstSettingsValidationError(message);
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("GST settings must be an object.");
  return value as Record<string, unknown>;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") invalid(`${label} must be true or false.`);
  return value;
}

/** The Marketplace derives the same value; the browser never submits a separate state code. */
export function gstStateCodeFromGstin(value: string): string {
  const normalized = value.trim().toUpperCase();
  return /^[0-9]{2}/.test(normalized) ? normalized.slice(0, 2) : "";
}

export function normalizeGstinForSettings(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") invalid("GSTIN must be text.");
  const gstin = value.replace(/[\s-]/g, "").toUpperCase();
  if (gstin && !GSTIN_PATTERN.test(gstin)) invalid("Enter a valid 15-character GSTIN.");
  return gstin;
}

/** Validate the complete write payload and derive the read-only state code. */
export function normalizeGstSettings(value: unknown): GstSettings {
  const input = object(value);
  const gstRegistered = boolean(input.gstRegistered, "GST registration");
  // Marketplace clears registered tax identity and restores its defaults when GST is off.
  if (!gstRegistered) return { ...DEFAULT_GST_SETTINGS };
  const gstin = normalizeGstinForSettings(input.gstin);
  if (!gstin) invalid("Add a GSTIN or turn off GST registration.");
  if (typeof input.gstRateBps !== "number" || !Number.isSafeInteger(input.gstRateBps)
    || !(GST_RATE_BPS as readonly number[]).includes(input.gstRateBps)) {
    invalid("Choose a standard GST rate: 0%, 5%, 12%, 18% or 28%.");
  }
  const gstInclusive = boolean(input.gstInclusive, "GST price treatment");
  if (input.hsnSacCode !== undefined && input.hsnSacCode !== null && typeof input.hsnSacCode !== "string") {
    invalid("HSN / SAC code must be text.");
  }
  const hsnSacCode = typeof input.hsnSacCode === "string" ? input.hsnSacCode.trim() : "";
  if (!HSN_SAC_PATTERN.test(hsnSacCode)) invalid("Enter a 4 to 8 digit HSN / SAC code.");
  return {
    gstRegistered,
    gstin,
    gstStateCode: gstStateCodeFromGstin(gstin),
    gstRateBps: input.gstRateBps as GstRateBps,
    gstInclusive,
    hsnSacCode,
  };
}

/** Only writable fields cross the integration boundary; gstStateCode stays derived. */
export function gstSettingsPayload(settings: GstSettings): GstSettingsInput {
  return {
    gstRegistered: settings.gstRegistered,
    gstin: settings.gstin,
    gstRateBps: settings.gstRateBps,
    gstInclusive: settings.gstInclusive,
    hsnSacCode: settings.hsnSacCode,
  };
}

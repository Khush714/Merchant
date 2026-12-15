/**
 * Pure validation for the Marketplace owner-payout contract. No DB, network or
 * secrets here: routes and the UI share these shapes, and bad upstream data is
 * rejected before it can be shown as money.
 */

export class PayoutAutomationPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayoutAutomationPayloadError";
  }
}

export const PAYOUT_CYCLES = ["weekly", "fortnightly", "monthly"] as const;
export type PayoutCycle = (typeof PAYOUT_CYCLES)[number];

export type PayoutSettingsDto = {
  cycle: PayoutCycle;
  enabled: boolean;
  updatedAt: string | null;
};

export type PayoutPreviewDto = {
  settings: PayoutSettingsDto;
  window: { cycle: PayoutCycle; periodStart: string; periodEnd: string; idempotencyKey: string };
  available: boolean;
  overflow: boolean;
  notice: string;
  totals: {
    grossPaise: number;
    commissionPaise: number;
    refundPaise: number;
    adjustmentPaise: number;
    netPaise: number;
    lineCount: number;
  };
  checksum: string;
  exclusions: { settlementExternalId: string; reason: string }[];
};

export type PayoutBatchDto = {
  reference: string;
  cycle: PayoutCycle;
  status: string;
  periodStart: string;
  periodEnd: string;
  idempotencyKey: string;
  checksum: string;
  netPaise: number;
  lineCount: number;
  approvedAt: string | null;
  paidAt: string | null;
  createdAt: string;
  notice: string;
  lines: { settlementExternalId: string; amountPaise: number }[];
};

export type PayoutAutomationDto = {
  settings: PayoutSettingsDto;
  preview: PayoutPreviewDto | null;
  batches: PayoutBatchDto[];
  notice: string;
};

const MAX_LINES = 5_000;
const CHECKSUM = /^[a-f0-9]{32}$/;
const REFERENCE = /^pb_[a-f0-9]{24}$/;

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PayoutAutomationPayloadError(`${label} is invalid.`);
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, max: number, required = false): string {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new PayoutAutomationPayloadError(`${label} is invalid.`);
  }
  const clean = value.trim();
  if (required && !clean) throw new PayoutAutomationPayloadError(`${label} is required.`);
  return clean;
}

function integer(value: unknown, label: string, min = 0, max = 2_147_483_647): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new PayoutAutomationPayloadError(`${label} is invalid.`);
  }
  return value;
}

function iso(value: unknown, label: string, nullable = false): string | null {
  if (nullable && (value === null || value === undefined)) return null;
  if (typeof value !== "string" || Number.isNaN(new Date(value).getTime())) {
    throw new PayoutAutomationPayloadError(`${label} is invalid.`);
  }
  return new Date(value).toISOString();
}

export function normalizePayoutCycle(value: unknown): PayoutCycle {
  const cycle = text(value, "payout cycle", 20, true).toLowerCase();
  if (!(PAYOUT_CYCLES as readonly string[]).includes(cycle)) {
    throw new PayoutAutomationPayloadError("Choose weekly, fortnightly or monthly payouts.");
  }
  return cycle as PayoutCycle;
}

export function normalizePayoutEnabled(value: unknown): boolean {
  if (typeof value !== "boolean") throw new PayoutAutomationPayloadError("Payout enabled must be true or false.");
  return value;
}

export function normalizePayoutChecksum(value: unknown): string {
  const checksum = text(value, "payout checksum", 32, true).toLowerCase();
  if (!CHECKSUM.test(checksum)) throw new PayoutAutomationPayloadError("Invalid payout checksum.");
  return checksum;
}

export function normalizePayoutReference(value: unknown): string {
  const reference = text(value, "payout reference", 64, true).toLowerCase();
  if (!REFERENCE.test(reference)) throw new PayoutAutomationPayloadError("Invalid payout reference.");
  return reference;
}

function parseSettingsValue(value: unknown): PayoutSettingsDto {
  const row = object(value, "Payout settings");
  return {
    cycle: normalizePayoutCycle(row.cycle),
    enabled: normalizePayoutEnabled(row.enabled),
    updatedAt: iso(row.updatedAt, "updatedAt", true),
  };
}

export function parsePayoutSettings(payload: unknown): PayoutSettingsDto {
  const root = object(payload, "Payout settings response");
  if (root.ok === false) throw new PayoutAutomationPayloadError("Marketplace refused the payout settings request.");
  return parseSettingsValue(root.settings);
}

export function parsePayoutPreview(payload: unknown): PayoutPreviewDto {
  const root = object(payload, "Payout preview response");
  if (root.ok === false) throw new PayoutAutomationPayloadError("Marketplace refused the payout preview.");
  const settings = parseSettingsValue(root.settings);
  const window = object(root.window, "Payout window");
  const preview = object(root.preview, "Payout preview");
  const totals = object(preview.totals, "Payout totals");
  const exclusionsRaw = preview.exclusions ?? [];
  if (!Array.isArray(exclusionsRaw) || exclusionsRaw.length > 50) throw new PayoutAutomationPayloadError("Payout exclusions are invalid.");
  const linesRaw = preview.lines;
  if (!Array.isArray(linesRaw) || linesRaw.length > MAX_LINES) throw new PayoutAutomationPayloadError("Payout preview exceeds the pricing limit.");

  return {
    settings,
    window: {
      cycle: normalizePayoutCycle(window.cycle),
      periodStart: iso(window.periodStart, "periodStart")!,
      periodEnd: iso(window.periodEnd, "periodEnd")!,
      idempotencyKey: text(window.idempotencyKey, "payout idempotency key", 80, true),
    },
    available: typeof root.available === "boolean" ? root.available : false,
    overflow: typeof root.overflow === "boolean" ? root.overflow : true,
    notice: text(root.notice ?? "", "payout notice", 300),
    totals: {
      grossPaise: integer(totals.grossPaise, "grossPaise"),
      commissionPaise: integer(totals.commissionPaise, "commissionPaise"),
      refundPaise: integer(totals.refundPaise, "refundPaise"),
      adjustmentPaise: integer(totals.adjustmentPaise, "adjustmentPaise"),
      netPaise: integer(totals.netPaise, "netPaise"),
      lineCount: integer(totals.lineCount, "lineCount", 0, MAX_LINES),
    },
    checksum: normalizePayoutChecksum(preview.checksum),
    exclusions: exclusionsRaw.map((entry) => {
      const row = object(entry, "Payout exclusion");
      return {
        settlementExternalId: text(row.settlementExternalId, "settlementExternalId", 128, true),
        reason: text(row.reason, "exclusion reason", 40, true),
      };
    }),
  };
}


export function parsePayoutBatchList(payload: unknown): PayoutBatchDto[] {
  const root = object(payload, "Payout batch history response");
  if (root.ok === false) throw new PayoutAutomationPayloadError("Marketplace refused the payout batch history request.");
  if (!Array.isArray(root.batches) || root.batches.length > 100) {
    throw new PayoutAutomationPayloadError("Payout batch history is invalid.");
  }
  return root.batches.map((batch) => parsePayoutBatch({ batch }));
}
export function parsePayoutBatch(payload: unknown): PayoutBatchDto {
  const root = object(payload, "Payout batch response");
  if (root.ok === false) throw new PayoutAutomationPayloadError("Marketplace refused the payout batch request.");
  const batch = object(root.batch, "Payout batch");
  const linesRaw = batch.lines ?? [];
  if (!Array.isArray(linesRaw) || linesRaw.length > MAX_LINES) throw new PayoutAutomationPayloadError("Payout allocations are invalid.");

  return {
    reference: normalizePayoutReference(batch.reference),
    cycle: normalizePayoutCycle(batch.cycle),
    status: text(batch.status, "payout status", 20, true),
    periodStart: iso(batch.periodStart, "periodStart")!,
    periodEnd: iso(batch.periodEnd, "periodEnd")!,
    idempotencyKey: text(batch.idempotencyKey, "payout idempotency key", 80, true),
    checksum: normalizePayoutChecksum(batch.checksum),
    netPaise: integer(batch.netPaise, "netPaise"),
    lineCount: integer(batch.lineCount, "lineCount", 0, MAX_LINES),
    approvedAt: iso(batch.approvedAt, "approvedAt", true),
    paidAt: iso(batch.paidAt, "paidAt", true),
    createdAt: iso(batch.createdAt, "createdAt")!,
    notice: text(batch.notice ?? "", "payout notice", 300),
    lines: linesRaw.map((entry) => {
      const row = object(entry, "Payout allocation");
      return {
        settlementExternalId: text(row.settlementExternalId, "settlementExternalId", 128, true),
        amountPaise: integer(row.amountPaise, "allocation amount"),
      };
    }),
  };
}

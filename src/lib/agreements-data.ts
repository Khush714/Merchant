"use server";

import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  agreementEvents,
  businesses,
  complianceAgreements,
  restaurantAgreements,
  users,
} from "@/db/schema";
import { ApiError, sha256 } from "@/lib/server";

type AgreementStatus = "unsigned" | "reviewed" | "signed" | "activated";

export type RestaurantAgreementView = {
  id: string;
  businessId: string;
  status: AgreementStatus;
  ownerName: string;
  restaurantName: string;
  tradingName: string;
  businessAddress: string;
  pan: string;
  gstin: string;
  fssaiNumber: string;
  email: string;
  mobile: string;
  bankAccountHolder: string;
  bankAccountNumber: string;
  ifsc: string;
  commissionRateBps: number;
  subscriptionFeePaise: number;
  settlementCycle: string;
  settlementMethod: string;
  deliveryModel: string;
  agreementContentHash: string;
  hasSignedPdf: boolean;
  signedPdfHash: string;
  esignReference: string;
  signedAt: string | null;
  activatedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AgreementEventView = {
  id: number;
  event: string;
  actorUserId: string | null;
  actorEmailHash: string | null;
  ipHash: string | null;
  userAgentHash: string | null;
  reason: string;
  metadata: Record<string, unknown>;
  createdAt: string;
};

function toView(row: typeof restaurantAgreements.$inferSelect): RestaurantAgreementView {
  return {
    id: row.id,
    businessId: row.businessId,
    status: row.status as AgreementStatus,
    ownerName: row.ownerName,
    restaurantName: row.restaurantName,
    tradingName: row.tradingName,
    businessAddress: row.businessAddress,
    pan: row.pan,
    gstin: row.gstin,
    fssaiNumber: row.fssaiNumber,
    email: row.email,
    mobile: row.mobile,
    bankAccountHolder: row.bankAccountHolder,
    bankAccountNumber: row.bankAccountNumber,
    ifsc: row.ifsc,
    commissionRateBps: row.commissionRateBps,
    subscriptionFeePaise: row.subscriptionFeePaise,
    settlementCycle: row.settlementCycle,
    settlementMethod: row.settlementMethod,
    deliveryModel: row.deliveryModel,
    agreementContentHash: row.agreementContentHash,
    hasSignedPdf: Boolean(row.signedPdf),
    signedPdfHash: row.signedPdfHash,
    esignReference: row.esignReference,
    signedAt: row.signedAt?.toISOString() ?? null,
    activatedAt: row.activatedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getRestaurantAgreement(businessId: string): Promise<RestaurantAgreementView | null> {
  const [row] = await db.select().from(restaurantAgreements).where(eq(restaurantAgreements.businessId, businessId)).limit(1);
  if (!row) return null;
  return toView(row);
}

async function currentAgreement() {
  const [row] = await db.select().from(complianceAgreements).orderBy(desc(complianceAgreements.publishedAt)).limit(1);
  return row;
}

async function logEvent({
  restaurantAgreementId,
  event,
  actorUserId,
  actorEmail,
  ipHash,
  userAgentHash,
  reason,
  metadata,
}: {
  restaurantAgreementId: string;
  event: string;
  actorUserId?: string | null;
  actorEmail?: string | null;
  ipHash: string;
  userAgentHash: string;
  reason?: string;
  metadata?: Record<string, unknown>;
}) {
  await db.insert(agreementEvents).values({
    restaurantAgreementId,
    event,
    actorUserId: actorUserId ?? null,
    actorEmailHash: actorEmail ? sha256(actorEmail.trim().toLowerCase()) : null,
    ipHash,
    userAgentHash,
    reason: reason ?? "",
    metadata: (metadata ?? {}) as Record<string, string | number | boolean | null>,
  });
}

type CreateInput = {
  businessId: string;
  userId: string;
  userEmail: string;
  ownerName: string;
  restaurantName: string;
  tradingName: string;
  businessAddress: string;
  pan: string;
  gstin: string;
  fssaiNumber: string;
  email: string;
  mobile: string;
  bankAccountHolder: string;
  bankAccountNumber: string;
  ifsc: string;
  commissionRatePercent: number;
  subscriptionFeePaise: number;
  settlementCycle: string;
  settlementMethod: string;
  deliveryModel: string;
  effectiveDate: string;
  ipHash: string;
  userAgentHash: string;
};

/**
 * Create an unsigned agreement record and store the generated PDF as bytea.
 * Idempotent-ish: a business has at most one agreement record (unique business_id).
 */
export async function createRestaurantAgreement(input: CreateInput, pdfBytes: Uint8Array, pdfHash: string) {
  const agreement = await currentAgreement();
  if (!agreement) throw new ApiError("No agreement template published.", 503);

  const [existing] = await db.select().from(restaurantAgreements).where(eq(restaurantAgreements.businessId, input.businessId)).limit(1);
  if (existing) throw new ApiError("An agreement record already exists for this outlet.", 409);

  const commissionRateBps = Math.round(input.commissionRatePercent * 100);

  const [row] = await db.insert(restaurantAgreements).values({
    businessId: input.businessId,
    agreementId: agreement.id,
    status: "unsigned",
    ownerName: input.ownerName,
    restaurantName: input.restaurantName,
    tradingName: input.tradingName,
    businessAddress: input.businessAddress,
    pan: input.pan,
    gstin: input.gstin,
    fssaiNumber: input.fssaiNumber,
    email: input.email,
    mobile: input.mobile,
    bankAccountHolder: input.bankAccountHolder,
    bankAccountNumber: input.bankAccountNumber,
    ifsc: input.ifsc,
    commissionRateBps,
    subscriptionFeePaise: input.subscriptionFeePaise,
    settlementCycle: input.settlementCycle,
    settlementMethod: input.settlementMethod,
    deliveryModel: input.deliveryModel,
    agreementContentHash: agreement.contentHash,
    /** Store the PDF as base64 text in PostgreSQL (drizzle 0.45 has no bytea column builder). */
    signedPdf: Buffer.from(pdfBytes).toString("base64"),
    signedPdfHash: pdfHash,
    esignReference: "",
    createdAt: new Date(),
    updatedAt: new Date(),
  }).returning();

  await logEvent({
    restaurantAgreementId: row.id,
    event: "generated",
    actorUserId: input.userId,
    actorEmail: input.userEmail,
    ipHash: input.ipHash,
    userAgentHash: input.userAgentHash,
    reason: "Agreement PDF generated and stored.",
    metadata: { agreementId: agreement.id, version: agreement.version, contentHash: agreement.contentHash },
  });

  return toView(row);
}

type TransitionInput = {
  businessId: string;
  userId: string;
  userEmail: string;
  ipHash: string;
  userAgentHash: string;
  reason: string;
  metadata?: Record<string, unknown>;
};

/** unsigned -> reviewed (partner has read the agreement). */
export async function markReviewed(input: TransitionInput) {
  const row = await transition(input, "unsigned", "reviewed");
  await logEvent({ restaurantAgreementId: row.id, event: "reviewed", actorUserId: input.userId, actorEmail: input.userEmail, ipHash: input.ipHash, userAgentHash: input.userAgentHash, reason: input.reason, metadata: input.metadata });
  return toView(row);
}

/**
 * reviewed -> signed (e-signature). Records consent, sets signed timestamp,
 * esign reference and the stored PDF hash as the integrity anchor.
 */
export async function signAgreement(input: TransitionInput & { esignReference?: string }) {
  const row = await transition(input, "reviewed", "signed", { signedAt: new Date(), esignReference: input.esignReference ?? "" });
  await logEvent({
    restaurantAgreementId: row.id,
    event: "signed",
    actorUserId: input.userId,
    actorEmail: input.userEmail,
    ipHash: input.ipHash,
    userAgentHash: input.userAgentHash,
    reason: input.reason,
    metadata: { esignReference: row.esignReference, signedPdfHash: row.signedPdfHash, ...input.metadata },
  });
  return toView(row);
}

/** signed -> activated (marketplace activates the merchant account). */
export async function activateAgreement(input: TransitionInput) {
  const row = await transition(input, "signed", "activated", { activatedAt: new Date() });
  await logEvent({ restaurantAgreementId: row.id, event: "activated", actorUserId: input.userId, actorEmail: input.userEmail, ipHash: input.ipHash, userAgentHash: input.userAgentHash, reason: input.reason, metadata: input.metadata });
  return toView(row);
}

async function transition(input: TransitionInput, from: AgreementStatus, to: AgreementStatus, extra: Record<string, unknown> = {}) {
  const [row] = await db.update(restaurantAgreements)
    .set({ ...extra, status: to, updatedAt: new Date() })
    .where(and(eq(restaurantAgreements.businessId, input.businessId), eq(restaurantAgreements.status, from)))
    .returning();
  if (!row) throw new ApiError(`Cannot move agreement to "${to}": current status is not "${from}".`, 409);
  return row;
}

export async function listAgreementEvents(businessId: string): Promise<AgreementEventView[]> {
  const [agreement] = await db.select({ id: restaurantAgreements.id }).from(restaurantAgreements).where(eq(restaurantAgreements.businessId, businessId)).limit(1);
  if (!agreement) return [];
  const rows = await db.select().from(agreementEvents)
    .where(eq(agreementEvents.restaurantAgreementId, agreement.id))
    .orderBy(desc(agreementEvents.createdAt));
  return rows.map((row) => ({
    id: row.id,
    event: row.event,
    actorUserId: row.actorUserId,
    actorEmailHash: row.actorEmailHash,
    ipHash: row.ipHash,
    userAgentHash: row.userAgentHash,
    reason: row.reason,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function getSignedPdf(businessId: string): Promise<{ bytes: Uint8Array; fileName: string; hash: string; contentType: string } | null> {
  const [row] = await db.select({ signedPdf: restaurantAgreements.signedPdf, signedPdfHash: restaurantAgreements.signedPdfHash, restaurantName: restaurantAgreements.restaurantName, id: restaurantAgreements.id }).from(restaurantAgreements).where(eq(restaurantAgreements.businessId, businessId)).limit(1);
  if (!row || !row.signedPdf) return null;
  return {
    bytes: Uint8Array.from(Buffer.from(row.signedPdf, "base64")),
    fileName: `savour-agreement-${(row.restaurantName || "partner").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60)}.pdf`,
    hash: row.signedPdfHash,
    contentType: "application/pdf",
  };
}

export async function requireBusinessOwner(businessId: string, userId: string) {
  const [business] = await db.select({ id: businesses.id, ownerId: businesses.ownerId }).from(businesses).where(eq(businesses.id, businessId)).limit(1);
  if (!business) throw new Error("Business not found.");
  if (business.ownerId !== userId) throw new Error("Only the outlet owner can execute the agreement.");
  const [user] = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new Error("User not found.");
  return { business, user };
}

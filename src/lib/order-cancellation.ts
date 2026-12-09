import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { cancellations, orders, paymentAttempts, refunds } from "@/db/schema";
import {
  isFulfilmentChannel, isLegacyDeliveryStatus, localStatusToMarketplace,
  newIdempotencyKey, normalizeExpectedMarketplaceStatus, type FulfilmentChannel,
} from "@/lib/delivery-workflow.ts";
import { notifyOrderState } from "@/lib/customer-notifications";
import { applyLocalOrderActionInTx } from "@/lib/local-order";
import { getMarketplaceLink, marketplaceOrderAction } from "@/lib/marketplace-bridge";
import { serializeOrderAction } from "@/lib/marketplace-payload.ts";
import { ApiError } from "@/lib/server";
import { isUuid } from "./validation/primitives.ts";

const ORDER_CODE = /^[A-Za-z0-9_-]{4,64}$/;
const cancellable = new Set(["new", "accepted", "preparing", "ready"]);

export type CancellationResult = {
  orderId: string;
  status: string;
  refundRequested: boolean;
  notice: string;
};

function cleanReason(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 250) : "";
}

function parseRefund(value: unknown): number {
  const refundPaise = value === undefined || value === null || value === "" ? 0 : Number(value);
  if (!Number.isSafeInteger(refundPaise) || refundPaise < 0 || refundPaise > 2_147_483_647) throw new ApiError("Invalid refund amount.");
  return refundPaise;
}

function normalizeExpectedStatus(value: unknown, action: "CANCEL" | "REJECT"): string | null {
  const normalized = normalizeExpectedMarketplaceStatus(value);
  // A canonical paired row can only be cancelled from OUT_FOR_DELIVERY; a
  // REJECT or legacy `nextStatus` may never claim that precondition.
  if (normalized.kind === "legacy") return action === "CANCEL" ? "OUT_FOR_DELIVERY" : null;
  return normalized.value;
}

function normalizeCancellationStatus(value: unknown): "cancelled" | "rejected" | null {
  if (isLegacyDeliveryStatus(value)) return null;
  const status = typeof value === "string" ? value.toLowerCase() : value;
  if (status === "cancelled" || status === "cancel") return "cancelled";
  if (status === "rejected" || status === "reject") return "rejected";
  return null;
}

function parseChannel(value: unknown): FulfilmentChannel | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (!isFulfilmentChannel(value)) throw new ApiError("Invalid fulfilment channel.", 400);
  return value;
}

/** Cancel/reject an order with an explicit reason and an optional linked refund request. */
export async function cancelOrder(input: {
  businessId: string;
  actorId: string;
  orderId: unknown;
  expectedStatus?: unknown;
  nextStatus: unknown;
  reason: unknown;
  refundPaise?: unknown;
  idempotencyKey?: unknown;
  fulfilmentChannel?: unknown;
}): Promise<CancellationResult> {
  const paired = Boolean(await getMarketplaceLink(input.businessId));
  if (typeof input.orderId !== "string") throw new ApiError("Order not found.", 404);
  // Paired orders are identified by alphanumeric Marketplace order codes, not UUIDs.
  if (paired ? !ORDER_CODE.test(input.orderId) : !isUuid(input.orderId)) throw new ApiError("Order not found.", 404);
  const nextStatus = normalizeCancellationStatus(input.nextStatus);
  if (!nextStatus) throw new ApiError("Choose cancel or reject.");
  if (isLegacyDeliveryStatus(input.nextStatus)) throw new ApiError("Legacy OUT_FOR_DELIVERY is read-only.", 409);
  const channel = parseChannel(input.fulfilmentChannel);
  if (channel === "POS") throw new ApiError("Point-of-sale orders are managed by the POS.", 409);
  const orderId = input.orderId;
  const action = nextStatus === "rejected" ? "REJECT" : "CANCEL";
  if (isLegacyDeliveryStatus(input.expectedStatus) && action !== "CANCEL") {
    throw new ApiError("Legacy OUT_FOR_DELIVERY is read-only.", 409);
  }
  const reason = cleanReason(input.reason);
  if (!reason) throw new ApiError("Give a reason for this cancellation.");
  const refundPaise = parseRefund(input.refundPaise);
  const idempotencyKey = typeof input.idempotencyKey === "string" && input.idempotencyKey
    ? input.idempotencyKey
    : newIdempotencyKey();

  if (paired) {
    const expectedStatus = normalizeExpectedStatus(input.expectedStatus, action);
    if (!expectedStatus) throw new ApiError("The current order status is required for connected outlets.");
    const payload = serializeOrderAction({
      orderCode: orderId,
      expectedStatus,
      action,
      idempotencyKey,
      reason: refundPaise > 0 ? `${reason} (review refund request: ${refundPaise} paise)` : reason,
    });
    await marketplaceOrderAction({
      businessId: input.businessId,
      payload,
      fallback: { id: orderId, fulfilmentChannel: channel },
    });
    return {
      orderId, status: nextStatus, refundRequested: false,
      notice: "Cancellation was sent to Savour Marketplace, which owns this order and its payment reversal. Review the refund there.",
    };
  }

  // One transaction covers the status change, delivery/order events, cancellation
  // record and refund request. A conflict at any point rolls every write back.
  const result = await db.transaction(async (tx): Promise<CancellationResult> => {
    const [current] = await tx.select().from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.businessId, input.businessId))).limit(1).for("update");
    if (!current) throw new ApiError("Order not found.", 404);

    const [existingCancellation] = await tx.select().from(cancellations)
      .where(and(eq(cancellations.businessId, input.businessId), eq(cancellations.orderId, orderId))).limit(1);
    if (existingCancellation) {
      return {
        orderId, status: current.status, refundRequested: false,
        notice: "This cancellation was already recorded. No payment was reversed by this retry.",
      };
    }
    if (!cancellable.has(current.status)) throw new ApiError("This order can no longer be cancelled.", 409);
    if (typeof input.expectedStatus === "string") {
      const requested = normalizeExpectedStatus(input.expectedStatus, action);
      if (!requested || requested !== localStatusToMarketplace(current.status)) {
        throw new ApiError("This order changed on another device. Refreshing the latest status.", 409);
      }
    }
    const expectedStatus = localStatusToMarketplace(current.status);
    if (!expectedStatus) throw new ApiError("This order can no longer be cancelled.", 409);

    const actionResult = await applyLocalOrderActionInTx(tx, {
      businessId: input.businessId,
      orderId,
      actorId: input.actorId,
      source: "cancel-route",
      current,
      fulfilmentChannel: channel,
      input: { expectedStatus, action, idempotencyKey, reason },
    });
    if (actionResult.outcome === "conflict") throw new ApiError(actionResult.reason, 409);
    if (!actionResult.applied) {
      return {
        orderId, status: current.status, refundRequested: false,
        notice: "This cancellation was already recorded. No payment was reversed by this retry.",
      };
    }

    const attempts = await tx.select().from(paymentAttempts).where(and(
      eq(paymentAttempts.businessId, input.businessId), eq(paymentAttempts.orderId, orderId),
    ));
    const paidAttempt = attempts.find((row) => row.status === "paid");
    if (refundPaise > 0 && !paidAttempt) throw new ApiError("This order has no confirmed payment to refund.", 409);
    const pendingRefundId = `pending_cancel:${idempotencyKey}`;
    const [existingRefund] = await tx.select().from(refunds).where(and(
      eq(refunds.businessId, input.businessId), eq(refunds.providerRefundId, pendingRefundId),
    )).limit(1);
    if (paidAttempt) {
      const [total] = await tx.select({ amount: sql<number>`coalesce(sum(${refunds.amountPaise}), 0)::int` })
        .from(refunds).where(sql`${refunds.businessId} = ${input.businessId} and ${refunds.orderId} = ${orderId} and ${refunds.status} in ('requested','approved','processing','settled')`);
      const alreadyRequested = existingRefund?.status === "requested" || existingRefund?.status === "approved"
        || existingRefund?.status === "processing" || existingRefund?.status === "settled"
        ? existingRefund.amountPaise : 0;
      if (refundPaise > paidAttempt.amountPaise - (total?.amount ?? 0) + alreadyRequested) {
        throw new ApiError("Refund exceeds the remaining paid amount.", 409);
      }
    }

    let refund = existingRefund ?? null;
    if (refundPaise > 0 && paidAttempt && !refund) {
      const [created] = await tx.insert(refunds).values({
        businessId: input.businessId, orderId, paymentAttemptId: paidAttempt.id,
        amountPaise: refundPaise, reason, status: "requested", requestedBy: input.actorId,
        providerRefundId: pendingRefundId,
        note: "Cancellation refund request; awaiting owner approval and provider settlement.",
      }).returning();
      refund = created;
    }

    const [record] = await tx.insert(cancellations).values({
      businessId: input.businessId, orderId, reason, actorId: input.actorId,
      refundId: refund?.id ?? null,
    }).onConflictDoNothing().returning();
    if (!record) throw new ApiError("This cancellation was already recorded.", 409);

    return {
      orderId, status: nextStatus, refundRequested: Boolean(refund),
      notice: refund
        ? "Order cancelled. A refund request was created for owner approval; no money has moved yet."
        : "Order cancelled. No payment was reversed.",
    };
  });
  await notifyOrderState(orderId, { status: result.status });
  return result;
}

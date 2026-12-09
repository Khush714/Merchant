import "server-only";

import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { deliveryEvents, orderEvents, orders, paymentAttempts, providerEvents } from "@/db/schema";
import { notifyOrderState, recordOrderNotification } from "@/lib/customer-notifications";
import { isUniqueViolation } from "@/lib/db-errors";
import { creditLoyaltyCompletion } from "@/lib/loyalty-service";
import { nextProviderDeliveryState } from "@/lib/delivery-workflow.ts";
import { mapLocalDelivery } from "@/lib/local-order";
import { getMarketplaceLink } from "@/lib/marketplace-bridge";
import { nextPaymentState, normalizeFailure, verifyPaymentAmount, type PaymentState } from "@/lib/payment-state";
import { settleReferralForOrder } from "@/lib/referral-service";
import { recordProviderRefund } from "@/lib/refunds";
import {
  type CourierEventType, type ParsedProviderEvent, type PaymentEventType,
} from "@/lib/provider-events";
import { ApiError, recordAudit } from "@/lib/server";
import type { NextRequest } from "next/server";

const COURIER_STATUS: Record<CourierEventType, string> = {
  assigned: "assigned", picked_up: "picked_up", out_for_delivery: "out_for_delivery", delivered: "delivered", failed: "failed",
};
const VERIFIED_COURIER_TYPES = new Set(["picked_up", "delivered", "failed"]);
const PAYMENT_STATUS: Record<PaymentEventType, string> = {
  authorized: "authorized", paid: "paid", failed: "failed", refunded: "refunded",
};

export type ProviderEventResult = {
  outcome: "applied" | "duplicate" | "ignored";
  reason: string;
  orderId: string;
  status: string;
  courierStatus: string;
  deliveryState: string;
  paymentStatus: string;
  loyaltyEarned: number;
};

/** Apply a verified provider event in one transaction. Retrying the same event id is a no-op. */
export async function applyProviderEvent(request: NextRequest, event: ParsedProviderEvent, payloadHash: string): Promise<ProviderEventResult> {
  // Paired listings are owned by Marketplace; writing provider state here would fork reality.
  if (await getMarketplaceLink(event.businessId)) {
    throw new ApiError("This business is connected to Savour Marketplace, which owns its order state. Send provider events there.", 409);
  }
  const result = await db.transaction(async (tx): Promise<ProviderEventResult> => {
    const match = event.orderId
      ? and(eq(orders.id, event.orderId), eq(orders.businessId, event.businessId))
      : and(eq(orders.orderNumber, event.orderCode!), eq(orders.businessId, event.businessId));
    const [current] = await tx.select().from(orders).where(match).limit(1).for("update");
    if (!current) throw new ApiError("Order not found.", 404);

    const base = {
      orderId: current.id, status: current.status, courierStatus: current.courierStatus,
      deliveryState: mapLocalDelivery(current).state, paymentStatus: current.paymentStatus,
      loyaltyEarned: 0,
    };
    const [latestReceived] = await tx.select({ occurredAt: providerEvents.occurredAt }).from(providerEvents).where(and(
      eq(providerEvents.orderId, current.id), eq(providerEvents.provider, event.provider),
    )).orderBy(desc(providerEvents.occurredAt)).limit(1);
    let inserted: { id: string };
    try {
      [inserted] = await tx.insert(providerEvents).values({
        businessId: event.businessId, orderId: current.id, provider: event.provider,
        eventId: event.eventId, eventType: event.type, payloadHash,
        occurredAt: new Date(event.occurredAt),
      }).returning({ id: providerEvents.id });
    } catch (error) {
      if (isUniqueViolation(error)) return { ...base, outcome: "duplicate", reason: "Event already received." };
      throw error;
    }

    const stateAt = event.provider === "courier" ? current.courierUpdatedAt : current.paymentUpdatedAt;
    // Any received event is a watermark, including one that does not verify a
    // delivery fact. Otherwise an older event arriving after an ignored event
    // could still move local state backwards.
    const receivedAt = latestReceived?.occurredAt ?? null;
    const lastAt = stateAt && receivedAt
      ? new Date(Math.max(stateAt.getTime(), receivedAt.getTime()))
      : stateAt ?? receivedAt;
    if (lastAt && Date.parse(event.occurredAt) <= lastAt.getTime()) {
      await tx.update(providerEvents).set({ outcome: "ignored", reason: "Older event than the current provider state." }).where(eq(providerEvents.id, inserted.id));
      return { ...base, outcome: "ignored", reason: "Older event than the current provider state." };
    }

    const occurredAt = new Date(event.occurredAt);
    if (event.provider === "courier") {
      const type = event.type as CourierEventType;
      const delivery = mapLocalDelivery(current);
      const ignore = async (reason: string) => {
        await tx.update(providerEvents).set({ outcome: "ignored", reason }).where(eq(providerEvents.id, inserted.id));
        return { ...base, outcome: "ignored" as const, reason };
      };
      if (!VERIFIED_COURIER_TYPES.has(type)) return ignore("Event does not verify a delivery fact.");
      if (current.fulfilment !== "delivery") return ignore("Courier events only apply to delivery orders.");
      if (["completed", "rejected", "cancelled"].includes(current.status)) return ignore("Order is already closed.");
      const nextState = nextProviderDeliveryState(delivery.state, type);
      if (!nextState) return ignore(type === "delivered"
        ? "Delivery completion requires a verified pickup; pickup was not inferred."
        : "This delivery fact does not apply to the current state.");

      const nextStatus = type === "delivered" ? "completed" : current.status;
      const [updated] = await tx.update(orders).set({
        status: nextStatus,
        courierStatus: COURIER_STATUS[type],
        courierTrackingId: event.trackingId || current.courierTrackingId,
        courierUpdatedAt: occurredAt,
        deliveryState: nextState,
        deliveryStateUpdatedAt: occurredAt,
        updatedAt: new Date(),
      }).where(eq(orders.id, current.id)).returning();
      await tx.insert(deliveryEvents).values({
        businessId: current.businessId, orderId: current.id, action: "PROVIDER_EVENT",
        fromState: delivery.state, toState: nextState,
        fromStatus: current.status, toStatus: nextStatus,
        reference: event.trackingId || event.reference || null,
        actorId: null, source: `provider:${event.provider}`,
        idempotencyKey: `provider_${event.provider}_${event.eventId}`,
        occurredAt, reason: `Verified provider event: ${type.replaceAll("_", " ")}`,
      });
      await tx.insert(orderEvents).values({
        orderId: current.id, fromStatus: current.status, toStatus: nextStatus,
        reason: `Verified provider event: ${type.replaceAll("_", " ")}`,
      });
      if (nextStatus === "completed") await settleReferralForOrder(tx, current.id, "completed");
      const loyaltyEarned = nextStatus === "completed"
        ? await creditLoyaltyCompletion(tx, updated) : 0;
      return {
        outcome: "applied", reason: "", orderId: current.id, status: updated.status,
        courierStatus: updated.courierStatus, deliveryState: nextState, paymentStatus: current.paymentStatus,
        loyaltyEarned,
      };
    }

    const type = event.type as PaymentEventType;
    const failure = normalizeFailure(event.failureCode, event.failureMessage);
    const reference = event.reference;
    const [existingAttempt] = await tx.select().from(paymentAttempts).where(and(
      eq(paymentAttempts.businessId, event.businessId),
      eq(paymentAttempts.orderId, current.id),
      eq(paymentAttempts.providerReference, reference),
    )).limit(1);

    // The attempt is the finer-grained authority; older installs may only have the order string.
    const currentState = (existingAttempt?.status ?? current.paymentStatus) as PaymentState;
    const transition = nextPaymentState(currentState, type);
    const amountCheck = type === "paid" ? verifyPaymentAmount(event.amountPaise, current.total) : { ok: true as const };
    if (!transition.ok) {
      await tx.update(providerEvents).set({ outcome: "ignored", reason: transition.reason }).where(eq(providerEvents.id, inserted.id));
      return { ...base, outcome: "ignored", reason: transition.reason };
    }
    if (!amountCheck.ok) {
      await tx.update(providerEvents).set({ outcome: "ignored", reason: amountCheck.reason }).where(eq(providerEvents.id, inserted.id));
      return { ...base, outcome: "ignored", reason: amountCheck.reason };
    }
    const nextState = transition.state;

    const [attempt] = existingAttempt
      ? await tx.update(paymentAttempts).set({
        amountPaise: event.amountPaise ?? existingAttempt.amountPaise,
        status: nextState,
        failureCode: type === "failed" ? failure.code : "",
        failureMessage: type === "failed" ? failure.message : "",
        lastEventId: event.eventId, lastEventAt: occurredAt, updatedAt: new Date(),
      }).where(eq(paymentAttempts.id, existingAttempt.id)).returning()
      : await tx.insert(paymentAttempts).values({
        businessId: event.businessId, orderId: current.id, provider: "savour",
        providerReference: reference, amountPaise: event.amountPaise ?? current.total,
        currency: "INR", status: nextState,
        failureCode: type === "failed" ? failure.code : "",
        failureMessage: type === "failed" ? failure.message : "",
        firstEventId: event.eventId, lastEventId: event.eventId, lastEventAt: occurredAt,
      }).returning();

    await tx.update(providerEvents).set({
      paymentAttemptId: attempt.id, amountPaise: event.amountPaise,
      failureCode: failure.code, failureMessage: failure.message,
    }).where(eq(providerEvents.id, inserted.id));

    if (type === "refunded") {
      await recordProviderRefund({
        businessId: event.businessId, orderId: current.id,
        providerRefundId: reference || event.eventId,
        amountPaise: event.amountPaise, occurredAt: occurredAt,
      });
    }

    const [updated] = await tx.update(orders).set({
      paymentStatus: PAYMENT_STATUS[type],
      paymentReference: reference || current.paymentReference,
      paymentUpdatedAt: occurredAt, updatedAt: new Date(),
    }).where(eq(orders.id, current.id)).returning();
    await tx.insert(orderEvents).values({
      orderId: current.id, fromStatus: current.status, toStatus: current.status,
      reason: `Payment ${type} via webhook`,
    });
    return { outcome: "applied", reason: "", orderId: current.id, status: current.status, courierStatus: current.courierStatus, deliveryState: base.deliveryState, paymentStatus: updated.paymentStatus, loyaltyEarned: 0 };
  });

  if (result.outcome === "applied") {
    await notifyOrderState(result.orderId, {
      status: result.status,
      deliveryState: result.deliveryState,
      paymentStatus: result.paymentStatus,
    });
    if (result.loyaltyEarned > 0) {
      await recordOrderNotification({ orderId: result.orderId, kind: "loyalty_earned" });
    }
  }

  await recordAudit({
    request, event: `provider_event.${event.provider}`, outcome: "success", businessId: event.businessId,
    detail: { eventId: event.eventId, type: event.type, orderId: result.orderId, outcome: result.outcome },
  });
  return result;
}

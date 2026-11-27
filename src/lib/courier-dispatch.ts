import "server-only";

import type { NextRequest } from "next/server";
import { providerSignature } from "@/lib/provider-events";
import { recordAudit } from "@/lib/server";
import { isLoopbackUrl } from "@/lib/urls";

export type DeliveryHandoffResult = { attempted: boolean; reason: "not_configured" | "misconfigured" | "unreachable" | "rejected" | "sent" };

/**
 * Best-effort outbound handoff after a merchant records a delivery booking. This is not a courier
 * assignment: no rider identity, phone, ETA or live location is claimed. The local booking remains
 * recorded even if the provider endpoint is unavailable.
 */
export async function attemptDeliveryHandoff(request: NextRequest, order: {
  id: string; orderNumber: number; businessId: string; customerName: string; deliveryAddress: string; total: number;
  items: { name: string; quantity: number }[];
}, bookingReference?: string): Promise<DeliveryHandoffResult> {
  const rawUrl = (process.env.COURIER_DISPATCH_URL ?? "").trim();
  const secret = (process.env.COURIER_DISPATCH_SECRET ?? "").trim();
  if (!rawUrl || !secret) return { attempted: false, reason: "not_configured" };
  const fail = async (reason: DeliveryHandoffResult["reason"]) => {
    await recordAudit({ request, event: "delivery.handoff_attempt", outcome: "failure", businessId: order.businessId, detail: { orderId: order.id, reason } });
    return { attempted: false, reason } as DeliveryHandoffResult;
  };
  let url: URL;
  try { url = new URL(rawUrl); } catch { return fail("misconfigured"); }
  if (url.protocol !== "https:" && process.env.NODE_ENV === "production" && !isLoopbackUrl(url)) return fail("misconfigured");
  if (secret.length < 32) return fail("misconfigured");

  // A stable event id lets the provider dedupe retries of the same handoff attempt.
  const payload = {
    eventId: `handoff_${order.id}_${bookingReference ?? "none"}`,
    type: "delivery.handoff_attempt", businessId: order.businessId,
    orderId: order.id, orderNumber: order.orderNumber, customerName: order.customerName,
    deliveryAddress: order.deliveryAddress, totalPaise: order.total,
    bookingReference: bookingReference ?? null,
    items: order.items.map((item) => ({ name: item.name, quantity: item.quantity })),
  };
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = providerSignature(secret, body, timestamp);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-savour-signature": `t=${timestamp},v1=${signature}` },
      body, cache: "no-store", signal: AbortSignal.timeout(5_000),
    });
  } catch { return fail("unreachable"); }
  if (!response.ok) return fail("rejected");
  await recordAudit({ request, event: "delivery.handoff_attempt", outcome: "success", businessId: order.businessId, detail: { orderId: order.id, reason: "sent" } });
  return { attempted: true, reason: "sent" };
}

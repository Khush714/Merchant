import "server-only";

import type { NextRequest } from "next/server";
import { recordAudit } from "@/lib/server";
import { isLoopbackUrl } from "@/lib/urls";
import {
  savourRiderSignature,
  type SavourRiderDeliveryInput,
  buildSavourRiderDeliveryRequest,
} from "@/lib/savour-rider-core";

type RiderConfig = { base: URL; marketplaceSecret: string; merchantSecret: string };
type RiderStage = "create" | "ready" | "dispatch";
type RiderHandshakeEvent = "savour_rider.dispatch_handshake" | "savour_rider.ready_handshake";
export type SavourRiderHandshake = { ok: true; deliveryTaskId?: string } | {
  ok: false;
  reason: "not_configured" | "misconfigured" | "missing_delivery_data" | "unreachable" | "rejected";
  stage?: RiderStage;
  statusCode?: number;
};

type RiderReply = { data?: Record<string, unknown> | null; error?: { code?: string } };

type RiderHandshakeInput = {
  orderId: string;
  businessId: string;
  delivery?: SavourRiderDeliveryInput;
};

function config(): RiderConfig | null {
  const rawUrl = (process.env.SAVOUR_RIDER_API_URL ?? "").trim();
  const marketplaceSecret = (process.env.SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET ?? "").trim();
  const merchantSecret = (process.env.SAVOUR_RIDER_MERCHANT_API_SECRET ?? "").trim();
  if (!rawUrl && !marketplaceSecret && !merchantSecret) return null;
  if (!rawUrl || marketplaceSecret.length < 32 || merchantSecret.length < 32) return null;
  try {
    const base = new URL(rawUrl);
    if ((base.protocol !== "https:" && base.protocol !== "http:")
      || (process.env.NODE_ENV === "production" && base.protocol !== "https:" && !isLoopbackUrl(base))
      || base.username || base.password || base.pathname !== "/" || base.search || base.hash) return null;
    return { base, marketplaceSecret, merchantSecret };
  } catch {
    return null;
  }
}

export function isSavourRiderConfigured(): boolean {
  return config() !== null;
}

async function postRider(
  base: URL,
  secret: string,
  pathname: string,
  restaurantId: string | null,
  payload?: unknown,
  idempotencyKey?: string,
): Promise<{ ok: boolean; status: number; data: RiderReply | null }> {
  const rawBody = payload === undefined ? "" : JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const response = await fetch(new URL(pathname, base), {
    method: "POST",
    headers: {
      accept: "application/json",
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
      "x-savour-timestamp": timestamp,
      "x-savour-signature": savourRiderSignature(secret, timestamp, "POST", pathname, restaurantId, rawBody),
      ...(restaurantId ? { "x-savour-restaurant-id": restaurantId } : {}),
      ...(idempotencyKey ? { "x-savour-idempotency-key": idempotencyKey } : {}),
    },
    ...(payload === undefined ? {} : { body: rawBody }),
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
  });
  const data = await response.json().catch(() => null) as RiderReply | null;
  return { ok: response.ok, status: response.status, data };
}

/**
 * Fetches the current delivery-completion OTP for a task from the Rider.
 *
 * Uses the marketplace integration route (`GET .../marketplace/deliveries/:id`),
 * which returns the derived OTP only while a rider is assigned and the task is
 * live. Returns null when Rider is unconfigured/unreachable or no OTP is
 * available yet â€” the caller treats the OTP as a best-effort enhancement.
 */
export async function getSavourRiderDeliveryOtp(
  orderId: string,
): Promise<{ deliveryOtp: string; otpExpiresAt: string | null } | null> {
  const settings = config();
  if (!settings) return null;
  const pathname = `/api/integration/marketplace/deliveries/${encodeURIComponent(orderId)}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  let response: Response;
  try {
    response = await fetch(new URL(pathname, settings.base), {
      method: "GET",
      headers: {
        accept: "application/json",
        "x-savour-timestamp": timestamp,
        "x-savour-signature": savourRiderSignature(settings.marketplaceSecret, timestamp, "GET", pathname, null, ""),
      },
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const data = await response.json().catch(() => null) as RiderReply | null;
  const view = data?.data ?? null;
  const otp = typeof view?.deliveryOtp === "string" ? view.deliveryOtp : "";
  if (!otp) return null;
  const expiresAt = typeof view?.otpExpiresAt === "string" ? view.otpExpiresAt : null;
  return { deliveryOtp: otp, otpExpiresAt: expiresAt };
}

async function auditFailure(
  request: NextRequest | undefined,
  input: RiderHandshakeInput,
  event: RiderHandshakeEvent,
  reason: Extract<SavourRiderHandshake, { ok: false }>["reason"],
  stage?: RiderStage,
  statusCode?: number,
): Promise<SavourRiderHandshake> {
  await recordAudit({
    request,
    event,
    outcome: "failure",
    businessId: input.businessId,
    detail: { orderId: input.orderId, reason, ...(stage ? { stage } : {}), ...(statusCode ? { statusCode } : {}) },
  });
  return { ok: false, reason, ...(stage ? { stage } : {}), ...(statusCode ? { statusCode } : {}) };
}

function configurationFailure(request: NextRequest | undefined, input: RiderHandshakeInput, event: RiderHandshakeEvent) {
  const anyConfigured = ["SAVOUR_RIDER_API_URL", "SAVOUR_RIDER_MARKETPLACE_WEBHOOK_SECRET", "SAVOUR_RIDER_MERCHANT_API_SECRET"]
    .some((key) => Boolean((process.env[key] ?? "").trim()));
  return auditFailure(request, input, event, anyConfigured ? "misconfigured" : "not_configured");
}

type DeliveryRegistration =
  | { ok: true; deliveryStatus?: string }
  | Extract<SavourRiderHandshake, { ok: false }>;

/** Register the delivery task once so both accept-time dispatch and ready signalling share it. */
async function registerDeliveryTask(
  request: NextRequest | undefined,
  input: RiderHandshakeInput,
  settings: RiderConfig,
  event: RiderHandshakeEvent,
  idempotencyKey?: string,
): Promise<DeliveryRegistration> {
  if (!input.delivery) return { ok: true };
  const body = buildSavourRiderDeliveryRequest(input.delivery);
  if (!body) return auditFailure(request, input, event, "missing_delivery_data", "create");
  let created: Awaited<ReturnType<typeof postRider>>;
  try {
    created = await postRider(settings.base, settings.marketplaceSecret, "/api/integration/marketplace/deliveries", null, body, idempotencyKey);
  } catch {
    return auditFailure(request, input, event, "unreachable", "create");
  }
  if (!created.ok) return auditFailure(request, input, event, "rejected", "create", created.status);
  const task = created.data?.data ?? null;
  return { ok: true, ...(typeof task?.deliveryStatus === "string" ? { deliveryStatus: task.deliveryStatus } : {}) };
}

/**
 * Register and release the delivery request as soon as the merchant accepts a
 * delivery order, so nearby riders are offered it without waiting for the food
 * to be marked ready. The ready signal is sent separately by
 * `attemptSavourRiderReady` when prep actually finishes.
 */
export async function attemptSavourRiderDispatch(
  request: NextRequest | undefined,
  input: RiderHandshakeInput & { restaurantId: string },
): Promise<SavourRiderHandshake> {
  const event: RiderHandshakeEvent = "savour_rider.dispatch_handshake";
  const settings = config();
  if (!settings) return configurationFailure(request, input, event);

  const idempotencyKey = `rider:${input.orderId}:dispatch`;

  const registered = await registerDeliveryTask(request, input, settings, event, idempotencyKey);
  if (!registered.ok) return registered;

  const requestPath = `/api/integration/merchant/deliveries/${encodeURIComponent(input.orderId)}/request`;
  let dispatched: Awaited<ReturnType<typeof postRider>>;
  try {
    dispatched = await postRider(settings.base, settings.merchantSecret, requestPath, input.restaurantId, undefined, idempotencyKey);
  } catch {
    return auditFailure(request, input, event, "unreachable", "dispatch");
  }
  // 409 INVALID_STATE is only a successful retry when the task we just registered
  // is still a live request (awaiting/searching/offered/assigned). An unknown or
  // non-live delivery status must not be treated as a successful dispatch.
  const liveRequest = ["AWAITING_MERCHANT", "SEARCHING", "OFFERED", "ASSIGNED", "EN_ROUTE_PICKUP", "AT_RESTAURANT"].includes(registered.deliveryStatus ?? "");
  const alreadyRequested = liveRequest && !dispatched.ok
    && dispatched.status === 409 && dispatched.data?.error?.code === "INVALID_STATE";
  if (!dispatched.ok && !alreadyRequested) {
    return auditFailure(request, input, event, "rejected", "dispatch", dispatched.status);
  }

  const task = dispatched.data?.data ?? null;
  const deliveryTaskId = typeof task?.deliveryTaskId === "string" ? task.deliveryTaskId : undefined;
  await recordAudit({
    request,
    event,
    outcome: "success",
    businessId: input.businessId,
    detail: { orderId: input.orderId, ...(deliveryTaskId ? { deliveryTaskId } : {}), ...(alreadyRequested ? { alreadyRequested } : {}) },
  });
  return { ok: true, ...(deliveryTaskId ? { deliveryTaskId } : {}) };
}

export async function attemptSavourRiderReady(
  request: NextRequest | undefined,
  input: RiderHandshakeInput & { restaurantId: string },
): Promise<SavourRiderHandshake> {
  const event: RiderHandshakeEvent = "savour_rider.ready_handshake";
  const settings = config();
  if (!settings) return configurationFailure(request, input, event);

  const idempotencyKey = `rider:${input.orderId}:ready`;

  const registered = await registerDeliveryTask(request, input, settings, event, idempotencyKey);
  if (!registered.ok) return registered;

  const readyPath = `/api/integration/merchant/deliveries/${encodeURIComponent(input.orderId)}/ready`;
  let ready: Awaited<ReturnType<typeof postRider>>;
  try {
    ready = await postRider(settings.base, settings.merchantSecret, readyPath, input.restaurantId, undefined, idempotencyKey);
  } catch {
    return auditFailure(request, input, event, "unreachable", "ready");
  }
  if (!ready.ok) return auditFailure(request, input, event, "rejected", "ready", ready.status);

  if (ready.data?.data?.awaitingRestaurantRequest === true) {
    const requestPath = `/api/integration/merchant/deliveries/${encodeURIComponent(input.orderId)}/request`;
    let dispatched: Awaited<ReturnType<typeof postRider>>;
    try {
      dispatched = await postRider(settings.base, settings.merchantSecret, requestPath, input.restaurantId, undefined, idempotencyKey);
    } catch {
      return auditFailure(request, input, event, "unreachable", "dispatch");
    }
    if (!dispatched.ok) return auditFailure(request, input, event, "rejected", "dispatch", dispatched.status);
  }

  const deliveryTaskId = typeof ready.data?.data?.deliveryTaskId === "string" ? ready.data.data.deliveryTaskId : undefined;
  await recordAudit({
    request,
    event,
    outcome: "success",
    businessId: input.businessId,
    detail: { orderId: input.orderId, ...(deliveryTaskId ? { deliveryTaskId } : {}) },
  });
  return { ok: true, ...(deliveryTaskId ? { deliveryTaskId } : {}) };
}


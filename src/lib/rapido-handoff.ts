/**
 * Pure, copy-first Rapido handoff text.
 *
 * This helper never calls Rapido, invents a deep link, assigns a rider, or
 * claims an ETA/live location. It only formats facts already on the order and
 * leaves the booking reference blank until the merchant records it.
 */

import type { Business, Order, OrderDelivery } from "@/lib/types";

type HandoffOrder = Pick<Order, "orderNumber" | "customerName" | "customerNote" | "customerPhone" | "deliveryAddress" | "items" | "delivery">;
type HandoffBusiness = Pick<Business, "name" | "address">;

export type RapidoHandoffInput = {
  order: HandoffOrder;
  business?: HandoffBusiness | null;
};

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function clean(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Only explicit delivery facts produce progress wording. */
function deliveryFactStatement(delivery: OrderDelivery | undefined): string {
  if (!delivery) return "";
  const stamp = (value: string | null | undefined) => value ? ` · ${clean(value, 64)}` : "";
  switch (delivery.state) {
    case "BOOKING_RECORDED": return `Booking recorded${delivery.reference ? `: ${clean(delivery.reference, 128)}` : ""}${stamp(delivery.recordedAt)}`;
    case "PICKED_UP": return `Picked up${stamp(delivery.pickupConfirmedAt)}`;
    case "DELIVERED": return `Delivered${stamp(delivery.deliveredAt)}`;
    default: return "";
  }
}

export type RapidoHandoffFields = {
  orderNumber: string;
  pickupName: string;
  pickupAddress: string;
  dropAddress: string;
  customerName: string;
  customerPhone: string;
  customerNote: string;
  items: string[];
  status: string;
  bookingReference: string;
};

/** Normalised facts used by both the copyable fields and the full handoff text. */
export function rapidoHandoffFields(input: RapidoHandoffInput): RapidoHandoffFields {
  const { order, business } = input;
  return {
    orderNumber: clean(String(order.orderNumber), 64) || "unknown",
    pickupName: clean(business?.name, 120),
    pickupAddress: clean(business?.address, 500),
    dropAddress: clean(order.deliveryAddress, 500),
    customerName: clean(order.customerName, 120),
    customerPhone: clean(order.customerPhone, 30),
    customerNote: clean(order.customerNote, 500),
    items: (order.items ?? []).map((item) => {
      const name = clean(item.name, 120);
      return name ? `${item.quantity} × ${name}` : "";
    }).filter(Boolean),
    status: deliveryFactStatement(order.delivery),
    bookingReference: clean(order.delivery?.reference, 128) || "<enter after booking>",
  };
}

/**
 * Build the plain text the merchant pastes into Rapido. The customer phone is
 * included only when Marketplace actually published one; nothing is inferred.
 */
export function buildRapidoHandoff(input: RapidoHandoffInput): string {
  const fields = rapidoHandoffFields(input);
  const lines: string[] = [];
  lines.push(`Rapido booking handoff — order #${fields.orderNumber}`);

  if (fields.pickupName) lines.push(`Pickup: ${fields.pickupName}`);
  if (fields.pickupAddress) lines.push(`Pickup address: ${fields.pickupAddress}`);
  if (fields.dropAddress) lines.push(`Drop: ${fields.dropAddress}`);
  if (fields.customerName) lines.push(`Customer: ${fields.customerName}`);
  if (fields.customerPhone) lines.push(`Customer phone: ${fields.customerPhone}`);
  if (fields.customerNote) lines.push(`Customer note: ${fields.customerNote}`);
  if (fields.items.length) lines.push("", "Items:", ...fields.items);
  if (fields.status) lines.push("", fields.status);

  lines.push("", `Booking reference: ${fields.bookingReference}`);
  lines.push("", "Nothing is booked until you save the reference.");
  return lines.join("\n");
}

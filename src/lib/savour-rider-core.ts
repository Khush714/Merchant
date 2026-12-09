import { createHmac } from "node:crypto";

export type SavourRiderDeliveryInput = {
  orderId: string;
  /** Local orders use their numeric number; paired orders use the Marketplace code. */
  orderNumber: number | string;
  /**
   * Rider's task owner id: the local business id for a Merchant-only order, or
   * the Marketplace restaurant id for a paired order. Merchant-scoped Rider
   * calls are signed with this same id.
   */
  restaurantId: string;
  businessName: string;
  businessAddress: string;
  pickupLatitude: number | null;
  pickupLongitude: number | null;
  customerName: string;
  customerPhone: string | null;
  customerNote: string;
  deliveryAddress: string;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  paymentMethod: string;
  total: number;
  itemCount: number;
};

export function normalizeSavourRiderPhone(value: string | null): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  const national = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits;
  return /^[6-9]\d{9}$/.test(national) ? `+91${national}` : null;
}

export function buildSavourRiderDeliveryRequest(input: SavourRiderDeliveryInput) {
  const phone = normalizeSavourRiderPhone(input.customerPhone);
  const pickup = input.pickupLatitude !== null && input.pickupLongitude !== null
    ? { lat: input.pickupLatitude, lng: input.pickupLongitude }
    : null;
  const dropoff = input.deliveryLatitude !== null && input.deliveryLongitude !== null
    ? { lat: input.deliveryLatitude, lng: input.deliveryLongitude }
    : null;
  const restaurantAddress = input.businessAddress.trim();
  const deliveryAddress = input.deliveryAddress.trim();
  if (!phone || !pickup || !dropoff || restaurantAddress.length < 3 || deliveryAddress.length < 3) return null;

  const addressParts = deliveryAddress.split(/[,;]/).map((part) => part.trim()).filter(Boolean);
  const area = (addressParts.length > 1 ? addressParts.slice(-2).join(", ") : deliveryAddress).slice(0, 100);
  // Paired Marketplace orders use `cod`; local Merchant orders use `cash`.
  const cod = input.paymentMethod === "cash" || input.paymentMethod === "cod";
  return {
    eventId: `merchant-ready-${input.orderId}`,
    version: 1 as const,
    marketplaceOrderId: input.orderId,
    orderRef: `SVR-${input.orderNumber}`.slice(0, 40),
    restaurant: {
      id: input.restaurantId,
      name: input.businessName.slice(0, 120),
      address: restaurantAddress.slice(0, 300),
      ...pickup,
    },
    dropoff: {
      address: deliveryAddress.slice(0, 400),
      area,
      customerName: input.customerName.trim().slice(0, 100) || "Customer",
      customerPhone: phone,
      ...(input.customerNote.trim() ? { instructions: input.customerNote.trim().slice(0, 300) } : {}),
      ...dropoff,
    },
    readyConfirmed: false,
    payment: { mode: cod ? "COD" as const : "PREPAID" as const, codAmountPaise: cod ? input.total : 0 },
    customerDeliveryFeePaise: 0,
    tipPaise: 0,
    itemCount: Math.max(1, Math.min(200, input.itemCount)),
    autoDispatch: false,
  };
}

export function savourRiderSignature(
  secret: string,
  timestamp: string,
  method: string,
  pathname: string,
  restaurantId: string | null,
  rawBody: string,
): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${method.toUpperCase()}.${pathname}.${restaurantId ?? ""}.${rawBody}`)
    .digest("hex");
}

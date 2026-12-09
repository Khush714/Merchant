"use client";
import { ArrowRight, Bike, Check, Clock3, MapPin, MoreHorizontal, ShoppingBag, Star, Store } from "lucide-react";
import { allowedActions, defaultDelivery, deliveryLabel, isCanonicalPickedUp, type DeliveryAction } from "@/lib/delivery-workflow.ts";
import type { Order, OrderStatus } from "@/lib/types";
import { money } from "@/lib/types";

export type OrderAction = DeliveryAction;
export const statusLabel: Record<OrderStatus, string> = {
  new: "New order", accepted: "Accepted", preparing: "Preparing", ready: "Ready",
  out_for_delivery: "Delivery status unavailable", completed: "Completed", rejected: "Rejected", cancelled: "Cancelled",
};
export function orderStatusLabel(order: Order): string {
  return isCanonicalPickedUp(order) ? "Picked up · on the way" : statusLabel[order.status];
}
const paymentLabel: Record<string, string> = { authorized: "Authorized", paid: "Paid", failed: "Payment failed", refunded: "Refunded" };
const actionLabels: Partial<Record<DeliveryAction, string>> = {
  ACCEPT: "Accept & start preparing", MARK_READY: "Mark ready",
  RECORD_BOOKING: "Record booking", CONFIRM_PICKUP: "Confirm pickup",
  CONFIRM_DELIVERY: "Confirm delivery", COMPLETE_PICKUP: "Mark collected",
  REJECT: "Reject", CANCEL: "Cancel order",
};

export function timeAgo(value: string) {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 1440) return `${Math.floor(mins / 60)} hr ago`;
  return new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}
const activeStatuses: OrderStatus[] = ["new", "accepted", "preparing", "ready"];

export function OrderCard({ order, onAction, onDetails, onFulfilmentChange, onSendViaRapido, fulfilmentSettings, busy = false, fulfilmentBusy = false }: {
  order: Order;
  onAction: (order: Order, action: OrderAction) => void;
  onDetails: (order: Order) => void;
  onFulfilmentChange?: (order: Order, fulfilment: "pickup" | "delivery") => void;
  onSendViaRapido?: (order: Order) => void;
  fulfilmentSettings?: { pickup: boolean; delivery: boolean };
  busy?: boolean;
  fulfilmentBusy?: boolean;
}) {
  const canPickup = fulfilmentSettings?.pickup ?? true, canDelivery = fulfilmentSettings?.delivery ?? true;
  const changeFulfilment = (fulfilment: "pickup" | "delivery") => {
    if (fulfilmentBusy || busy || fulfilment === order.fulfilment) return;
    if ((fulfilment === "pickup" && !canPickup) || (fulfilment === "delivery" && !canDelivery)) return;
    onFulfilmentChange?.(order, fulfilment);
  };
  const state = order.delivery?.state ?? defaultDelivery(order).state;
  const label = deliveryLabel(order);
  const posManaged = order.fulfilmentChannel === "POS";
  // Paired orders mark this only after Rider accepted the delivery task; the
  // rider then confirms pickup and completion, so no manual final button is shown.
  const riderManaged = Boolean(order.riderManaged && order.fulfilment === "delivery" && !posManaged);
  const pickedUp = isCanonicalPickedUp(order);
  const statusText = pickedUp ? "Picked up · on the way" : statusLabel[order.status];
  // Never trust an upstream action list for POS orders; the POS owns their workflow.
  const actions = posManaged ? [] : order.allowedActions ?? allowedActions(order);
  // A stale upstream feed may still name the old start step; show the single
  // Mark ready continuation instead. Cancellation is not offered once preparation
  // starts, even if an upstream feed still lists it.
  const advertisedActions = actions.map((action) => action === "START_PREPARING" ? "MARK_READY" : action);
  const visibleActions = [...new Set(advertisedActions)].filter((action) => !(order.status === "preparing" && action === "CANCEL") && !(actions.includes("REJECT") && action === "CANCEL"));
  const canSendViaRapido = Boolean(onSendViaRapido) && !posManaged && order.status === "ready"
    && order.fulfilment === "delivery" && state === "NOT_STARTED" && actions.includes("RECORD_BOOKING");
  return <article className="order-card">
    <div className="order-card-top">
      <span className={`status-pill status-${order.status}`}><span className="status-dot" />{statusText}</span>
      {order.rating !== null && <span className={`order-rating ${order.rating <= 2 ? "negative" : ""}`} title={`Customer rating: ${order.rating} of 5`}><Star size={13} fill="currentColor" /> {order.rating}/5{order.merchantResponse ? "" : " · reply?"}</span>}
      {order.discount > 0 && <span className="order-discount" title={order.offerCode ? `Offer ${order.offerCode}` : "Offer applied"}>{money(order.discount)} off</span>}
      {label && <span className="provider-chip" title={label}><Bike size={12} /> {label}</span>}
      <button className="icon-button small" aria-label={`View order ${order.orderNumber}`} onClick={() => onDetails(order)}><MoreHorizontal size={20} /></button>
    </div>
    <div className="order-number-row"><button className="order-number" onClick={() => onDetails(order)}>#{order.orderNumber}</button><span className="order-time" suppressHydrationWarning><Clock3 size={14} /> {timeAgo(order.createdAt)}</span></div>
    <div className="order-meta"><span>{order.fulfilment === "delivery" ? <Bike size={15} /> : <Store size={15} />}{order.fulfilment === "delivery" ? "Delivery" : "Pickup"}</span><i /> <span>{order.customerName}</span></div>
    {order.deliveryAddress.trim() && <div className="order-address" title={order.deliveryAddress}><MapPin size={13} /><span>{order.deliveryAddress}</span></div>}
    {order.delivery?.reference && <div className="provider-reference" title={`Recorded reference ${order.delivery.reference}`}>Booking reference: {order.delivery.reference}</div>}
    {onFulfilmentChange && !posManaged && activeStatuses.includes(order.status) && <div className="order-fulfilment" role="group" aria-label={`Fulfilment for order ${order.orderNumber}`}>
      <span className="order-fulfilment-label">{fulfilmentBusy ? "Updating…" : "Fulfilment"}</span>
      <button type="button" className={`fulfilment-option ${order.fulfilment === "pickup" ? "selected" : ""}`} aria-pressed={order.fulfilment === "pickup"} disabled={fulfilmentBusy || busy || !canPickup} title={!canPickup ? "Pickup is turned off in your business settings" : "Customer collects from your business"} onClick={() => changeFulfilment("pickup")}><Store size={14} /> Pickup</button>
      <button type="button" className={`fulfilment-option ${order.fulfilment === "delivery" ? "selected" : ""}`} aria-pressed={order.fulfilment === "delivery"} disabled={fulfilmentBusy || busy || !canDelivery} title={!canDelivery ? "Delivery is turned off in your business settings" : "Deliver this order"} onClick={() => changeFulfilment("delivery")}><Bike size={14} /> Delivery</button>
    </div>}
    <div className="order-divider" />
    <div className="order-items">{order.items.map((item) => <div className="order-item-line" key={item.id}><span><b>{item.quantity} ×</b> {item.name}{item.modifiers?.length ? <small className="block muted">{item.modifiers.map((modifier) => `${modifier.quantity > 1 ? `${modifier.quantity} × ` : ""}${modifier.name}`).join(", ")}</small> : null}</span></div>)}</div>
    {order.customerNote && <div className="order-note">“{order.customerNote}”</div>}
    <div className="order-total"><span>{order.items.reduce((sum, item) => sum + item.quantity, 0)} items <span className="meta-dot">·</span> {paymentLabel[order.paymentStatus] ?? (order.paymentStatus === "paid" ? "Paid" : "Payment pending")}</span><strong>{money(order.total)}</strong></div>
    <div className="order-actions">
      {visibleActions.map((action) => (
        action === "RECORD_BOOKING" && canSendViaRapido
          ? <button key={action} className="btn btn-primary full" disabled={busy} onClick={() => onSendViaRapido?.(order)}><Bike size={16} /> Send via Rapido</button>
          : <button
            key={action}
            className={`btn ${action === "ACCEPT" || action === "MARK_READY" || action === "CONFIRM_PICKUP" || action === "CONFIRM_DELIVERY" || action === "COMPLETE_PICKUP" || action === "RECORD_BOOKING" ? "btn-primary" : action === "CANCEL" || action === "REJECT" ? "btn-ghost" : "btn-outline"} full`}
            disabled={busy}
            onClick={() => onAction(order, action)}
          >
            {action === "ACCEPT" ? <ArrowRight size={16} /> : action === "CONFIRM_DELIVERY" ? <Check size={16} /> : action === "COMPLETE_PICKUP" ? <ShoppingBag size={16} /> : null}
            {actionLabels[action] ?? action}
          </button>
      ))}
      {["preparing", "completed", "cancelled", "rejected"].includes(order.status) && <button className="btn btn-ghost full" onClick={() => onDetails(order)}>View order <ArrowRight size={15} /></button>}
      {order.status === "ready" && order.fulfilment === "delivery" && riderManaged && <div className="awaiting-delivery">Savour Rider will confirm pickup and mark this delivered.</div>}
      {order.status === "ready" && order.fulfilment === "delivery" && !riderManaged && state === "NOT_STARTED" && !actions.length && <div className="awaiting-delivery">Delivery booking is unavailable for this order.</div>}
      {order.status === "out_for_delivery" && riderManaged && <div className="awaiting-delivery">Savour Rider will mark this delivered.</div>}
      {order.status === "out_for_delivery" && !pickedUp && !riderManaged && <div className="awaiting-delivery">Delivery status unavailable; no verified pickup is on record.</div>}
    </div>
  </article>;
}

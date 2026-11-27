"use client";
import { memo } from "react";
import type { Order } from "@/lib/types";

/** Kitchen Order Ticket: shows only the order number and its item details. */
export const KotCard = memo(function KotCard({ order }: { order: Order }) {
  return <article className="kot-card" aria-label={`Order ${order.orderNumber}`}>
    <div className="kot-number">#{order.orderNumber}</div>
    <div className="kot-items">{order.items.map((item) => <div className="kot-item-line" key={item.id}>
      <span><b>{item.quantity} ×</b> {item.name}</span>
      {item.modifiers?.length ? <small className="kot-modifiers">{item.modifiers.map((modifier) => `${modifier.quantity > 1 ? `${modifier.quantity} × ` : ""}${modifier.name}`).join(", ")}</small> : null}
    </div>)}</div>
  </article>;
});

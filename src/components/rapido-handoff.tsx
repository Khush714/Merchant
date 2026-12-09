"use client";
import { useState, type FormEvent } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { Modal } from "@/components/dialogs";
import { newIdempotencyKey } from "@/lib/delivery-workflow.ts";
import { buildRapidoHandoff, rapidoHandoffFields } from "@/lib/rapido-handoff.ts";
import { money, type Business, type Order } from "@/lib/types";

function HandoffRow({ label, value, field, copied, onCopy }: {
  label: string;
  value: string;
  field: string;
  copied: boolean;
  onCopy: (field: string, label: string, value: string) => Promise<void>;
}) {
  const hasValue = Boolean(value);
  return <div className={`rapido-handoff-row${hasValue ? "" : " empty"}`}>
    <div className="rapido-handoff-row-value">
      <span>{label}</span>
      <strong>{hasValue ? value : "Not provided on this order"}</strong>
    </div>
    <button type="button" className="btn btn-outline rapido-copy" disabled={!hasValue} aria-label={`Copy ${label}`} onClick={() => void onCopy(field, label, value)}>
      {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? "Copied" : "Copy"}
    </button>
  </div>;
}

/**
 * Copy-first Rapido handoff. Merchant copies the order details, books manually
 * on Rapido's public site, then records only the reference they were given.
 */
export function RapidoHandoffModal({ order, business, onClose, onSave }: {
  order: Order;
  business?: Business | null;
  onClose: () => void;
  onSave: (reference: string, idempotencyKey: string) => Promise<void>;
}) {
  const fields = rapidoHandoffFields({ order, business });
  const handoff = buildRapidoHandoff({ order, business });
  const [reference, setReference] = useState("");
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // One key per modal session: retries resend the same key, never a new booking claim.
  const [idempotencyKey] = useState(() => newIdempotencyKey());

  async function copyValue(field: string, label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setError("");
    } catch {
      setCopiedField(null);
      setError(`Automatic copy isn’t available. Select the ${label} below and copy it manually.`);
    }
  }

  async function copyAll() {
    await copyValue("all", "handoff details", handoff);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const clean = reference.trim();
    if (!clean) { setError("Enter the booking reference Rapido gave you."); return; }
    setBusy(true);
    setError("");
    try {
      await onSave(clean, idempotencyKey);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the booking reference.");
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="Send via Rapido" subtitle={`Order #${order.orderNumber} · ${money(order.total)}`} onClose={onClose}>
    <div className="rapido-handoff-warning" role="status"><strong>Nothing is booked until you save the reference.</strong> Copy the details, create the booking in Rapido yourself, then return here.</div>
    <div className="rapido-handoff-actions">
      <button type="button" className="btn btn-outline" onClick={() => void copyAll()}>{copiedField === "all" ? <Check size={16} /> : <Copy size={16} />} {copiedField === "all" ? "Copied" : "Copy all"}</button>
      <a className="btn btn-outline" href="https://rapido.bike" target="_blank" rel="noopener noreferrer">Open Rapido <ExternalLink size={16} /></a>
    </div>

    <section className="rapido-handoff-card" aria-label="Handoff details">
      <header className="rapido-handoff-card-head">
        <span className="rapido-handoff-tag">Handoff details</span>
        <strong>Copy these into Rapido</strong>
        {fields.pickupName && <small>Pickup: {fields.pickupName}</small>}
      </header>
      <div className="rapido-handoff-fields">
        <HandoffRow field="pickup" label="Pickup address" value={fields.pickupAddress} copied={copiedField === "pickup"} onCopy={copyValue} />
        <HandoffRow field="drop" label="Delivery address" value={fields.dropAddress} copied={copiedField === "drop"} onCopy={copyValue} />
        <HandoffRow field="phone" label="Customer phone" value={fields.customerPhone} copied={copiedField === "phone"} onCopy={copyValue} />
      </div>
    </section>

    <details className="rapido-handoff-raw">
      <summary>Full handoff text</summary>
      <textarea className="rapido-handoff-text" readOnly rows={9} value={handoff} aria-label="Rapido handoff details" onFocus={(event) => event.currentTarget.select()} />
    </details>

    <form className="form-stack rapido-handoff-form" onSubmit={submit}>
      <label>Booking reference from Rapido<input required maxLength={128} value={reference} onChange={(event) => { setReference(event.target.value); setCopiedField(null); }} placeholder="Paste the reference Rapido gave you" /></label>
      {error && <p className="form-error">{error}</p>}
      <div className="modal-actions"><button className="btn btn-outline" type="button" onClick={onClose}>Go back</button><button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Save booking"}</button></div>
    </form>
  </Modal>;
}

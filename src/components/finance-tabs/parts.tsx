"use client";
/**
 * Presentational helpers and forms for the Earnings controller.
 * Kept separate so the controller stays focused on loading data and routing actions.
 */

import { useMemo, useState, type FormEvent } from "react";
import { CheckCircle2, CreditCard, FileText, Info, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import { PAYOUT_CYCLES, type PayoutAutomationDto, type PayoutBatchDto, type PayoutCycle } from "@/lib/payout-automation-payload";
import { money, type FeeScheduleDto, type RefundRecord, type SettlementLineRecord, type StatementDetail } from "@/lib/types";

export function badge(status: string) {
  const value = status.toLowerCase();
  const tone = ["settled", "paid", "completed", "approved", "resolved"].includes(value) ? ""
    : ["failed", "rejected", "critical", "error"].includes(value) ? "bad" : "warn";
  return <span className={`finance-badge ${tone}`}>{status.replaceAll("_", " ")}</span>;
}
function rupeesToPaise(value: string): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return Number.NaN;
  return Math.round(amount * 100);
}
function today() { return new Date().toISOString().slice(0, 10); }
function monthStart() { return `${today().slice(0, 8)}01`; }
export function errMessage(error: unknown) { return error instanceof Error ? error.message : "Something went wrong."; }

// ---------------------------------------------------------------- form helpers

export function RefundRequestForm({ busy, onSubmit }: { busy: boolean; onSubmit: (orderNumber: number, amountPaise: number, reason: string) => void }) {
  const [orderNumber, setOrderNumber] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    const amountPaise = rupeesToPaise(amount);
    const number = Number(orderNumber);
    if (!Number.isSafeInteger(number) || !Number.isFinite(amountPaise) || amountPaise <= 0 || !reason.trim()) return;
    onSubmit(number, amountPaise, reason.trim());
    setOrderNumber(""); setAmount(""); setReason("");
  }
  return <form className="finance-form" onSubmit={submit}>
    <label>Order number<input inputMode="numeric" value={orderNumber} onChange={(e) => setOrderNumber(e.target.value.replace(/\D/g, ""))} placeholder="2847" required /></label>
    <label>Amount (₹)<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="250.00" required /></label>
    <label>Reason<input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={250} placeholder="Customer requested cancellation" required /></label>
    <button className="btn btn-outline" type="submit" disabled={busy}><Plus size={15} /> {busy ? "Creating…" : "Request refund"}</button>
  </form>;
}

export function RefundActions({ row, canWrite, busy, run }: {
  row: RefundRecord; canWrite: boolean; busy: string; run: (path: string, body: unknown, success: string, key: string) => Promise<void>;
}) {
  if (!canWrite) return <>{badge(row.status)}</>;
  if (row.status === "requested") return <span className="finance-actions">
    <button className="btn btn-outline" disabled={!!busy} onClick={() => void run(`/api/merchant/refunds/${row.id}/review`, { action: "approve" }, "Refund approved. No money has moved yet.", `refund-${row.id}`)}>Approve</button>
    <button className="btn btn-outline" disabled={!!busy} onClick={() => void run(`/api/merchant/refunds/${row.id}/review`, { action: "reject" }, "Refund rejected.", `refund-${row.id}`)}>Reject</button>
  </span>;
  if (row.status === "approved") return <button className="btn btn-primary" disabled={!!busy} onClick={() => {
    if (!window.confirm(`Settle ${money(row.amountPaise)} refund for order #${row.orderNumber}? This contacts the payment provider where configured.`)) return;
    void run(`/api/merchant/refunds/${row.id}/settle`, {}, "Refund settled.", `refund-${row.id}`);
  }}>{busy === `refund-${row.id}` ? "Settling…" : "Settle"}</button>;
  return <>{badge(row.status)}</>;
}

export function StatementForm({ busy, onSubmit }: { busy: boolean; onSubmit: (from: string, to: string) => void }) {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  return <form className="finance-form" onSubmit={(event) => {
    event.preventDefault();
    if (from && to && from <= to) onSubmit(from, to);
  }}>
    <label>From<input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} required /></label>
    <label>To<input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} required /></label>
    <button className="btn btn-primary" type="submit" disabled={busy}><FileText size={15} /> {busy ? "Generating…" : "Generate statement"}</button>
  </form>;
}

export function StatementDetailView({ detail }: { detail: StatementDetail }) {
  return <div className="variant-panel">
    <div className="finance-row total"><span>Net settled <small>{detail.lineCount} lines · checksum {detail.checksum}</small></span><strong>{money(detail.netPaise)}</strong></div>
    {detail.lines.length ? <div className="finance-table" style={{ marginTop: 8 }}>
      <div className="finance-table-head" style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 100px 100px 100px" }}><span>Order</span><span>Gross</span><span>Fees</span><span>Net</span></div>
      {detail.lines.map((line) => <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 100px 100px 100px" }} key={line.id}>
        <span>#{line.orderNumber || line.settlementId.slice(0, 8)}</span>
        <span>{money(line.grossPaise)}</span>
        <span>{money(line.commissionPaise + line.gatewayFeePaise + line.taxPaise + line.refundPaise)}</span>
        <span><strong>{money(line.netPaise)}</strong></span>
      </div>)}
    </div> : <div className="info-box">No line items are linked to this statement.</div>}
  </div>;
}

export function PayoutAutomationPanel({ data, batch, canWrite, busy, confirming, onConfirmChange, onSettings, onRefresh, onFreeze, onApprove }: {
  data: PayoutAutomationDto | null;
  batch: PayoutBatchDto | null;
  canWrite: boolean;
  busy: boolean;
  confirming: boolean;
  onConfirmChange: (value: boolean) => void;
  onSettings: (cycle: PayoutCycle, enabled: boolean) => void;
  onRefresh: () => void;
  onFreeze: () => void;
  onApprove: (batch: PayoutBatchDto) => void;
}) {
  const settings = data?.settings;
  const preview = data?.preview ?? null;
  const [cycle, setCycle] = useState<PayoutCycle>(settings?.cycle ?? "weekly");
  const [enabled, setEnabled] = useState(settings?.enabled ?? false);
  if (!data || !settings) return <section className="panel item-report"><div className="info-box">Owner payout settings are not available for this outlet yet.</div></section>;

  const windowLabel = preview ? `${preview.window.periodStart.slice(0, 10)} → ${preview.window.periodEnd.slice(0, 10)}` : "—";
  return <section className="panel item-report" style={{ marginBottom: 14 }}>
    <div className="section-heading"><div><h3>Payout preview &amp; approval</h3><p>Cadence, preview and approval intent come from Marketplace. Nothing here moves money.</p></div><span className="settings-icon"><ShieldCheck size={20} /></span></div>
    <form className="finance-form" onSubmit={(event) => { event.preventDefault(); onSettings(cycle, enabled); }}>
      <label>Payout cycle<select value={cycle} onChange={(event) => setCycle(event.target.value as PayoutCycle)} disabled={!canWrite || busy}>
        {PAYOUT_CYCLES.map((value) => <option value={value} key={value}>{value[0].toUpperCase() + value.slice(1)}</option>)}
      </select></label>
      <label className="finance-toggle"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} disabled={!canWrite || busy} /> Payout workflow enabled</label>
      {canWrite && <button className="btn btn-outline" type="submit" disabled={busy}><ShieldCheck size={15} /> {busy ? "Saving…" : "Save cycle"}</button>}
    </form>
    <div className="finance-row"><span>Next closed window <small>{windowLabel} · {preview?.window.cycle ?? settings.cycle}</small></span><strong>{preview ? money(preview.totals.netPaise) : "—"}</strong></div>
    <div className="finance-row"><span>Eligible settlements <small>{preview ? `${preview.totals.lineCount} lines · checksum ${preview.checksum}` : "No preview"}</small></span><strong>{preview?.available ? "Priced" : preview?.overflow ? "Too large" : "Unavailable"}</strong></div>
    <div className="info-box">{data.notice}</div>
    {!!preview?.exclusions.length && <div className="info-box">{preview.exclusions.length} settlements in the window were excluded from this preview and will not be included in this payout intent.</div>}
    <div className="finance-actions">
      <button className="btn btn-outline" disabled={busy} onClick={onRefresh}><RefreshCw size={15} /> Refresh preview</button>
      {canWrite && settings.enabled && preview?.available && <button className="btn btn-primary" disabled={busy} onClick={onFreeze}><CreditCard size={15} /> {busy ? "Freezing…" : "Freeze batch"}</button>}
    </div>
    {batch && <div className="variant-panel">
      <div className="finance-row total"><span>{batch.reference} <small>{batch.status.replaceAll("_", " ")} · {batch.lineCount} lines · checksum {batch.checksum}</small></span><strong>{money(batch.netPaise)}</strong></div>
      <div className="info-box">{batch.notice}</div>
      {batch.status === "PREVIEW" && canWrite && !confirming && <div className="finance-actions"><button className="btn btn-primary" disabled={busy} onClick={() => onConfirmChange(true)}><ShieldCheck size={15} /> Approve snapshot…</button></div>}
      {batch.status === "PREVIEW" && canWrite && confirming && <div className="approval-banner"><Info size={18} /><div><strong>Approve this exact snapshot?</strong><span>Marketplace will reprice {batch.lineCount} settlements and queue an intent for checksum {batch.checksum}. No bank transfer or UTR is created here.</span></div><button disabled={busy} onClick={() => onApprove(batch)}>{busy ? "Approving…" : "Confirm approval"}</button><button disabled={busy} onClick={() => onConfirmChange(false)}>Cancel</button></div>}
      {batch.status === "APPROVED" && <div className="info-box"><CheckCircle2 size={15} /> Approval intent recorded in Marketplace. Use “Sync from Marketplace” to mirror it in the ledger below.</div>}
    </div>}
    <div className="info-box">Approval is a human gate, not a transfer. A real payout rail, tax sign-off and UTR reconciliation are still required before money moves.</div>
  </section>;
}

export function PayoutForm({ lines, busy, onSubmit }: {
  lines: SettlementLineRecord[];
  busy: boolean;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const [reference, setReference] = useState("");
  const [method, setMethod] = useState("");
  const [amount, setAmount] = useState("");
  const [status, setStatus] = useState("paid");
  const [settlementId, setSettlementId] = useState("");
  const selected = useMemo(() => lines.find((line) => line.settlementId === settlementId), [lines, settlementId]);
  function submit(event: FormEvent) {
    event.preventDefault();
    const amountPaise = rupeesToPaise(amount);
    if (!reference.trim() || !Number.isFinite(amountPaise) || amountPaise <= 0) return;
    const allocations = settlementId && selected ? [{ settlementId, amountPaise: Math.min(amountPaise, selected.netPaise) }] : [];
    onSubmit({ reference: reference.trim(), methodLabel: method.trim(), status, amountPaise, allocations });
    setReference(""); setMethod(""); setAmount(""); setSettlementId("");
  }
  return <form className="finance-form" onSubmit={submit}>
    <label>Reference<input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={128} placeholder="UTR / bank ref" required /></label>
    <label>Method<input value={method} onChange={(e) => setMethod(e.target.value)} maxLength={120} placeholder="Bank ****1234" /></label>
    <label>Amount (₹)<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="940.00" required /></label>
    <label>Status<select value={status} onChange={(e) => setStatus(e.target.value)}>
      <option value="scheduled">Scheduled</option><option value="processing">Processing</option>
      <option value="paid">Paid</option><option value="failed">Failed</option>
    </select></label>
    <label>Apply to settlement<select value={settlementId} onChange={(e) => setSettlementId(e.target.value)}>
      <option value="">None</option>
      {lines.map((line) => <option key={line.settlementId} value={line.settlementId}>#{line.orderNumber || line.id.slice(0, 8)} · {money(line.netPaise)}</option>)}
    </select></label>
    <button className="btn btn-primary" type="submit" disabled={busy}><Plus size={15} /> {busy ? "Saving…" : "Record payout"}</button>
  </form>;
}

export function FeeForm({ fee, busy, onSubmit }: { fee: FeeScheduleDto | null; busy: boolean; onSubmit: (body: Record<string, unknown>) => void }) {
  const [commissionBps, setCommissionBps] = useState(String(fee?.commissionBps ?? 0));
  const [platformFixed, setPlatformFixed] = useState(fee ? String(fee.platformFixedPaise / 100) : "0");
  const [gatewayBps, setGatewayBps] = useState(String(fee?.gatewayBps ?? 0));
  const [gatewayFixed, setGatewayFixed] = useState(fee ? String(fee.gatewayFixedPaise / 100) : "0");
  const [gstBps, setGstBps] = useState(String(fee?.gstBps ?? 0));
  function submit(event: FormEvent) {
    event.preventDefault();
    const platformFixedPaise = rupeesToPaise(platformFixed);
    const gatewayFixedPaise = rupeesToPaise(gatewayFixed);
    const values = [commissionBps, gatewayBps, gstBps].map(Number);
    if (values.some((value) => !Number.isSafeInteger(value) || value < 0 || value > 10_000)) return;
    if (!Number.isFinite(platformFixedPaise) || !Number.isFinite(gatewayFixedPaise)) return;
    onSubmit({ commissionBps: values[0], platformFixedPaise, gatewayBps: values[1], gatewayFixedPaise, gstBps: values[2] });
  }
  return <form className="finance-form" onSubmit={submit}>
    <label>Commission (bps)<input inputMode="numeric" value={commissionBps} onChange={(e) => setCommissionBps(e.target.value.replace(/\D/g, ""))} /></label>
    <label>Platform fixed (₹)<input inputMode="decimal" value={platformFixed} onChange={(e) => setPlatformFixed(e.target.value)} /></label>
    <label>Gateway (bps)<input inputMode="numeric" value={gatewayBps} onChange={(e) => setGatewayBps(e.target.value.replace(/\D/g, ""))} /></label>
    <label>Gateway fixed (₹)<input inputMode="decimal" value={gatewayFixed} onChange={(e) => setGatewayFixed(e.target.value)} /></label>
    <label>Tax on fees (bps)<input inputMode="numeric" value={gstBps} onChange={(e) => setGstBps(e.target.value.replace(/\D/g, ""))} /></label>
    <button className="btn btn-primary" type="submit" disabled={busy}><Info size={15} /> {busy ? "Saving…" : "Save fee schedule"}</button>
  </form>;
}

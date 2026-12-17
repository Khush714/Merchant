"use client";
/**
 * Advanced money workflows live here, never on Home. Each tab reads from an in-memory cache
 * that is loaded in parallel when Earnings opens, so switching tabs is an instant local render.
 * Mutations update that cache optimistically and revalidate in the background.
 */

import { memo, useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, CircleDollarSign, Clock, CreditCard, Download, FileText, Info, Play, Plus, RefreshCw, RotateCcw, ShieldCheck, TrendingUp, Wallet } from "lucide-react";
import { api } from "@/components/dialogs";
import { can, type AppRole } from "@/lib/roles";
import {
  PAYOUT_CYCLES,
  type PayoutAutomationDto,
  type PayoutBatchDto,
  type PayoutCycle,
  type PayoutSettingsDto,
} from "@/lib/payout-automation-payload";
import {
  money,
  type FeeScheduleDto,
  type FinanceSummary,
  type PayoutBalance,
  type PayoutBatch,
  type PayoutInbox,
  type PayoutSchedule,
  type PayoutScheduleRequest,
  type ReconciliationReportDto,
  type RefundInbox,
  type RefundRecord,
  type SettlementLinePage,
  type SettlementLineRecord,
  type StatementDetail,
  type StatementRecord,
} from "@/lib/types";
import { PayoutBalanceTab } from "@/components/payout-balance-tab";
import { PayoutBankAccountTab } from "@/components/payout-bank-account-tab";
import { PayoutBatchesTab } from "@/components/payout-batches-tab";
import { PayoutHistoryTab } from "@/components/payout-history-tab";
import { PayoutReconciliationTab } from "@/components/payout-reconciliation-tab";
import { PayoutScheduleTab } from "@/components/payout-schedule-tab";
import { PayoutStatementsTab } from "@/components/payout-statements-tab";

export type EarningsTab =
  | "overview" | "revenue" | "items" | "payments" | "insights"
  | "breakdown" | "refunds" | "statements" | "reconciliation" | "payouts" | "fees"
  | "schedule" | "batches" | "balance" | "bank";

type Props = {
  active: EarningsTab;
  role: AppRole;
  demo: boolean;
  businessId?: string;
  epoch: number;
  onChanged: () => void;
  notify: (message: string) => void;
};

const ZERO_FINANCE: FinanceSummary = {
  grossPaise: 0, commissionPaise: 0, gatewayFeePaise: 0, taxPaise: 0, refundPaise: 0,
  adjustmentPaise: 0, netPaise: 0, settlementCount: 0, statementCount: 0, allocatedPaise: 0, unallocatedPaise: 0,
};
const EMPTY_REFUNDS: RefundInbox = { available: true, notice: "", refunds: [], canWrite: false };
const EMPTY_PAYOUTS: PayoutInbox = {
  available: true, notice: "", payouts: [], summary: { totalPaise: 0, completedPaise: 0, unallocatedPaise: 0 },
};
const EMPTY_RECON: ReconciliationReportDto = {
  available: true, notice: "", latestRun: null, exceptions: [], counts: {},
  summary: { matchedSettlements: 0, allocatedSettlements: 0, openExceptions: 0 },
};

function badge(status: string) {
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
function errMessage(error: unknown) { return error instanceof Error ? error.message : "Something went wrong."; }

export const FinanceTabs = memo(function FinanceTabs({ active, role, demo, businessId, epoch, onChanged, notify }: Props) {
  const [finance, setFinance] = useState<FinanceSummary>(ZERO_FINANCE);
  const [lines, setLines] = useState<SettlementLineRecord[]>([]);
  const [lineCursor, setLineCursor] = useState<string | null>(null);
  const [linesHasMore, setLinesHasMore] = useState(false);
  const [linesLoading, setLinesLoading] = useState(false);
  const [refunds, setRefunds] = useState<RefundInbox>(EMPTY_REFUNDS);
  const [statements, setStatements] = useState<StatementRecord[]>([]);
  const [payouts, setPayouts] = useState<PayoutInbox>(EMPTY_PAYOUTS);
  const [automation, setAutomation] = useState<PayoutAutomationDto | null>(null);
  const [automationBatch, setAutomationBatch] = useState<PayoutBatchDto | null>(null);
  const [confirmingApproval, setConfirmingApproval] = useState(false);
  const [recon, setRecon] = useState<ReconciliationReportDto>(EMPTY_RECON);
  const [fee, setFee] = useState<FeeScheduleDto | null>(null);
  const [schedule, setSchedule] = useState<PayoutSchedule | null>(null);
  const [scheduleRequests, setScheduleRequests] = useState<PayoutScheduleRequest[]>([]);
  const [batches, setBatches] = useState<PayoutBatch[]>([]);
  const [balance, setBalance] = useState<PayoutBalance | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState("");
  const [openStatement, setOpenStatement] = useState<StatementDetail | null>(null);

  const load = useCallback(async (signal: AbortSignal) => {
    if (demo || !businessId) return;
    setBusy(true);
    setLinesLoading(true);
    const get = <T,>(path: string) => api<T>(path, { signal }).catch(() => null);
    try {
      const [f, l, r, s, p, c, feeData, sched, batchList, historyData, bal] = await Promise.all([
        get<FinanceSummary>("/api/merchant/finance"),
        get<SettlementLinePage>("/api/merchant/settlement-lines?limit=200"),
        get<RefundInbox>("/api/merchant/refunds"),
        get<{ statements: StatementRecord[] }>("/api/merchant/statements"),
        get<PayoutInbox>("/api/merchant/payouts"),
        get<ReconciliationReportDto>("/api/merchant/reconciliation"),
        get<{ schedule: FeeScheduleDto }>("/api/merchant/fees"),
        get<PayoutSchedule>("/api/merchant/settlement-schedule"),
        get<{ batches: PayoutBatch[] }>("/api/merchant/settlement-batches"),
        get<{ requests: PayoutScheduleRequest[] }>("/api/merchant/settlement-schedule/history"),
        get<PayoutBalance>("/api/merchant/finance/balance"),
      ]);
      if (signal.aborted) return;
      if (f) setFinance(f);
      if (l) {
        setLines(l.lines);
        setLineCursor(l.nextCursor);
        setLinesHasMore(l.hasMore);
      }
      if (r) setRefunds(r);
      if (s) setStatements(s.statements);
      if (p) setPayouts(p);
      if (c) setRecon(c);
      if (feeData) setFee(feeData.schedule);
      if (sched) setSchedule(sched);
      if (batchList) setBatches(batchList.batches);
      if (historyData) setScheduleRequests(historyData.requests);
      if (bal) setBalance(bal);
    } finally {
      if (!signal.aborted) { setBusy(false); setLinesLoading(false); }
    }
  }, [demo, businessId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, epoch]);

  const changed = useCallback(() => {
    onChanged();
  }, [onChanged]);

  const loadMoreLines = useCallback(async () => {
    if (!lineCursor || linesLoading) return;
    setLinesLoading(true);
    try {
      const path = `/api/merchant/settlement-lines?limit=200&cursor=${encodeURIComponent(lineCursor)}`;
      const page = await api<SettlementLinePage>(path).catch(() => null);
      if (!page) return;
      setLines((previous) => [...previous, ...page.lines]);
      setLineCursor(page.nextCursor);
      setLinesHasMore(page.hasMore);
    } finally { setLinesLoading(false); }
  }, [lineCursor, linesLoading]);

  async function run(path: string, body: unknown, success: string, key: string) {
    if (actionBusy) return;
    setActionBusy(key);
    try {
      const result = await api<{ notice?: string; message?: string }>(path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}),
      });
      notify(result.notice || result.message || success);
      changed();
    } catch (error) { notify(errMessage(error)); }
    finally { setActionBusy(""); }
  }

  async function automationPost<T>(path: string, body: unknown, success: string, key: string): Promise<T | null> {
    if (actionBusy) return null;
    setActionBusy(key);
    try {
      const result = await api<T>(path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}),
      });
      notify(success);
      changed();
      return result;
    } catch (error) { notify(errMessage(error)); return null; }
    finally { setActionBusy(""); }
  }

  async function saveAutomationSettings(cycle: PayoutCycle, enabled: boolean) {
    const result = await automationPost<{ settings: PayoutSettingsDto }>(
      "/api/merchant/payout-automation/settings", { cycle, enabled },
      "Payout cycle saved. Future previews use this schedule.", "payout-cycle",
    );
    if (result) setAutomation((current) => current ? { ...current, settings: result.settings } : current);
  }

  async function freezePayoutBatch() {
    const result = await automationPost<{ batch: PayoutBatchDto }>(
      "/api/merchant/payout-automation/batches", {},
      "Payout preview frozen. Review the checksum before approving.", "payout-freeze",
    );
    if (result) { setAutomationBatch(result.batch); setConfirmingApproval(false); }
  }

  async function approvePayoutBatch(batch: PayoutBatchDto) {
    const result = await automationPost<{ batch: PayoutBatchDto }>(
      `/api/merchant/payout-automation/batches/${batch.reference}/approve`, { checksum: batch.checksum },
      "Payout approved and queued. No bank transfer was created.", "payout-approve",
    );
    if (result) { setAutomationBatch(result.batch); setConfirmingApproval(false); }
  }

  async function openDetail(id: string) {
    if (openStatement?.id === id) { setOpenStatement(null); return; }
    if (actionBusy) return;
    setActionBusy(`statement-detail-${id}`);
    try {
      const result = await api<{ statement: StatementDetail }>(`/api/merchant/statements/${id}`);
      setOpenStatement(result.statement);
    } catch (error) { notify(errMessage(error)); }
    finally { setActionBusy(""); }
  }

  const canWriteRefund = !demo && can(role, "payments.refund");
  const canFinance = !demo && can(role, "finance.write");

  // ---------------------------------------------------------------- Gross → net waterfall
  if (active === "breakdown") {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Gross to net</h3><p>How collections become a settlement. Money is in paise from the authoritative feed.</p></div>
          <span className="settings-icon"><CircleDollarSign size={20} /></span>
        </div>
        {busy && <span className="revenue-updating">Updating…</span>}
        <div className="finance-row"><span>Gross collections <small>{finance.settlementCount} settlement lines</small></span><strong>{money(finance.grossPaise)}</strong></div>
        <div className="finance-row negative"><span>Commission <small>Marketplace platform fee</small></span><strong>&#8722;{money(finance.commissionPaise)}</strong></div>
        <div className="finance-row negative"><span>Gateway fees <small>{finance.gatewayFeePaise ? "Configured locally" : "No local gateway fee configured"}</small></span><strong>&#8722;{money(finance.gatewayFeePaise)}</strong></div>
        <div className="finance-row negative"><span>Tax on fees <small>Never charged on the food bill</small></span><strong>&#8722;{money(finance.taxPaise)}</strong></div>
        <div className="finance-row negative"><span>Refunds <small>Confirmed reversals</small></span><strong>&#8722;{money(finance.refundPaise)}</strong></div>
        <div className="finance-row"><span>Adjustments <small>Upstream corrections</small></span><strong>{money(finance.adjustmentPaise)}</strong></div>
        <div className="finance-row total"><span>Net settlement</span><strong>{money(finance.netPaise)}</strong></div>
        <div className="info-box">Marketplace is the source of truth for commission, refunds and adjustments. A configured gateway or tax split that changes the mirrored net raises a reconciliation exception instead of rewriting it.</div>
      </section>
    );
  }

  // ---------------------------------------------------------------- Refunds
  if (active === "refunds") {
    return (
      <div>
        {demo
          ? <div className="info-box">Refund requests and approvals appear here once you leave demo mode.</div>
          : !refunds.available
            ? <div className="info-box">{refunds.notice}</div>
            : renderRefunds(refunds, canWriteRefund, actionBusy, run, notify)}
        {busy && <span className="revenue-updating">Updating…</span>}
      </div>
    );
  }

  // ---------------------------------------------------------------- Schedule
  if (active === "schedule") {
    return (
      <PayoutScheduleTab
        schedule={schedule}
        scheduleRequests={scheduleRequests}
        balance={balance}
        role={role}
        demo={demo}
        onRefresh={onChanged}
        notify={notify}
      />
    );
  }

  // ---------------------------------------------------------------- Batches
  if (active === "batches") {
    return (
      <PayoutBatchesTab
        batches={batches}
        role={role}
        demo={demo}
        onRefresh={onChanged}
        notify={notify}
      />
    );
  }

  // ---------------------------------------------------------------- Balance
  if (active === "balance") {
    return (
      <PayoutBalanceTab
        balance={balance}
        role={role}
        demo={demo}
        onRefresh={onChanged}
        notify={notify}
      />
    );
  }

  // ---------------------------------------------------------------- Statements
  if (active === "statements") {
    return (
      <PayoutStatementsTab
        statements={statements}
        role={role}
        demo={demo}
        onRefresh={onChanged}
        notify={notify}
      />
    );
  }

  // ---------------------------------------------------------------- Reconciliation
  if (active === "reconciliation") {
    return (
      <PayoutReconciliationTab
        recon={recon}
        role={role}
        demo={demo}
        onRefresh={onChanged}
        notify={notify}
      />
    );
  }

  // ---------------------------------------------------------------- Payout history
  if (active === "payouts") {
    return (
      <PayoutHistoryTab
        payouts={payouts}
        role={role}
        demo={demo}
        onRefresh={onChanged}
        notify={notify}
      />
    );
  }

  // ---------------------------------------------------------------- Bank account
  if (active === "bank") {
    return (
      <PayoutBankAccountTab
        role={role}
        demo={demo}
        onRefresh={onChanged}
        notify={notify}
      />
    );
  }

  return null;
});

// ---------------------------------------------------------------- Refunds sub-component (extracted for JSX clarity)
function renderRefunds(
  refunds: RefundInbox,
  canWriteRefund: boolean,
  actionBusy: string,
  run: (path: string, body: unknown, success: string, key: string) => Promise<void>,
  notify: (message: string) => void,
) {
  const counts = refunds.refunds.reduce((acc, row) => {
    acc[row.status] = (acc[row.status] ?? 0) + 1;
    return acc;
  }, {} as Record<string, number>);
  return (
    <>
      <div className="earnings-grid revenue-stats">
        <div className="metric-card"><span className="metric-title">Requested</span><strong className="metric-value">{counts.requested ?? 0}</strong></div>
        <div className="metric-card"><span className="metric-title">Approved</span><strong className="metric-value">{counts.approved ?? 0}</strong></div>
        <div className="metric-card"><span className="metric-title">Settled</span><strong className="metric-value">{counts.settled ?? 0}</strong></div>
        <div className="metric-card"><span className="metric-title">Rejected</span><strong className="metric-value">{counts.rejected ?? 0}</strong></div>
      </div>
      {canWriteRefund && (
        <RefundRequestForm busy={actionBusy === "refund-new"} onSubmit={(orderNumber, amountPaise, reason) => run("/api/merchant/refunds", { orderNumber, amountPaise, reason }, "Refund request created. No money has moved yet.", "refund-new")} />
      )}
      <section className="panel item-report">
        <div className="section-heading">
          <div>
            <h3>Refund log</h3>
            <p>Requests, approvals and settled reversals for unpaired outlets.</p>
            <span className="settings-icon"><RotateCcw size={20} /></span>
          </div>
        </div>
        {refunds.refunds.length ? (
          <div className="finance-table" style={{ gridTemplateColumns: "minmax(0,1fr) 100px 90px 90px 150px" }}>
            <div className="finance-table-head" style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 100px 90px 90px 150px" }}>
              <span>Order</span>
              <span>Amount</span>
              <span>Status</span>
              <span>Reason</span>
              <span />
            </div>
            {refunds.refunds.map((row) => (
              <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 100px 90px 90px 150px" }} key={row.id}>
                <span><strong>#{row.orderNumber}</strong><small>{row.customerName}</small></span>
                <span><strong>{money(row.amountPaise)}</strong></span>
                <span>{badge(row.status)}</span>
                <span title={row.reason}>{row.reason || "\u2014"}</span>
                <span><RefundActions row={row} canWrite={canWriteRefund} busy={actionBusy} run={run} /></span>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <span className="empty-state"><RotateCcw size={25} /></span>
            <strong>No refunds yet</strong>
            <p>Approved refunds and provider reversals will appear here.</p>
          </div>
        )}
      </section>
      <div className="info-box">A refund request never moves money on its own. Approval and settlement are separate owner-only steps; paired outlets issue refunds in Marketplace.</div>
    </>
  );
}

// ---------------------------------------------------------------- form helpers

function RefundRequestForm({ busy, onSubmit }: { busy: boolean; onSubmit: (orderNumber: number, amountPaise: number, reason: string) => void }) {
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

function RefundActions({ row, canWrite, busy, run }: { row: RefundRecord; canWrite: boolean; busy: string; run: (path: string, body: unknown, success: string, key: string) => Promise<void> }) {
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

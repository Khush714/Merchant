"use client";

import { useMemo, useState } from "react";
import { CreditCard, Info, RefreshCw, Search, X } from "lucide-react";
import { api } from "@/components/dialogs";
import { can, type AppRole } from "@/lib/roles";
import { money, type PayoutInbox, type PayoutRecord } from "@/lib/types";

type PayoutHistoryTabProps = {
  payouts: PayoutInbox;
  role: AppRole;
  demo: boolean;
  onRefresh: () => void;
  notify: (message: string) => void;
};

const STATUS_LABELS: Record<string, string> = {
  scheduled: "Scheduled",
  processing: "Processing",
  paid: "Paid",
  failed: "Failed",
  reversed: "Reversed",
  completed: "Paid",
};

const STATUS_TONE: Record<string, string> = {
  paid: "bg-green-100 text-green-800",
  completed: "bg-green-100 text-green-800",
  processing: "bg-blue-100 text-blue-800",
  scheduled: "bg-amber-100 text-amber-800",
  failed: "bg-red-100 text-red-800",
  reversed: "bg-red-100 text-red-800",
};

function statusBadge(status: string) {
  const key = status.toLowerCase();
  return <span className={`px-2 py-1 rounded text-xs font-medium ${STATUS_TONE[key] ?? "bg-gray-100 text-gray-700"}`}>
    {STATUS_LABELS[key] ?? status}
  </span>;
}

export function PayoutHistoryTab({ payouts, role, demo, onRefresh, notify }: PayoutHistoryTabProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"all" | "paid" | "processing" | "failed" | "reversed" | "scheduled">("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [search, setSearch] = useState("");
  const canRead = !demo && can(role, "settlements.read");

  const allPayouts: PayoutRecord[] = payouts?.payouts ?? [];

  const filtered = useMemo(() => {
    return allPayouts.filter((row) => {
      const statusMatch = statusFilter === "all" || row.status.toLowerCase() === statusFilter;
      const dateMatch = (!dateFrom || row.createdAt.slice(0, 10) >= dateFrom) && (!dateTo || row.createdAt.slice(0, 10) <= dateTo);
      const searchMatch = !search ||
        row.reference.toLowerCase().includes(search.toLowerCase()) ||
        row.methodLabel.toLowerCase().includes(search.toLowerCase());
      return statusMatch && dateMatch && searchMatch;
    });
  }, [allPayouts, statusFilter, dateFrom, dateTo, search]);

  const totals = useMemo(() => {
    const byStatus: Record<string, { count: number; amount: number }> = {};
    for (const row of filtered) {
      const bucket = byStatus[row.status] ?? { count: 0, amount: 0 };
      bucket.count += 1;
      bucket.amount += row.amountPaise;
      byStatus[row.status] = bucket;
    }
    return byStatus;
  }, [filtered]);

  if (demo) {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Payout history</h3><p>Your bank payouts and settlement transfers.</p></div>
          <span className="settings-icon"><CreditCard size={20} /></span>
        </div>
        <div className="info-box">Connect your outlet to Savour Marketplace to view payout history.</div>
      </section>
    );
  }

  if (!canRead) {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Payout history</h3><p>Your bank payouts and settlement transfers.</p></div>
          <span className="settings-icon"><CreditCard size={20} /></span>
        </div>
        <div className="info-box">Your role does not allow viewing payout history.</div>
      </section>
    );
  }

  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 8)}01`;

  return (
    <section className="panel item-report">
      <div className="section-heading">
        <div><h3>Payout history</h3><p>Payouts are created by Savour Marketplace. You cannot initiate or cancel a payout yourself.</p></div>
        <span className="settings-icon"><CreditCard size={20} /></span>
      </div>

      <div className="finance-actions" style={{ marginBottom: 12 }}>
        <button onClick={onRefresh} disabled={refreshing} className="btn btn-outline">
          {refreshing ? "Refreshing…" : <><RefreshCw size={14} /> Refresh</>}
        </button>
      </div>

      <div className="earnings-grid revenue-stats" style={{ marginBottom: 16 }}>
        <div className="metric-card">
          <span className="metric-title">Total</span>
          <strong className="metric-value">{money(payouts.summary.totalPaise)}</strong>
          <span className="ml-1 text-xs text-gray-500">all payouts</span>
        </div>
        <div className="metric-card">
          <span className="metric-title">Paid</span>
          <strong className="metric-value">{money(payouts.summary.completedPaise)}</strong>
          <span className="ml-1 text-xs text-green-600">confirmed by provider</span>
        </div>
        <div className="metric-card">
          <span className="metric-title">Unallocated</span>
          <strong className="metric-value">{money(payouts.summary.unallocatedPaise)}</strong>
          <span className="ml-1 text-xs text-amber-600">awaiting settlement match</span>
        </div>
      </div>

      <div className="finance-table" style={{ gridTemplateColumns: "100px 120px 140px 120px 100px 1fr", marginBottom: 16 }}>
        <div className="finance-table-head" style={{ display: "grid", gridTemplateColumns: "100px 120px 140px 120px 100px 1fr" }}>
          <span>Status</span>
          <span>Reference</span>
          <span>Amount</span>
          <span>Method</span>
          <span>Date</span>
          <span>UTR</span>
        </div>
        <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "100px 120px 140px 120px 100px 1fr" }}>
          <span>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "12px" }}>
              <input type="checkbox" checked={statusFilter === "all"} onChange={() => setStatusFilter("all")} /> All
            </label>
          </span>
          <span>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "12px" }}>
              <input type="checkbox" checked={statusFilter === "paid"} onChange={() => setStatusFilter("paid")} /> Paid
            </label>
          </span>
          <span>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "12px" }}>
              <input type="checkbox" checked={statusFilter === "processing"} onChange={() => setStatusFilter("processing")} /> Processing
            </label>
          </span>
          <span>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "12px" }}>
              <input type="checkbox" checked={statusFilter === "failed"} onChange={() => setStatusFilter("failed")} /> Failed
            </label>
          </span>
          <span />
          <span>
            <button onClick={() => { setStatusFilter("all"); setDateFrom(""); setDateTo(""); setSearch(""); }} className="btn btn-outline btn-sm">
              <X size={13} /> Clear
            </button>
          </span>
        </div>
        <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "100px 120px 140px 120px 100px 1fr" }}>
          <span />
          <span />
          <span>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "12px" }}>
              From <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} style={{ padding: "2px 6px", fontSize: "12px" }} />
            </label>
          </span>
          <span>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "12px" }}>
              To <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} style={{ padding: "2px 6px", fontSize: "12px" }} />
            </label>
          </span>
          <span />
          <span>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "12px" }}>
              <Search size={13} />
              <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search reference…" style={{ padding: "2px 6px", fontSize: "12px", width: "120px" }} />
            </label>
          </span>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="empty-state">
          <span className="empty-state"><CreditCard size={25} /></span>
          <strong>No payouts found</strong>
          <p>Payouts appear here once Savour Marketplace creates them for your settlement cycle.</p>
        </div>
      ) : (
        <div className="finance-table" style={{ gridTemplateColumns: "100px 120px 140px 120px 100px 1fr" }}>
          <div className="finance-table-head" style={{ display: "grid", gridTemplateColumns: "100px 120px 140px 120px 100px 1fr" }}>
            <span>Status</span>
            <span>Reference</span>
            <span>Amount</span>
            <span>Method</span>
            <span>Date</span>
            <span>UTR</span>
          </div>
          {filtered.map((row) => (
            <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "100px 120px 140px 120px 100px 1fr" }} key={row.reference}>
              <span>{statusBadge(row.status)}</span>
              <span><strong>{row.reference}</strong></span>
              <span>{money(row.amountPaise)}</span>
              <span>{row.methodLabel || "—"}</span>
              <span>{new Date(row.createdAt).toLocaleDateString("en-IN")}</span>
              <span>{row.completedAt ? new Date(row.completedAt).toLocaleDateString("en-IN") : "—"}</span>
            </div>
          ))}
          {filtered.length > 0 && (
            <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "100px 120px 140px 120px 100px 1fr", fontWeight: 600, borderTop: "1px solid #e5e7eb", marginTop: 8, paddingTop: 8 }}>
              <span>Subtotal</span>
              <span />
              <strong>{money(filtered.reduce((sum, row) => sum + row.amountPaise, 0))}</strong>
              <span />
              <span />
              <span />
            </div>
          )}
        </div>
      )}

      <div className="info-box" style={{ marginTop: 14 }}>
        <Info size={16} />
        <div>
          <strong>Statuses explained</strong>
          <span>
            "Scheduled" means the payout is queued for the next batch. "Processing" means the transfer
            has been sent to the payment provider and awaits confirmation. "Paid" means the provider
            confirmed the funds reached your bank account. "Failed" or "Reversed" means the transfer
            did not complete and will be retried or corrected by Savour Marketplace.
          </span>
        </div>
      </div>
    </section>
  );
}

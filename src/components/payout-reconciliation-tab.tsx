"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, Play, RefreshCw } from "lucide-react";
import { api } from "@/components/dialogs";
import { can, type AppRole } from "@/lib/roles";
import { money, type ReconciliationReportDto } from "@/lib/types";

type ReconciliationTabProps = {
  recon: ReconciliationReportDto;
  role: AppRole;
  demo: boolean;
  onRefresh: () => void;
  notify: (message: string) => void;
};

const SEVERITY_TONE: Record<string, string> = {
  critical: "text-red-700 bg-red-50",
  warning: "text-amber-700 bg-amber-50",
  info: "text-blue-700 bg-blue-50",
};

export function PayoutReconciliationTab({ recon, role, demo, onRefresh, notify }: ReconciliationTabProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [resolving, setResolving] = useState<string | null>(null);
  const canWrite = !demo && can(role, "finance.write");
  const canRead = !demo && can(role, "settlements.read");

  const runReconciliation = async () => {
    if (!canWrite) return;
    try {
      await api<{ ok: boolean }>("/api/merchant/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      notify("Reconciliation completed.");
      void onRefresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Reconciliation failed.");
    } finally {
      setRefreshing(false);
    }
  };

  const resolveException = async (id: string, note: string) => {
    setResolving(id);
    try {
      await api<{ ok: boolean }>(`/api/merchant/reconciliation/${id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note }),
      });
      notify("Exception resolved.");
      void onRefresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not resolve exception.");
    } finally {
      setResolving(null);
    }
  };

  if (demo) {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Settlement verification</h3><p>Reconciliation between your settlements and payouts.</p></div>
          <span className="settings-icon"><AlertTriangle size={20} /></span>
        </div>
        <div className="info-box">Connect your outlet to Savour Marketplace to view reconciliation results.</div>
      </section>
    );
  }

  if (!canRead) {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Settlement verification</h3><p>Reconciliation between your settlements and payouts.</p></div>
          <span className="settings-icon"><AlertTriangle size={20} /></span>
        </div>
        <div className="info-box">Your role does not allow viewing reconciliation data.</div>
      </section>
    );
  }

  const latestRun = recon.latestRun;
  const openExceptions = recon.exceptions.filter((e) => e.status === "open");

  return (
    <section className="panel item-report">
      <div className="section-heading">
        <div><h3>Settlement verification</h3><p>Reconciliation matches your order settlements to bank payouts and surfaces any mismatches.</p></div>
        <span className="settings-icon"><AlertTriangle size={20} /></span>
      </div>

      <div className="finance-actions" style={{ marginBottom: 12 }}>
        {canWrite && (
          <button
            onClick={runReconciliation}
            disabled={refreshing}
            className="btn btn-primary"
          >
            {refreshing ? "Running…" : <><Play size={14} /> Run reconciliation</>}
          </button>
        )}
        <button onClick={onRefresh} disabled={refreshing} className="btn btn-outline">
          {refreshing ? "Refreshing…" : <><RefreshCw size={14} /> Refresh</>}
        </button>
      </div>

      {latestRun ? (
        <div className="earnings-grid revenue-stats" style={{ marginBottom: 16 }}>
          <div className="metric-card">
            <span className="metric-title">Matched settlements</span>
            <strong className="metric-value">{recon.summary.matchedSettlements}</strong>
          </div>
          <div className="metric-card">
            <span className="metric-title">Allocated to payouts</span>
            <strong className="metric-value">{recon.summary.allocatedSettlements}</strong>
          </div>
          <div className="metric-card">
            <span className="metric-title">Open exceptions</span>
            <strong className="metric-value">{recon.summary.openExceptions}</strong>
          </div>
          <div className="metric-card">
            <span className="metric-title">Last run</span>
            <strong className="metric-value">{new Date(latestRun.startedAt).toLocaleDateString("en-IN")}</strong>
          </div>
        </div>
      ) : (
        <div className="info-box">No reconciliation has been run yet. Click "Run reconciliation" to verify your settlements.</div>
      )}

      {openExceptions.length > 0 && (
        <section className="panel item-report" style={{ marginTop: 12 }}>
          <div className="section-heading">
            <div><h3>Open exceptions</h3><p>Items that need your attention.</p></div>
            <span className="settings-icon"><AlertTriangle size={20} /></span>
          </div>
          <div className="finance-table" style={{ gridTemplateColumns: "140px 100px 120px 120px 1fr" }}>
            <div className="finance-table-head" style={{ display: "grid", gridTemplateColumns: "140px 100px 120px 120px 1fr" }}>
              <span>Exception</span>
              <span>Severity</span>
              <span>Expected</span>
              <span>Actual</span>
              <span>Detail</span>
            </div>
            {openExceptions.map((exc) => (
              <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "140px 100px 120px 120px 1fr" }} key={exc.id}>
                <span>{exc.kind.replaceAll("_", " ")}</span>
                <span className={`${SEVERITY_TONE[exc.severity] ?? ""} text-xs font-medium px-2 py-1 rounded`}>
                  {exc.severity}
                </span>
                <span>{exc.expectedPaise ? money(exc.expectedPaise) : "—"}</span>
                <span>{exc.actualPaise ? money(exc.actualPaise) : "—"}</span>
                <span>{exc.detail}</span>
              </div>
            ))}
          </div>
          {canWrite && openExceptions.length > 0 && (
            <div className="finance-actions" style={{ marginTop: 10 }}>
              {openExceptions.map((exc) => (
                <div key={exc.id} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span style={{ fontSize: "12px", color: "#6b7280", flex: 1 }}>{exc.kind.replaceAll("_", " ")}</span>
                  <input
                    className="input input-sm"
                    placeholder="Resolution note"
                    key={`note-${exc.id}`}
                  />
                  <button
                    onClick={() => {
                      const input = document.querySelector(`#note-${exc.id}`) as HTMLInputElement | null;
                      if (input?.value.trim()) {
                        resolveException(exc.id, input.value.trim());
                      }
                    }}
                    disabled={resolving === exc.id}
                    className="btn btn-outline btn-sm"
                  >
                    {resolving === exc.id ? "Resolving…" : "Resolve"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
      {openExceptions.length === 0 && recon.exceptions.length === 0 && recon.available !== false && (
        <div className="empty-state">
          <span className="empty-state"><CheckCircle2 size={25} /></span>
          <strong>No exceptions</strong>
          <p>The latest reconciliation found no mismatches.</p>
        </div>
      )}

      <div className="info-box" style={{ marginTop: 14 }}>
        <Info size={16} />
        <div>
          <strong>Reconciliation reports anomalies; it never changes source-of-truth money.</strong>
          <span>Marketplace remains the single source of financial truth. Exceptions are flagged for review, not silently corrected.</span>
        </div>
      </div>
    </section>
  );
}

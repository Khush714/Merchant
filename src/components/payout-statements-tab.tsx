"use client";

import { useCallback, useEffect, useState } from "react";
import { Calendar, Download, FileText, Info, RefreshCw } from "lucide-react";
import { api } from "@/components/dialogs";
import { can, type AppRole } from "@/lib/roles";
import { money, type StatementRecord } from "@/lib/types";

type StatementsTabProps = {
  statements: StatementRecord[];
  role: AppRole;
  demo: boolean;
  onRefresh: () => void;
  notify: (message: string) => void;
};

export function PayoutStatementsTab({ statements, role, demo, onRefresh, notify }: StatementsTabProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [openStatement, setOpenStatement] = useState<StatementRecord | null>(null);
  const canWrite = !demo && can(role, "finance.write");
  const canRead = !demo && can(role, "settlements.read");

  const generateStatement = async (from: string, to: string) => {
    if (!canWrite) return;
    try {
      await api<{ notice: string }>("/api/merchant/statements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from, to }),
      });
      notify("Statement generated.");
      void onRefresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not generate statement.");
    }
  };

  const openDetail = (statement: StatementRecord) => {
    setOpenStatement(openStatement?.id === statement.id ? null : statement);
  };

  if (demo) {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Financial statements</h3><p>Downloadable settlement statements for closed periods.</p></div>
          <span className="settings-icon"><FileText size={20} /></span>
        </div>
        <div className="info-box">Connect your outlet to Savour Marketplace to view statements.</div>
      </section>
    );
  }

  if (!canRead) {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Financial statements</h3><p>Downloadable settlement statements.</p></div>
          <span className="settings-icon"><FileText size={20} /></span>
        </div>
        <div className="info-box">Your role does not allow viewing statements.</div>
      </section>
    );
  }

  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 8)}01`;

  return (
    <section className="panel item-report">
      <div className="section-heading">
        <div><h3>Financial statements</h3><p>Immutable statements generated from finalized Marketplace settlement records.</p></div>
        <span className="settings-icon"><FileText size={20} /></span>
      </div>

      <div className="finance-actions" style={{ marginBottom: 12 }}>
        {canWrite && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.target as HTMLFormElement;
              const from = (form.elements.namedItem("from") as HTMLInputElement).value;
              const to = (form.elements.namedItem("to") as HTMLInputElement).value;
              if (from && to) generateStatement(from, to);
            }}
            className="finance-form"
            style={{ display: "flex", gap: 8, alignItems: "flex-end" }}
          >
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span style={{ fontSize: "12px", fontWeight: 600 }}>From</span>
              <input name="from" type="date" defaultValue={monthStart} required />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span style={{ fontSize: "12px", fontWeight: 600 }}>To</span>
              <input name="to" type="date" defaultValue={today} required />
            </label>
            <button type="submit" disabled={refreshing} className="btn btn-primary">
              {refreshing ? "Generating…" : "Generate statement"}
            </button>
          </form>
        )}
        <button onClick={onRefresh} disabled={refreshing} className="btn btn-outline">
          {refreshing ? "Refreshing…" : <><RefreshCw size={14} /> Refresh</>}
        </button>
      </div>

      {statements.length === 0 ? (
        <div className="empty-state">
          <span className="empty-state"><FileText size={25} /></span>
          <strong>No statements yet</strong>
          <p>Generate a statement for a closed period to freeze its totals and line items.</p>
        </div>
      ) : (
        <div className="finance-table" style={{ gridTemplateColumns: "140px 120px 120px 120px 100px 1fr" }}>
          <div className="finance-table-head" style={{ display: "grid", gridTemplateColumns: "140px 120px 120px 120px 100px 1fr" }}>
            <span>Statement number</span>
            <span>Period</span>
            <span>Net amount</span>
            <span>Lines</span>
            <span>Status</span>
            <span>Actions</span>
          </div>
          {statements.map((stmt) => (
            <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "140px 120px 120px 120px 100px 1fr" }} key={stmt.number}>
              <span><strong>{stmt.number}</strong></span>
              <span>{stmt.periodFrom} → {stmt.periodTo}</span>
              <span>{money(stmt.netPaise)}</span>
              <span>{stmt.lineCount}</span>
              <span>{stmt.status}</span>
              <span>
                <button
                  onClick={() => openDetail(stmt)}
                  disabled={openStatement?.id === stmt.id}
                  className="btn btn-outline"
                >
                  {openStatement?.id === stmt.id ? "Closing…" : "View"}
                </button>
                <a href={`/api/merchant/statements/${stmt.id}/pdf`} download className="btn btn-outline">
                  <Download size={14} /> PDF
                </a>
              </span>
            </div>
          ))}
        </div>
      )}

      {openStatement && (
        <div className="variant-panel" style={{ marginTop: 14 }}>
          <div className="finance-row total">
            <span>{openStatement.number}</span>
            <strong>{money(openStatement.netPaise)}</strong>
            <span className="ml-2">{openStatement.lineCount} lines</span>
            <span className="ml-2">Checksum: {openStatement.checksum}</span>
          </div>
          <div className="finance-row">
            <span>Period</span>
            <strong>{openStatement.periodFrom} → {openStatement.periodTo}</strong>
          </div>
          <div className="finance-row">
            <span>Status</span>
            <strong>{openStatement.status}</strong>
          </div>
          <div className="finance-row">
            <span>Generated</span>
            <strong>{new Date(openStatement.createdAt).toLocaleString("en-IN")}</strong>
          </div>
          <button onClick={() => setOpenStatement(null)} className="btn btn-outline">Close details</button>
          <a href={`/api/merchant/statements/${openStatement.id}/csv`} download className="btn btn-outline">
            <Download size={14} /> Download CSV
          </a>
        </div>
      )}

      <div className="info-box" style={{ marginTop: 14 }}>
        <Info size={16} />
        <div>
          <strong>Statements are generated from finalized Marketplace financial records.</strong>
          <span>Once generated, a statement's totals are immutable. Download PDF or CSV for your records.</span>
        </div>
      </div>
    </section>
  );
}

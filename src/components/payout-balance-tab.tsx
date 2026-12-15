"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Clock, CreditCard, Info, Wallet } from "lucide-react";
import { api } from "@/components/dialogs";
import { can, type AppRole } from "@/lib/roles";
import { money, type PayoutBalance } from "@/lib/types";

type BalanceTabProps = {
  balance: PayoutBalance | null;
  role: AppRole;
  demo: boolean;
  onRefresh: () => void;
  notify: (message: string) => void;
};

const BALANCE_MEANINGS: Record<string, string> = {
  pending: "Orders not yet eligible for payout — awaiting settlement cycle processing.",
  available: "Eligible for payout scheduling — included in the next batch generation.",
  reserved: "Already assigned to a frozen batch — awaiting transfer execution.",
  processing: "Transfer initiated but not yet confirmed by the payment provider.",
};

export function PayoutBalanceTab({ balance, role, demo, onRefresh, notify }: BalanceTabProps) {
  const [refreshing, setRefreshing] = useState(false);
  const canRead = !demo && can(role, "settlements.read");

  if (demo) {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Restaurant balance</h3><p>Your available earnings across settlement stages.</p></div>
          <span className="settings-icon"><Wallet size={20} /></span>
        </div>
        <div className="info-box">Connect your outlet to Savour Marketplace to view your balance.</div>
      </section>
    );
  }

  if (!canRead) {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Restaurant balance</h3><p>Your available earnings across settlement stages.</p></div>
          <span className="settings-icon"><Wallet size={20} /></span>
        </div>
        <div className="info-box">Your role does not allow viewing balance information.</div>
      </section>
    );
  }

  const pending = balance?.pending ?? 0;
  const available = balance?.available ?? 0;
  const reserved = balance?.reserved ?? 0;
  const processing = balance?.processing ?? 0;
  const lifetimeSettled = balance?.lifetimeSettled ?? 0;
  const total = pending + available + reserved + processing;

  return (
    <section className="panel item-report">
      <div className="section-heading">
        <div><h3>Restaurant balance</h3><p>Money is shown in four stages. Only "Available" is eligible for the next payout.</p></div>
        <span className="settings-icon"><Wallet size={20} /></span>
      </div>

      <div className="finance-actions" style={{ marginBottom: 12 }}>
        <button onClick={onRefresh} disabled={refreshing} className="btn btn-outline">
          {refreshing ? "Refreshing…" : <><CreditCard size={14} /> Refresh</>}
        </button>
      </div>

      <div className="earnings-grid revenue-stats" style={{ marginBottom: 16 }}>
        <div className="metric-card">
          <span className="metric-title">Pending</span>
          <strong className="metric-value">{money(pending)}</strong>
          <span className="ml-1 text-xs text-gray-500">not yet eligible</span>
        </div>
        <div className="metric-card">
          <span className="metric-title">Available</span>
          <strong className="metric-value">{money(available)}</strong>
          <span className="ml-1 text-xs text-green-600">eligible for payout</span>
        </div>
        <div className="metric-card">
          <span className="metric-title">Reserved</span>
          <strong className="metric-value">{money(reserved)}</strong>
          <span className="ml-1 text-xs text-amber-600">assigned to batch</span>
        </div>
        <div className="metric-card">
          <span className="metric-title">Processing</span>
          <strong className="metric-value">{money(processing)}</strong>
          <span className="ml-1 text-xs text-blue-600">in transfer</span>
        </div>
      </div>

      <div className="finance-row total" style={{ marginTop: 10 }}>
        <span>Total tracked</span>
        <strong>{money(total)}</strong>
      </div>

      <div className="finance-row" style={{ marginTop: 14 }}>
        <span>Lifetime settled</span>
        <strong>{money(lifetimeSettled)}</strong>
        <span className="ml-2 text-xs text-gray-500">Cumulative amount paid out to your bank account.</span>
      </div>

      <div style={{ marginTop: 16 }}>
        <h4 style={{ fontSize: "14px", fontWeight: 600, marginBottom: 8 }}>What each balance means</h4>
        <div className="finance-table" style={{ gridTemplateColumns: "140px 1fr" }}>
          <div className="finance-table-head" style={{ display: "grid", gridTemplateColumns: "140px 1fr" }}>
            <span>Balance</span>
            <span>Meaning</span>
          </div>
          {Object.entries(BALANCE_MEANINGS).map(([key, meaning]) => (
            <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "140px 1fr" }} key={key}>
              <span><strong>{key.charAt(0).toUpperCase() + key.slice(1)}</strong></span>
              <span>{meaning}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="info-box" style={{ marginTop: 14 }}>
        <Info size={16} />
        <div>
          <strong>Only "Available" is eligible for payout.</strong>
          <span>
            Pending orders are not yet due for settlement. Reserved amounts are locked
            in a frozen batch. Processing amounts have been sent to the payment provider
            and await confirmation. Do not treat any other balance as withdrawable.
          </span>
        </div>
      </div>
    </section>
  );
}

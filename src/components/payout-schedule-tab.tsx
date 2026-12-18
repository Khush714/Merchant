"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Calendar, Clock, CreditCard, Info, RefreshCw, ShieldCheck, TrendingUp, Wallet } from "lucide-react";
import { api } from "@/components/dialogs";
import { can, type AppRole } from "@/lib/roles";
import { money, type PayoutBalance, type PayoutSchedule, type PayoutScheduleRequest } from "@/lib/types";

type ScheduleTabProps = {
  schedule: PayoutSchedule | null;
  scheduleRequests: PayoutScheduleRequest[];
  balance: PayoutBalance | null;
  role: AppRole;
  demo: boolean;
  onRefresh: () => void;
  notify: (message: string) => void;
};

const CYCLE_LABELS: Record<string, string> = {
  DAILY: "Daily",
  T1: "T+1 (next business day)",
  T2: "T+2 (two business days)",
  WEEKLY: "Weekly (Friday)",
};

// Single source of truth for the change-history table columns so the header
// and every row stay perfectly aligned.
const CHANGE_HISTORY_COLUMNS = "120px 120px 120px 140px 1fr";

function statusBadge(status: string) {
  const tone = status === "active" ? "bg-green-100 text-green-800"
    : status === "suspended" ? "bg-red-100 text-red-800"
    : "bg-gray-100 text-gray-700";
  return <span className={`px-2 py-1 rounded text-xs font-medium ${tone}`}>{status}</span>;
}

export function PayoutScheduleTab({ schedule, scheduleRequests, balance, role, demo, onRefresh, notify }: ScheduleTabProps) {
  const [requesting, setRequesting] = useState(false);
  const [newCycle, setNewCycle] = useState<"DAILY" | "T1" | "T2" | "WEEKLY">("WEEKLY");
  const [newWeeklyDay, setNewWeeklyDay] = useState("FRIDAY");
  const [confirming, setConfirming] = useState(false);

  const canWrite = !demo && can(role, "settings.write");
  const currentCycle = schedule?.cycle ?? "WEEKLY";
  const nextPayoutDate = schedule?.effectiveFrom ?? "—";

  const doRequestChange = async () => {
    if (requesting || !canWrite) return;
    setRequesting(true);
    try {
      const result = await api<{ ok: boolean; requestId: number; decision: string; effectiveAt: string | null }>(
        "/api/merchant/settlement-schedule/change",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestedCycle: newCycle,
            requestedWeeklyDay: newCycle === "WEEKLY" ? newWeeklyDay : undefined,
            reason: "Merchant requested cycle change via partner dashboard.",
          }),
        },
      );
      if (result?.ok) {
        notify(`Payout cycle change requested. Approved — applies from ${result.effectiveAt ?? "the next eligible boundary"}.`);
        setConfirming(false);
        void onRefresh();
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not request cycle change.");
    } finally {
      setRequesting(false);
    }
  };

  const requestChange = async (event: FormEvent) => {
    event.preventDefault();
    await doRequestChange();
  };

  if (demo) {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Payout schedule</h3><p>Your settlement cycle and payout preferences.</p></div>
          <span className="settings-icon"><Wallet size={20} /></span>
        </div>
        <div className="info-box">Connect your outlet to Savour Marketplace to manage your payout schedule.</div>
      </section>
    );
  }

  return (
    <section className="panel item-report">
      <div className="section-heading">
        <div><h3>Payout schedule</h3><p>How often Savour settles your earnings to your bank account.</p></div>
        <span className="settings-icon"><Wallet size={20} /></span>
      </div>

      <div className="earnings-grid revenue-stats" style={{ marginTop: 10 }}>
        <div className="metric-card">
          <span className="metric-title">Current cycle</span>
          <strong className="metric-value">{CYCLE_LABELS[currentCycle]}</strong>
        </div>
        <div className="metric-card">
          <span className="metric-title">Next payout date</span>
          <strong className="metric-value">{nextPayoutDate}</strong>
        </div>
        <div className="metric-card">
          <span className="metric-title">Schedule status</span>
          <strong className="metric-value">{schedule?.status}</strong>{" "}
          {schedule && statusBadge(schedule.status)}
        </div>
        <div className="metric-card">
          <span className="metric-title">Weekly payout day</span>
          <strong className="metric-value">{schedule?.weeklyDay ?? "Friday"}</strong>
        </div>
      </div>

      <div className="finance-row" style={{ marginTop: 14 }}>
        <span>Daily cutoff time</span>
        <strong>18:00 IST</strong>
        <span className="ml-2 text-xs text-gray-500">Orders placed before 18:00 IST enter the day's settlement cycle.</span>
      </div>

      {balance && (
        <div className="earnings-grid revenue-stats" style={{ marginTop: 14 }}>
          <div className="metric-card">
            <span className="metric-title">Pending</span>
            <strong className="metric-value">{money(balance.pending)}</strong>
          </div>
          <div className="metric-card">
            <span className="metric-title">Available</span>
            <strong className="metric-value">{money(balance.available)}</strong>
          </div>
          <div className="metric-card">
            <span className="metric-title">Reserved</span>
            <strong className="metric-value">{money(balance.reserved)}</strong>
          </div>
          <div className="metric-card">
            <span className="metric-title">Processing</span>
            <strong className="metric-value">{money(balance.processing)}</strong>
          </div>
        </div>
      )}

      <div className="finance-actions" style={{ marginTop: 16 }}>
        {canWrite ? (
          <form onSubmit={requestChange} className="finance-form">
            <label>
              <span>Change payout cycle to</span>
              <select value={newCycle} onChange={(e) => setNewCycle(e.target.value as "DAILY" | "T1" | "T2" | "WEEKLY")} disabled={requesting}>
                <option value="DAILY">Daily</option>
                <option value="T1">T+1 (next business day)</option>
                <option value="T2">T+2 (two business days)</option>
                <option value="WEEKLY">Weekly (Friday)</option>
              </select>
            </label>
            {newCycle === "WEEKLY" && (
              <label>
                <span>Weekly payout day</span>
                <select value={newWeeklyDay} onChange={(e) => setNewWeeklyDay(e.target.value)} disabled={requesting}>
                  <option value="FRIDAY">Friday</option>
                  <option value="MONDAY">Monday</option>
                  <option value="TUESDAY">Tuesday</option>
                  <option value="WEDNESDAY">Wednesday</option>
                  <option value="THURSDAY">Thursday</option>
                  <option value="SATURDAY">Saturday</option>
                  <option value="SUNDAY">Sunday</option>
                </select>
              </label>
            )}
            <button
              type="submit"
              disabled={requesting || !canWrite}
              className={`btn ${requesting || !canWrite ? "btn-outline" : "btn-primary"}`}
            >
              {requesting ? "Requesting…" : "Request cycle change"}
            </button>
            <span className="ml-2 text-xs text-gray-500">Changes are automatically approved and apply from the next eligible schedule boundary.</span>
          </form>
        ) : (
          <button
            onClick={() => setConfirming(true)}
            disabled={!canWrite}
            className="btn btn-outline"
          >
            {confirming ? "Requesting…" : "Request cycle change"}
          </button>
        )}
        <button onClick={onRefresh} disabled={requesting} className="btn btn-outline">
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {confirming && canWrite && (
        <div className="approval-banner" style={{ marginTop: 10 }}>
          <Info size={18} />
          <div>
            <strong>Confirm cycle change to {CYCLE_LABELS[newCycle]}?</strong>
            <span>This will be automatically approved. The new cycle applies from the next eligible schedule boundary. Already-frozen batches are not affected.</span>
          </div>
          <button onClick={() => doRequestChange()} disabled={requesting}>
            {requesting ? "Requesting…" : "Confirm change"}
          </button>
          <button onClick={() => setConfirming(false)}>Cancel</button>
        </div>
      )}

      {scheduleRequests.length > 0 && (
        <section className="panel item-report" style={{ marginTop: 16 }}>
          <div className="section-heading">
            <div><h3>Change history</h3><p>Your payout cycle change requests.</p></div>
            <span className="settings-icon"><Clock size={20} /></span>
          </div>
          <div className="finance-table" style={{ gridTemplateColumns: CHANGE_HISTORY_COLUMNS }}>
            <div className="finance-table-head" style={{ display: "grid", gridTemplateColumns: CHANGE_HISTORY_COLUMNS }}>
              <span>Requested cycle</span>
              <span>Decision</span>
              <span>Effective date</span>
              <span>Requested at</span>
              <span>Reason</span>
            </div>
            {scheduleRequests.map((req) => (
              <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: CHANGE_HISTORY_COLUMNS }} key={req.id}>
                <span><strong>{CYCLE_LABELS[req.requestedCycle]}</strong>{req.requestedWeeklyDay ? ` · ${req.requestedWeeklyDay}` : ""}</span>
                <span>{req.decision ?? "Pending"}</span>
                <span>{req.requestedEffectiveAt ?? "—"}</span>
                <span>{new Date(req.createdAt).toLocaleDateString("en-IN")}</span>
                <span>{req.reason ?? "—"}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </section>
  );
}

"use client";
import { useState } from "react";
import { CalendarOff, Clock3, Power } from "lucide-react";
import { QUICK_PAUSE_MINUTES, QUICK_PAUSE_REASONS, closureState } from "@/lib/closure";
import type { Business } from "@/lib/types";

type Props = {
  business: Business;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
  onDone?: () => void;
};

const PRESETS = QUICK_PAUSE_REASONS.slice(0, -1) as readonly string[];

/** Mode A: one-tap pause with an auto-expiring reopening time. No schedule changes, no cancelled orders. */
export function QuickPause({ business, onSave, onDone }: Props) {
  const state = closureState(business);
  const [reason, setReason] = useState(state.source === "pause" ? state.reason : "Low staff");
  const [minutes, setMinutes] = useState<number>(QUICK_PAUSE_MINUTES[1]);
  const [customDuration, setCustomDuration] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(payload: Record<string, unknown>) {
    setBusy(true); setError("");
    try { await onSave(payload); onDone?.(); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not update store status."); }
    finally { setBusy(false); }
  }

  if (state.closed) {
    return <div className="form-stack">
      <div className="closing-status closed" role="status">
        <CalendarOff size={18} />
        <div>
          <strong>Not accepting new orders</strong>
          <span>{state.reason || "Paused"}{state.source === "switch" ? " · store switch is off" : ""}</span>
          {state.until && <span>Reopens automatically {new Date(state.until).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} IST</span>}
        </div>
      </div>
      <p className="dialog-copy">Orders already placed are still in your queue. Only new orders are blocked; your regular hours are unchanged.</p>
      {error && <p className="form-error">{error}</p>}
      <button className="btn btn-primary full large" disabled={busy} onClick={() => void run({ action: "resume" })}><Power size={16} /> {busy ? "Reopening…" : "Resume orders now"}</button>
    </div>;
  }

  const selectedPreset = PRESETS.includes(reason) ? reason : "Other";
  return <form className="form-stack" onSubmit={(event) => { event.preventDefault(); void run({ action: "pause", reason: reason.trim(), minutes }); }}>
    <div className="closing-status open" role="status">
      <Clock3 size={18} />
      <div><strong>Accepting new orders</strong><span>Your normal hours and availability apply.</span></div>
    </div>
    <div>
      <label>Why are you pausing?</label>
      <div className="pause-chips">{QUICK_PAUSE_REASONS.map((preset) => <button type="button" key={preset} aria-pressed={selectedPreset === preset} className={selectedPreset === preset ? "selected" : ""} onClick={() => setReason(preset === "Other" ? "" : preset)}>{preset}</button>)}</div>
      <input aria-label="Pause reason" maxLength={120} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="e.g. Two call-outs tonight" />
    </div>
    <div>
      <label>Pause for</label>
      <div className="pause-chips">{QUICK_PAUSE_MINUTES.map((value) => <button type="button" key={value} aria-pressed={!customDuration && minutes === value} className={!customDuration && minutes === value ? "selected" : ""} onClick={() => { setCustomDuration(false); setMinutes(value); }}>{value} min</button>)}<button type="button" aria-pressed={customDuration} className={customDuration ? "selected" : ""} onClick={() => setCustomDuration(true)}>Custom</button></div>
      {customDuration && <label>Minutes<input aria-label="Custom pause minutes" type="number" required min={5} max={43200} value={minutes} onChange={(event) => setMinutes(Number(event.target.value))} /></label>}
    </div>
    <p className="dialog-copy">New orders pause for {minutes} minutes and reopen automatically. Existing orders are never cancelled.</p>
    {error && <p className="form-error">{error}</p>}
    <button className="btn btn-primary full large" disabled={busy || !reason.trim() || !Number.isInteger(minutes) || minutes < 5}><CalendarOff size={16} /> {busy ? "Pausing…" : "Pause new orders"}</button>
  </form>;
}

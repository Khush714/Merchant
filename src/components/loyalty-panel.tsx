"use client";
import { useEffect, useState, type FormEvent } from "react";
import { Gift, Info, Sparkles } from "lucide-react";
import { api } from "@/components/dialogs";
import type { LoyaltyProgram } from "@/lib/loyalty-core";
import { money, type LoyaltyMerchantView } from "@/lib/types";

const PAIRED_MESSAGE = "Rewards are managed by Savour Marketplace for connected kitchens. This panel is read-only because no local points are issued for paired orders.";

function rupees(paise: number): number {
  return Math.round(paise / 100);
}

/** Merchant rewards settings, embedded in the existing Offers page. */
export function LoyaltyPanel({ businessId, canWrite, paired, reloadKey = 0 }: {
  businessId: string;
  canWrite: boolean;
  paired: boolean;
  reloadKey?: number;
}) {
  const [view, setView] = useState<LoyaltyMerchantView | null>(null);
  const [draft, setDraft] = useState<LoyaltyProgram | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void api<LoyaltyMerchantView>("/api/merchant/loyalty")
      .then((data) => { if (!cancelled) { setView(data); setDraft(data.program); setError(""); } })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : "Could not load rewards settings."); });
    return () => { cancelled = true; };
  }, [businessId, reloadKey]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || busy || !canWrite) return;
    setBusy(true); setError("");
    try {
      const data = await api<{ program: LoyaltyProgram }>("/api/merchant/loyalty", {
        method: "PATCH", body: JSON.stringify(draft),
      });
      setDraft(data.program);
      setView((current) => current ? { ...current, program: data.program } : current);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save rewards settings.");
    } finally { setBusy(false); }
  }

  const disabled = paired || !canWrite || busy;
  const metrics = view?.metrics;
  return <section className="panel loyalty-panel">
    <div className="section-heading"><div><h3>Rewards</h3><p>Points earn on completed orders and redeem as a checkout discount. They are not cash and cannot be transferred.</p></div><span className="settings-icon"><Gift size={20} /></span></div>
    {(paired || error) && <div className="approval-banner"><Info size={18} /><span>{paired ? PAIRED_MESSAGE : error}</span></div>}
    {!view && !error && <p className="loyalty-loading">Loading rewards…</p>}
    {view && !paired && <>
      <div className="loyalty-metrics">
        <div><span>Members</span><strong>{metrics?.members ?? 0}</strong></div>
        <div><span>Points outstanding</span><strong>{metrics?.outstandingPoints ?? 0}</strong></div>
        <div><span>Estimated value</span><strong>{money(metrics?.estimatedValuePaise ?? 0)}</strong></div>
        <div><span>Issued · 30 days</span><strong>{metrics?.issued30d ?? 0}</strong></div>
        <div><span>Redeemed · 30 days</span><strong>{metrics?.redeemed30d ?? 0}</strong></div>
        <div><span>Redemption orders</span><strong>{metrics?.redemptionOrders30d ?? 0}</strong></div>
      </div>
      <p className="loyalty-note"><Sparkles size={14} /> Estimated value uses the current redemption rate; it is a reporting figure, not money owed.</p>
      <form className="loyalty-form" onSubmit={(event) => void save(event)}>
        <label className="loyalty-toggle"><input type="checkbox" checked={draft?.enabled ?? false} disabled={disabled} onChange={(event) => setDraft((current) => current ? { ...current, enabled: event.target.checked } : current)} /><span><strong>Enable rewards</strong><small>Customers use the same browser token as their order inbox. Losing browser data loses access to points.</small></span></label>
        {draft && <div className="loyalty-fields">
          <label>₹ spent per point<input type="number" min={1} max={10000} step={1} value={rupees(draft.earnPaisePerPoint)} disabled={disabled} onChange={(event) => setDraft({ ...draft, earnPaisePerPoint: Math.round(Number(event.target.value) * 100) })} /></label>
          <label>₹ value per point<input type="number" min={1} max={1000} step={1} value={rupees(draft.redeemPaisePerPoint)} disabled={disabled} onChange={(event) => setDraft({ ...draft, redeemPaisePerPoint: Math.round(Number(event.target.value) * 100) })} /></label>
          <label>Minimum points<input type="number" min={1} max={10000} step={1} value={draft.minRedeemPoints} disabled={disabled} onChange={(event) => setDraft({ ...draft, minRedeemPoints: Number(event.target.value) })} /></label>
          <label>Maximum discount (₹)<input type="number" min={1} max={10000} step={1} value={rupees(draft.maxRedeemPaise)} disabled={disabled} onChange={(event) => setDraft({ ...draft, maxRedeemPaise: Math.round(Number(event.target.value) * 100) })} /></label>
          <label>Maximum basket share (%)<input type="number" min={1} max={100} step={1} value={draft.maxRedeemPercent} disabled={disabled} onChange={(event) => setDraft({ ...draft, maxRedeemPercent: Number(event.target.value) })} /></label>
          <label>Maximum points per order<input type="number" min={1} max={10000} step={1} value={draft.maxEarnPerOrder} disabled={disabled} onChange={(event) => setDraft({ ...draft, maxEarnPerOrder: Number(event.target.value) })} /></label>
          <label>Daily points cap<input type="number" min={1} max={100000} step={1} value={draft.dailyEarnCap} disabled={disabled} onChange={(event) => setDraft({ ...draft, dailyEarnCap: Number(event.target.value) })} /></label>
        </div>}
        {canWrite && !paired && <div className="loyalty-actions"><button className="btn btn-primary" disabled={busy || !draft}>{busy ? "Saving…" : "Save rewards settings"}</button></div>}
      </form>
    </>}
  </section>;
}

"use client";
import { useEffect, useState } from "react";
import { Gift, Info, Sparkles } from "lucide-react";
import { api } from "@/components/dialogs";
import { calculateEarnedPoints, planRedemption } from "@/lib/loyalty-core";
import { money, type LoyaltyCustomerView } from "@/lib/types";

const KIND_LABEL: Record<string, string> = {
  earn: "Earned", redeem: "Used", earn_reversal: "Reversed", adjustment: "Adjusted",
};

/** Browser-scoped rewards selector for the bundled storefront checkout. */
export function LoyaltyCard({ businessId, token, postOfferPaise, disabled, refreshKey = 0, onPointsChange }: {
  businessId: string;
  token: string;
  /** Basket value after any offer discount; loyalty is applied to this amount. */
  postOfferPaise: number;
  disabled?: boolean;
  refreshKey?: number;
  onPointsChange: (points: number) => void;
}) {
  const [view, setView] = useState<LoyaltyCustomerView | null>(null);
  const [usePoints, setUsePoints] = useState(false);
  const [points, setPoints] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void api<LoyaltyCustomerView>(`/api/marketplace/loyalty?businessId=${encodeURIComponent(businessId)}&token=${encodeURIComponent(token)}`)
      .then((data) => {
        if (cancelled) return;
        setView(data); setError(""); setUsePoints(false); setPoints(data.balance); onPointsChange(0);
      })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : "Could not load your rewards."); });
    return () => { cancelled = true; };
  }, [businessId, token, refreshKey, onPointsChange]);

  const program = view?.program;
  const eligible = Boolean(view?.available && program?.enabled && view.balance >= program.minRedeemPoints);
  const requested = usePoints && eligible ? Math.min(Math.max(0, points), view!.balance) : 0;
  const plan = view?.available && program?.enabled
    ? planRedemption(program, view.balance, requested, postOfferPaise)
    : { points: 0, discountPaise: 0 };
  const finalPaise = Math.max(0, postOfferPaise - plan.discountPaise);
  const earnEstimate = program ? calculateEarnedPoints(program, finalPaise) : 0;

  useEffect(() => {
    onPointsChange(plan.points);
  }, [plan.points, onPointsChange]);

  if (!token) return <div className="loyalty-card"><Info size={15} /><span>Rewards need browser storage. Enable it to earn and use points.</span></div>;
  if (!view || !program) return error
    ? <div className="loyalty-card loyalty-error"><Info size={15} /><span>{error}</span></div>
    : <div className="loyalty-card loyalty-loading">Checking rewards…</div>;
  if (!view.available) return <div className="loyalty-card"><Info size={15} /><span>{view.notice || "Rewards aren’t available for this kitchen."}</span></div>;
  if (!program.enabled && view.ledger.length === 0) return <div className="loyalty-card"><Gift size={15} /><span>Rewards aren’t enabled at this kitchen yet.</span></div>;

  return <div className="loyalty-card">
    <div className="loyalty-card-head"><span><Sparkles size={15} /> Rewards</span><strong>{view.balance} pts</strong></div>
    <p className="loyalty-balance">About {money(view.estimatedValuePaise)} in discounts available on future orders.</p>
    {eligible ? <>
      <label className="loyalty-use"><input type="checkbox" checked={usePoints} disabled={disabled} onChange={(event) => { setUsePoints(event.target.checked); if (!event.target.checked) setPoints(view.balance); }} /><span>Use points on this order</span></label>
      {usePoints && <>
        <label className="loyalty-points-input">Points to use<input type="number" min={program.minRedeemPoints} max={view.balance} step={1} value={points} disabled={disabled} onChange={(event) => setPoints(Number(event.target.value))} /></label>
        {requested < program.minRedeemPoints && <p className="loyalty-hint">Use at least {program.minRedeemPoints} points.</p>}
        {plan.discountPaise > 0 && <p className="loyalty-preview" role="status"><strong>{money(plan.discountPaise)}</strong> off {plan.points} points · final total <strong>{money(finalPaise)}</strong></p>}
      </>}
    </> : <p className="loyalty-hint">Earn points on completed orders to unlock discounts.</p>}
    <p className="loyalty-earn">You’ll earn about {earnEstimate} points when this order is completed.</p>
    {view.ledger.length > 0 && <div className="loyalty-ledger">{view.ledger.slice(0, 3).map((row) => <div key={row.id}><span>{KIND_LABEL[row.kind] ?? row.kind}</span><strong>{row.points > 0 ? "+" : ""}{row.points}</strong></div>)}</div>}
    <p className="loyalty-fineprint">Preview only — the server recalculates at checkout. Points have no cash value and are tied to this browser.</p>
  </div>;
}

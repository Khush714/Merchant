"use client";
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Clock, Download, FileText, Lock, ShieldCheck } from "lucide-react";
import { api } from "@/components/dialogs";

type AgreementStatus = "unsigned" | "reviewed" | "signed" | "activated";

type AgreementView = {
  id: string;
  businessId: string;
  status: AgreementStatus;
  ownerName: string;
  restaurantName: string;
  tradingName: string;
  businessAddress: string;
  pan: string;
  gstin: string;
  fssaiNumber: string;
  email: string;
  mobile: string;
  bankAccountHolder: string;
  bankAccountNumber: string;
  ifsc: string;
  commissionRateBps: number;
  subscriptionFeePaise: number;
  settlementCycle: string;
  settlementMethod: string;
  deliveryModel: string;
  agreementContentHash: string;
  hasSignedPdf: boolean;
  signedPdfHash: string;
  esignReference: string;
  signedAt: string | null;
  activatedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Values prefilled from the restaurant's existing business / compliance / user records. */
type AgreementPrefill = {
  ownerName: string;
  restaurantName: string;
  tradingName: string;
  businessAddress: string;
  pan: string;
  gstin: string;
  fssaiNumber: string;
  email: string;
  mobile: string;
  bankAccountHolder: string;
  bankAccountNumber: string;
  ifsc: string;
  commissionRatePercent: string;
  subscriptionFeePaise: string;
  settlementCycle: string;
  settlementMethod: string;
  deliveryModel: string;
  effectiveDate: string;
};

type AgreementEventView = {
  id: number;
  event: string;
  actorUserId: string | null;
  actorEmailHash: string | null;
  ipHash: string | null;
  userAgentHash: string | null;
  reason: string;
  metadata: Record<string, unknown>;
  createdAt: string;
};

type Step = "details" | "review" | "sign" | "activate" | "done";

const STEP_LABELS: Record<Step, string> = {
  details: "1. Restaurant details",
  review: "2. Review agreement",
  sign: "3. Digitally sign",
  activate: "4. Activate account",
  done: "Completed",
};

const SETTLEMENT_CYCLES = ["Daily", "T+1", "T+2", "Weekly", "Other"];
const SETTLEMENT_METHODS = ["Verified bank account", "Approved payment-provider arrangement"];
const DELIVERY_MODELS = ["Restaurant-managed", "Independent provider", "Other"];

const emptyForm = {
  ownerName: "",
  restaurantName: "",
  tradingName: "",
  businessAddress: "",
  pan: "",
  gstin: "",
  fssaiNumber: "",
  email: "",
  mobile: "",
  bankAccountHolder: "",
  bankAccountNumber: "",
  ifsc: "",
  commissionRatePercent: "0",
  subscriptionFeePaise: "0",
  settlementCycle: "",
  settlementMethod: "",
  deliveryModel: "",
  effectiveDate: "",
};

function statusLabel(status: AgreementStatus) {
  const labels: Record<AgreementStatus, string> = {
    unsigned: "Unsigned",
    reviewed: "Reviewed",
    signed: "Signed",
    activated: "Activated",
  };
  return labels[status];
}

function stepForStatus(status: AgreementStatus | null): Step {
  switch (status) {
    case null: return "details";
    case "unsigned": return "review";
    case "reviewed": return "sign";
    case "signed": return "activate";
    case "activated": return "done";
  }
}

export function AgreementFlow({
  business,
  role,
  demo,
  onToast,
  onChanged,
}: {
  business: { id: string; name: string };
  role: string;
  demo: boolean;
  onToast: (message: string) => void;
  onChanged: () => void;
}) {
  const writable = !demo && role === "owner";
  const [agreement, setAgreement] = useState<AgreementView | null>(null);
  const [events, setEvents] = useState<AgreementEventView[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const data = await api<{ agreement: AgreementView | null; events: AgreementEventView[]; prefill: AgreementPrefill }>("/api/merchant/agreement");
      setAgreement(data.agreement ?? null);
      setEvents(data.events ?? []);
      setStepLocal(data.agreement ? stepForStatus(data.agreement.status) : "details");

      // Prefill from the existing agreement record when one exists, otherwise
      // autofill from the restaurant's existing business / compliance records.
      const source: AgreementPrefill = data.agreement
        ? {
            ownerName: data.agreement.ownerName,
            restaurantName: data.agreement.restaurantName,
            tradingName: data.agreement.tradingName,
            businessAddress: data.agreement.businessAddress,
            pan: data.agreement.pan,
            gstin: data.agreement.gstin,
            fssaiNumber: data.agreement.fssaiNumber,
            email: data.agreement.email,
            mobile: data.agreement.mobile,
            bankAccountHolder: data.agreement.bankAccountHolder,
            bankAccountNumber: data.agreement.bankAccountNumber,
            ifsc: data.agreement.ifsc,
            commissionRatePercent: String(data.agreement.commissionRateBps / 100),
            subscriptionFeePaise: String(data.agreement.subscriptionFeePaise),
            settlementCycle: data.agreement.settlementCycle,
            settlementMethod: data.agreement.settlementMethod,
            deliveryModel: data.agreement.deliveryModel,
            effectiveDate: data.agreement.createdAt.slice(0, 10),
          }
        : data.prefill;

      prefetchForm(source);
      setError("");
    } catch (cause) {
      setLoadFailed(true);
      setError(cause instanceof Error ? cause.message : "Could not load the agreement.");
    } finally {
      setLoading(false);
    }
  }, []);

  const [step, setStepLocal] = useState<Step>("details");

  const prefetchForm = (source: AgreementPrefill) => {
    setForm({
      ownerName: source.ownerName,
      restaurantName: source.restaurantName,
      tradingName: source.tradingName,
      businessAddress: source.businessAddress,
      pan: source.pan,
      gstin: source.gstin,
      fssaiNumber: source.fssaiNumber,
      email: source.email,
      mobile: source.mobile,
      bankAccountHolder: source.bankAccountHolder,
      bankAccountNumber: source.bankAccountNumber,
      ifsc: source.ifsc,
      commissionRatePercent: source.commissionRatePercent,
      subscriptionFeePaise: source.subscriptionFeePaise,
      settlementCycle: source.settlementCycle,
      settlementMethod: source.settlementMethod,
      deliveryModel: source.deliveryModel,
      effectiveDate: source.effectiveDate,
    });
  }

  useEffect(() => {
    if (demo) return;
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [demo, load]);

  const setField = (key: string, value: string) => setForm((prev) => ({ ...prev, [key]: value }));

  async function postAction(path: string, nextStep: Step, success: string, requireStatus?: AgreementStatus) {
    setBusy(path); setError(""); setMessage("");
    try {
      if (requireStatus && agreement?.status !== requireStatus) {
        throw new Error(`Agreement must be ${requireStatus} before this step.`);
      }
      const updated = await api<{ agreement: AgreementView }>(path, { method: "POST", body: JSON.stringify({ reason: "" }) });
      setAgreement(updated.agreement);
      setStepLocal(nextStep);
      setMessage(success);
      onToast(success); onChanged();
      void load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not complete this step.");
    } finally { setBusy(""); }
  }

  async function generateAgreement() {
    setBusy("generate"); setError(""); setMessage("");
    try {
      const mobileDigits = form.mobile.replace(/\s/g, "");
      if (!form.ownerName) throw new Error("Owner name is required.");
      if (!form.restaurantName) throw new Error("Restaurant name is required.");
      if (!form.businessAddress) throw new Error("Business address is required.");
      if (mobileDigits.length !== 10) throw new Error("Enter a valid 10-digit mobile number.");
      if (form.pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(form.pan.toUpperCase())) throw new Error("Enter a valid PAN.");
      if (form.gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(form.gstin.toUpperCase())) {
        throw new Error("Enter a valid GSTIN.");
      }
      if (form.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(form.ifsc.toUpperCase())) throw new Error("Enter a valid IFSC.");
      const commission = Number(form.commissionRatePercent || 0);
      if (!Number.isFinite(commission) || commission < 0 || commission > 100) throw new Error("Commission must be 0-100 percent.");

      const updated = await api<{ agreement: AgreementView; pdf: { fileName: string; hash: string; sizeBytes: number } }>("/api/merchant/agreement", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          pan: form.pan.toUpperCase(),
          gstin: form.gstin.toUpperCase(),
          ifsc: form.ifsc.toUpperCase(),
          mobile: mobileDigits,
          commissionRatePercent: commission,
          subscriptionFeePaise: Math.round(Number(form.subscriptionFeePaise || 0)),
          effectiveDate: form.effectiveDate || new Date().toISOString().slice(0, 10),
        }),
      });
      setAgreement(updated.agreement);
      setStepLocal("review");
      setMessage("Agreement generated. Review it, then sign.");
      onToast("Agreement generated."); onChanged();
      void load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not generate the agreement.");
    } finally { setBusy(""); }
  }

  const currentStep = agreement ? stepForStatus(agreement.status) : step;
  const isOwner = writable;

  return (
    <section className="panel settings-panel">
      <div className="section-heading">
        <div>
          <h3>Restaurant Partner Agreement</h3>
          <p>Electronic execution under the IT Act, 2000 (§10A, §5). The contracting party is the actual restaurant owner/entity — not an unregistered company.</p>
        </div>
        <span className="settings-icon"><ShieldCheck size={19} /></span>
      </div>

      {!writable && <div className="info-box"><Lock size={14} /> Only the outlet owner can generate, sign or activate the agreement. Managers can view the status and audit trail.</div>}

      {error && <div className="approval-banner"><span>{error}</span><button onClick={() => void load()}>Retry</button></div>}
      {message && <p className="settings-message" role="status">{message}</p>}

      {/* Progress */}
      <div className="form-grid" style={{ display: "flex", gap: "8px" }}>
        {["details", "review", "sign", "activate", "done"].map((s, i) => {
          const done = ["details", "review", "sign", "activate", "done"].indexOf(currentStep) > i;
          const active = currentStep === s;
          return (
            <div key={s} className={`agreement-step${done ? " done" : ""}${active ? " active" : ""}`}>
              <span>{i + 1}</span>{STEP_LABELS[s as Step]}
            </div>
          );
        })}
      </div>

      {demo ? (
        <div className="empty-state"><span><ShieldCheck size={25} /></span><strong>Demo workspace</strong><p>Generate and sign the agreement for a real signed-in outlet.</p></div>
      ) : currentStep === "details" ? (
        <form className="form-stack" onSubmit={(e) => { e.preventDefault(); void generateAgreement(); }}>
          <div className="form-grid">
            <label>Owner / authorised signatory<input required value={form.ownerName} onChange={(e) => setField("ownerName", e.target.value)} disabled={!writable} /></label>
            <label>Restaurant legal name<input required value={form.restaurantName} onChange={(e) => setField("restaurantName", e.target.value)} disabled={!writable} /></label>
            <label>Trading name<input value={form.tradingName} onChange={(e) => setField("tradingName", e.target.value)} disabled={!writable} /></label>
            <label>Restaurant address<input required value={form.businessAddress} onChange={(e) => setField("businessAddress", e.target.value)} disabled={!writable} /></label>
          </div>
          <div className="form-grid">
            <label>PAN<input value={form.pan} onChange={(e) => setField("pan", e.target.value.toUpperCase())} placeholder="ATPPB1234K" disabled={!writable} /></label>
            <label>GSTIN<input value={form.gstin} onChange={(e) => setField("gstin", e.target.value.toUpperCase())} placeholder="27AAPFU0939F1ZV" disabled={!writable} /></label>
            <label>FSSAI no.<input value={form.fssaiNumber} onChange={(e) => setField("fssaiNumber", e.target.value)} placeholder="14 digits" disabled={!writable} /></label>
            <label>Email<input required type="email" value={form.email} onChange={(e) => setField("email", e.target.value)} disabled={!writable} /></label>
          </div>
          <div className="form-grid">
            <label>Mobile<input required inputMode="numeric" value={form.mobile} onChange={(e) => setField("mobile", e.target.value)} placeholder="9876543210" disabled={!writable} /></label>
            <label>Bank account holder<input required value={form.bankAccountHolder} onChange={(e) => setField("bankAccountHolder", e.target.value)} disabled={!writable} /></label>
            <label>Bank account number<input required inputMode="numeric" value={form.bankAccountNumber} onChange={(e) => setField("bankAccountNumber", e.target.value)} disabled={!writable} /></label>
            <label>IFSC<input required value={form.ifsc} onChange={(e) => setField("ifsc", e.target.value.toUpperCase())} placeholder="HDFC0001234" disabled={!writable} /></label>
          </div>
          <div className="form-grid">
            <label>Commission rate (%)<input type="number" min="0" max="100" value={form.commissionRatePercent} onChange={(e) => setField("commissionRatePercent", e.target.value)} disabled={!writable} /></label>
            <label>Subscription fee (paise)<input type="number" min="0" value={form.subscriptionFeePaise} onChange={(e) => setField("subscriptionFeePaise", e.target.value)} disabled={!writable} /></label>
            <label>Settlement cycle<select value={form.settlementCycle} onChange={(e) => setField("settlementCycle", e.target.value)} disabled={!writable}><option value="">Select cycle</option>{SETTLEMENT_CYCLES.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
            <label>Settlement method<select value={form.settlementMethod} onChange={(e) => setField("settlementMethod", e.target.value)} disabled={!writable}><option value="">Select method</option>{SETTLEMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
            <label>Delivery model<select value={form.deliveryModel} onChange={(e) => setField("deliveryModel", e.target.value)} disabled={!writable}><option value="">Select model</option>{DELIVERY_MODELS.map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
          </div>
          <button className="btn btn-primary" disabled={busy === "generate" || !writable || loading || loadFailed} onClick={(e) => { e.preventDefault(); void generateAgreement(); }}>
            {busy === "generate" ? "Generating…" : "Generate agreement PDF"}
          </button>
          <div className="info-box">Commission is 0% initially. Any future rate needs a separately accepted addendum. Gujarat stamp duty still applies and is not auto-computed.</div>
        </form>
      ) : null}

      {agreement && currentStep !== "details" && (
        <>
          <div className="form-grid" style={{ marginTop: "16px", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "10px" }}>
            <div><label style={{ display: "block", fontSize: "0.75rem", color: "#6b7280", marginBottom: "4px" }}>Status</label><span className={`approval-tag${agreement.status === "activated" || agreement.status === "signed" ? " done" : ""}`}>{statusLabel(agreement.status)}</span></div>
            <div><label style={{ display: "block", fontSize: "0.75rem", color: "#6b7280", marginBottom: "4px" }}>Version</label><span>1.0</span></div>
            <div><label style={{ display: "block", fontSize: "0.75rem", color: "#6b7280", marginBottom: "4px" }}>Content hash</label><span className="block muted">{agreement.agreementContentHash.slice(0, 16)}…</span></div>
            {agreement.signedAt && <div><label style={{ display: "block", fontSize: "0.75rem", color: "#6b7280", marginBottom: "4px" }}>Signed at</label><span className="block muted">{new Date(agreement.signedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</span></div>}
            {agreement.activatedAt && <div><label style={{ display: "block", fontSize: "0.75rem", color: "#6b7280", marginBottom: "4px" }}>Activated at</label><span className="block muted">{new Date(agreement.activatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</span></div>}
            {agreement.esignReference && <div><label style={{ display: "block", fontSize: "0.75rem", color: "#6b7280", marginBottom: "4px" }}>eSign reference</label><span className="block muted">{agreement.esignReference}</span></div>}
          </div>

          <div style={{ marginTop: "12px", display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
            <a className="btn btn-outline" href="/api/merchant/agreement/pdf" download>
              <Download size={14} /> Download agreement PDF
            </a>
            <span className="block muted" style={{ fontSize: "0.85rem" }}>Signed PDF hash: {agreement.signedPdfHash.slice(0, 12)}… (audit anchor)</span>
          </div>

          {/* Step actions */}
          {currentStep === "review" && writable && (
            <button className="btn btn-primary" disabled={busy === "review"} onClick={() => postAction("/api/merchant/agreement/review", "sign", "Agreement marked as reviewed.", "unsigned")}>
              {busy === "review" ? "Recording…" : "I have reviewed the agreement"}
            </button>
          )}
          {currentStep === "sign" && writable && (
            <button className="btn btn-primary" disabled={busy === "sign"} onClick={() => postAction("/api/merchant/agreement/sign", "activate", "Agreement signed electronically.", "reviewed")}>
              {busy === "sign" ? "Signing…" : "I agree — Digitally sign"}
            </button>
          )}
          {currentStep === "activate" && writable && (
            <button className="btn btn-primary" disabled={busy === "activate"} onClick={() => postAction("/api/merchant/agreement/activate", "done", "Merchant account activated.", "signed")}>
              {busy === "activate" ? "Activating…" : "Activate merchant account"}
            </button>
          )}
          {currentStep === "done" && (
            <div className="info-box"><CheckCircle2 size={14} /> Agreement executed and merchant account activated. Menu and ordering are now unlocked.</div>
          )}

          {!writable && currentStep !== "done" && (
            <div className="info-box">An owner must complete the remaining step(s) before orders can be accepted.</div>
          )}

          {/* Audit trail */}
          <div style={{ marginTop: "20px", borderTop: "1px solid #e5e7eb", paddingTop: "12px" }}>
            <div className="section-heading"><div><h3>Audit trail (e-sign evidence)</h3><p>Append-only record of generated → reviewed → signed → activated with actor, IP hash and user-agent hash.</p></div><span className="settings-icon"><FileText size={17} /></span></div>
            {events.length ? (
              <div className="staff-list">
                {events.map((ev) => (
                  <div className="staff-row" key={ev.id}>
                    <div className="staff-identity"><Clock size={15} /><div>
                      <strong>{ev.event}</strong><span className="block muted">{ev.reason}</span>
                      <span className="block muted">{new Date(ev.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</span>
                    </div></div>
                    <span className="block muted" style={{ fontSize: "0.75rem" }}>ip …{ev.ipHash?.slice(-6)} ua …{ev.userAgentHash?.slice(-6)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-state" style={{ padding: "8px 0" }}><span><FileText size={20} /></span><strong>No events yet</strong></div>
            )}
          </div>

          <div className="info-box">
            <strong>Legal basis:</strong> IT Act 2000 §10A (electronic contracts are valid) and §5 (electronic signatures are valid if reliable).
            Consent is recorded with timestamp, IP and user agent, and the signed PDF is hashed and stored as the audit trail — evidence of consent.
            Gujarat stamp duty still applies and is not auto-computed by the platform.
          </div>
        </>
      )}
    </section>
  );
}

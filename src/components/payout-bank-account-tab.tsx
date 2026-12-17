"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Banknote, Info, RefreshCw, ShieldCheck, Wallet } from "lucide-react";
import { api } from "@/components/dialogs";
import { can, type AppRole } from "@/lib/roles";
import { money, type CompliancePayoutView } from "@/lib/types";

type BankAccountTabProps = {
  role: AppRole;
  demo: boolean;
  onRefresh: () => void;
  notify: (message: string) => void;
};

const METHOD_LABELS: Record<string, string> = {
  upi: "UPI ID",
  bank: "Bank account",
};

const STATUS_TONE: Record<string, string> = {
  verified: "bg-green-100 text-green-800",
  configured: "bg-blue-100 text-blue-800",
  pending: "bg-amber-100 text-amber-800",
  action_required: "bg-red-100 text-red-800",
  not_configured: "bg-gray-100 text-gray-700",
};

export function PayoutBankAccountTab({ role, demo, onRefresh, notify }: BankAccountTabProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [payout, setPayout] = useState<CompliancePayoutView | null>(null);
  const [editing, setEditing] = useState(false);
  const [method, setMethod] = useState<"upi" | "bank">("bank");
  const [upiId, setUpiId] = useState("");
  const [accountHolder, setAccountHolder] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [ifsc, setIfsc] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const canWrite = !demo && can(role, "compliance.write");
  const canRead = !demo && can(role, "compliance.read");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await api<{ payout: CompliancePayoutView }>("/api/merchant/compliance/payout");
      setPayout(data.payout);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load payout details.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      const body = method === "upi"
        ? { method: "upi", upiId: upiId.trim() }
        : { method: "bank", accountHolderName: accountHolder.trim(), accountNumber: accountNumber.trim(), ifsc: ifsc.trim().toUpperCase() };
      const data = await api<{ payout: CompliancePayoutView }>("/api/merchant/compliance/payout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setPayout(data.payout);
      setEditing(false);
      notify("Payout details sent to Marketplace for verification. Raw account numbers are never stored in this app.");
      void onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update payout details.");
    } finally {
      setSaving(false);
    }
  };

  if (demo) {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Bank account & payout method</h3><p>Where your payouts are sent.</p></div>
          <span className="settings-icon"><Wallet size={20} /></span>
        </div>
        <div className="info-box">Connect your outlet to Savour Marketplace to manage your payout account.</div>
      </section>
    );
  }

  if (!canRead) {
    return (
      <section className="panel item-report">
        <div className="section-heading">
          <div><h3>Bank account & payout method</h3><p>Where your payouts are sent.</p></div>
          <span className="settings-icon"><Wallet size={20} /></span>
        </div>
        <div className="info-box">Your role does not allow viewing payout account details.</div>
      </section>
    );
  }

  const status = payout?.status ?? "not_configured";
  const methodLabel = payout?.methodLabel || (method === "upi" ? "UPI ID" : "Bank account");
  const reference = payout?.reference ?? "";

  return (
    <section className="panel item-report">
      <div className="section-heading">
        <div><h3>Bank account & payout method</h3><p>Payouts are sent to the account verified in Savour Marketplace. Raw account details are never stored in this app.</p></div>
        <span className="settings-icon"><Wallet size={20} /></span>
      </div>

      <div className="finance-actions" style={{ marginBottom: 12 }}>
        <button onClick={() => { setLoading(true); void load(); }} disabled={refreshing || loading} className="btn btn-outline">
          {refreshing || loading ? "Refreshing…" : <><RefreshCw size={14} /> Refresh</>}
        </button>
      </div>

      {error && <div className="approval-banner" style={{ marginBottom: 12 }}><Info size={18} /> {error}</div>}

      <div className="finance-table" style={{ gridTemplateColumns: "140px 1fr", marginBottom: 16 }}>
        <div className="finance-table-head" style={{ display: "grid", gridTemplateColumns: "140px 1fr" }}>
          <span>Field</span>
          <span>Value</span>
        </div>
        <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "140px 1fr" }}>
          <span>Payout method</span>
          <strong>{METHOD_LABELS[methodLabel.toLowerCase()] ?? methodLabel}</strong>
        </div>
        <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "140px 1fr" }}>
          <span>Account reference</span>
          <strong>{reference || "—"}</strong>
        </div>
        <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "140px 1fr" }}>
          <span>Verification status</span>
          <span className={`px-2 py-1 rounded text-xs font-medium ${STATUS_TONE[status] ?? ""}`}>{status.replaceAll("_", " ")}</span>
        </div>
        <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "140px 1fr" }}>
          <span>Authoritative source</span>
          <strong>{payout?.authoritative ? "Marketplace" : "Local mirror"}</strong>
        </div>
        {payout?.syncedAt && (
          <div className="finance-table-row" style={{ display: "grid", gridTemplateColumns: "140px 1fr" }}>
            <span>Last synced</span>
            <strong>{new Date(payout.syncedAt).toLocaleString("en-IN")}</strong>
          </div>
        )}
      </div>

      <div className="info-box" style={{ marginBottom: 16 }}>
        <ShieldCheck size={16} />
        <div>
          <strong>Where payout details live</strong>
          <span>
            Your full bank account number, IFSC and UPI ID are managed in Savour Marketplace.
            This app only shows the masked reference and verification status synced from Marketplace.
            To change your payout account, use the form below and the request will be forwarded to Marketplace.
          </span>
        </div>
      </div>

      {canWrite ? (
        <>
          {!editing && (
            <button
              onClick={() => { setEditing(true); setError(""); }}
              className="btn btn-primary"
            >
              <Banknote size={16} /> {payout?.status === "not_configured" ? "Set up payout account" : "Change payout account"}
            </button>
          )}
          {editing && (
            <form onSubmit={submit} className="finance-form" style={{ marginTop: 12 }}>
              <label>
                <span>Payout method</span>
                <select value={method} onChange={(e) => { setMethod(e.target.value as "upi" | "bank"); setError(""); }} disabled={saving}>
                  <option value="bank">Bank account</option>
                  <option value="upi">UPI ID</option>
                </select>
              </label>
              {method === "upi" && (
                <label>
                  <span>UPI ID</span>
                  <input required value={upiId} onChange={(e) => { setUpiId(e.target.value); setError(""); }} placeholder="name@upi" />
                </label>
              )}
              {method === "bank" && (
                <>
                  <label>
                    <span>Account holder name</span>
                    <input required value={accountHolder} onChange={(e) => { setAccountHolder(e.target.value); setError(""); }} placeholder="As per bank records" />
                  </label>
                  <label>
                    <span>Account number</span>
                    <input required type="text" value={accountNumber} onChange={(e) => { setAccountNumber(e.target.value); setError(""); }} placeholder="9 to 18 digits" />
                  </label>
                  <label>
                    <span>IFSC code</span>
                    <input required value={ifsc} onChange={(e) => { setIfsc(e.target.value.toUpperCase()); setError(""); }} placeholder="HDFC0001234" />
                  </label>
                </>
              )}
              {error && <p className="form-error">{error}</p>}
              <div className="modal-actions" style={{ marginTop: 10 }}>
                <button type="button" onClick={() => { setEditing(false); setError(""); }} className="btn btn-outline">Cancel</button>
                <button type="submit" disabled={saving} className="btn btn-primary">
                  {saving ? "Sending…" : "Send to Marketplace"}
                </button>
              </div>
            </form>
          )}
        </>
      ) : (
        <button
          onClick={() => setEditing(true)}
          disabled={!canWrite}
          className="btn btn-outline"
        >
          {canWrite ? "Set up payout account" : "Request payout account setup"}
        </button>
      )}

      {!canWrite && (
        <div className="info-box" style={{ marginTop: 14 }}>
          <Info size={16} />
          <div>
            <strong>Owner-only action</strong>
            <span>Only the business owner can add or change the payout account. Ask your account owner to update it in Business settings.</span>
          </div>
        </div>
      )}
    </section>
  );
}

"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ReceiptText, RefreshCw } from "lucide-react";
import { api } from "@/components/dialogs";
import {
  DEFAULT_GST_SETTINGS,
  GST_RATE_BPS,
  GSTIN_PATTERN,
  HSN_SAC_PATTERN,
  gstSettingsPayload,
  gstStateCodeFromGstin,
  normalizeGstSettings,
} from "@/lib/gst-settings";
import type { GstRateBps, GstSettings } from "@/lib/types";

type GstSettingsResponse = { linked: boolean; settings: GstSettings | null };
const SAMPLE_SETTINGS: GstSettings = {
  gstRegistered: true,
  gstin: "24AAAAA0000A1Z5",
  gstStateCode: "24",
  gstRateBps: 500,
  gstInclusive: false,
  hsnSacCode: "996331",
};

export function GstSettingsPanel({ demo }: { demo: boolean }) {
  const [settings, setSettings] = useState<GstSettings>(demo ? SAMPLE_SETTINGS : DEFAULT_GST_SETTINGS);
  const [linked, setLinked] = useState(demo);
  const [loaded, setLoaded] = useState(demo);
  const [loading, setLoading] = useState(!demo);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    if (demo) return;
    try {
      const data = await api<GstSettingsResponse>("/api/merchant/business/gst", { fresh: true, noPersist: true });
      setLinked(data.linked);
      setSettings(data.settings ?? DEFAULT_GST_SETTINGS);
      setLoaded(true);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load GST settings.");
    } finally {
      setLoading(false);
    }
  }, [demo]);

  // The request resolves before any remote state is written to the form.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const onLinkChange = () => { setLoading(true); setLoaded(false); setMessage(""); void refresh(); };
    window.addEventListener("savour-marketplace-link-changed", onLinkChange);
    return () => window.removeEventListener("savour-marketplace-link-changed", onLinkChange);
  }, [refresh]);

  function update<K extends keyof GstSettings>(key: K, value: GstSettings[K]) {
    setSettings((current) => ({ ...current, [key]: value }));
    setMessage("");
    setError("");
  }

  function reload() {
    setLoading(true);
    setMessage("");
    void refresh();
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const normalized = normalizeGstSettings(settings);
      if (demo) {
        setSettings(normalized);
        setMessage("Sample GST settings updated. Sign in to save real settings to Marketplace.");
        return;
      }
      const data = await api<GstSettingsResponse>("/api/merchant/business/gst", {
        method: "PATCH",
        body: JSON.stringify(gstSettingsPayload(normalized)),
      });
      if (!data.settings) throw new Error("Marketplace did not return the saved GST settings.");
      setLinked(data.linked);
      setSettings(data.settings);
      setLoaded(true);
      setMessage("GST settings saved to Marketplace.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save GST settings.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel settings-panel gst-settings">
    <div className="section-heading">
      <div><h3>GST settings</h3><p>Configure the tax details used by your connected Marketplace listing.</p></div>
      <span className="settings-icon"><ReceiptText size={19} /></span>
    </div>
    {demo && <div className="info-box">Sample settings only. Changes are temporary and are not sent to Marketplace.</div>}
    {loading && !loaded ? <p className="dialog-copy">Loading GST settings…</p>
      : !loaded && error ? <><p className="form-error" role="alert">{error}</p><button type="button" className="btn btn-outline" onClick={reload}><RefreshCw size={15} /> Try again</button></>
      : !linked ? <><div className="info-box">Connect this outlet in <strong>Marketplace connection</strong> above before managing its GST settings.</div><button type="button" className="btn btn-outline" onClick={reload} disabled={loading}><RefreshCw size={15} /> {loading ? "Checking…" : "Check connection"}</button></>
      : <form className="gst-form" onSubmit={save}>
        <div className="gst-registration-row">
          <div><strong>GST registered</strong><p>Turn this on when this outlet is registered for GST.</p></div>
          <button type="button" className={`switch ${settings.gstRegistered ? "on" : ""}`} role="switch" aria-checked={settings.gstRegistered} aria-label="GST registered" disabled={busy} onClick={() => update("gstRegistered", !settings.gstRegistered)}><span /></button>
        </div>
        {settings.gstRegistered ? <>
          <div className="form-grid">
            <label>GSTIN
              <input required minLength={15} maxLength={15} pattern={GSTIN_PATTERN.source} autoCapitalize="characters" autoComplete="off" spellCheck={false} value={settings.gstin} placeholder="24AAAAA0000A1Z5" disabled={busy} onChange={(event) => update("gstin", event.target.value.replace(/[\s-]/g, "").toUpperCase())} />
            </label>
            <label>GST state code
              <input className="gst-state-code" value={gstStateCodeFromGstin(settings.gstin)} placeholder="Auto-derived" readOnly aria-readonly="true" aria-describedby="gst-state-help" />
              <small id="gst-state-help">Derived automatically from the first two GSTIN digits.</small>
            </label>
          </div>
          <div className="form-grid">
            <label>GST rate
              <select value={settings.gstRateBps} disabled={busy} onChange={(event) => update("gstRateBps", Number(event.target.value) as GstRateBps)}>
                {GST_RATE_BPS.map((rate) => <option key={rate} value={rate}>{rate / 100}%</option>)}
              </select>
            </label>
            <label>HSN / SAC code
              <input required inputMode="numeric" pattern={HSN_SAC_PATTERN.source} maxLength={8} value={settings.hsnSacCode} placeholder="996331" disabled={busy} onChange={(event) => update("hsnSacCode", event.target.value.replace(/\D/g, ""))} />
            </label>
          </div>
          <fieldset className="gst-price-mode" disabled={busy}>
            <legend>Menu price tax treatment</legend>
            <div className="gst-choice-grid">
              <label className={`gst-choice ${!settings.gstInclusive ? "selected" : ""}`}>
                <input type="radio" name="gstInclusive" checked={!settings.gstInclusive} onChange={() => update("gstInclusive", false)} />
                <span><strong>Exclusive</strong><small>GST is added to menu prices.</small></span>
              </label>
              <label className={`gst-choice ${settings.gstInclusive ? "selected" : ""}`}>
                <input type="radio" name="gstInclusive" checked={settings.gstInclusive} onChange={() => update("gstInclusive", true)} />
                <span><strong>Inclusive</strong><small>Menu prices already include GST.</small></span>
              </label>
            </div>
          </fieldset>
        </> : <div className="info-box">GST is off. Saving clears the registered tax details, and Marketplace applies no GST to new orders.</div>}
        <p className="gst-settings-note">Changes apply to new orders only; past orders and invoices stay unchanged. GSTIN validation checks format only, not government registration.</p>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Saving GST settings…" : "Save GST settings"}</button>
      </form>}
    {loaded && error && <p className="form-error" role="alert">{error}</p>}
    {message && <p className="settings-message" role="status">{message}</p>}
  </section>;
}

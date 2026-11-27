"use client";
import { useState, type FormEvent } from "react";
import { AlertTriangle, Check, Download, FileText, Upload } from "lucide-react";
import { ApiRequestError, api, Modal } from "@/components/dialogs";
import {
  MENU_IMPORT_CONFIRM_PHRASE,
  menuImportTemplate,
  type MenuImportApplyResponse,
  type MenuImportIssue,
  type MenuImportPreview,
} from "@/lib/menu-import-core";
import { money } from "@/lib/types";

function displayValue(field: string, value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.length ? value.join(", ") : "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (field === "pricePaise" || field === "price" || field === "priceCents") return money(Number(value));
  return String(value);
}

export function MenuImportModal({ onClose, onApplied }: { onClose: () => void; onApplied: (result: MenuImportApplyResponse) => void }) {
  const [file, setFile] = useState<File | null>(null), [preview, setPreview] = useState<MenuImportPreview | null>(null);
  const [issues, setIssues] = useState<MenuImportIssue[]>([]), [error, setError] = useState(""), [confirm, setConfirm] = useState(""), [busy, setBusy] = useState(false);

  function downloadTemplate() {
    const url = URL.createObjectURL(new Blob([menuImportTemplate()], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "savour-menu-import-template.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function runPreview(event: FormEvent) {
    event.preventDefault();
    if (!file) { setError("Choose the CSV file first."); return; }
    setBusy(true); setError(""); setIssues([]); setPreview(null);
    try {
      const form = new FormData();
      form.append("file", file);
      setPreview(await api<MenuImportPreview>("/api/merchant/menu/import/preview", { method: "POST", body: form }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read that CSV.");
      if (err instanceof ApiRequestError && Array.isArray(err.payload.issues)) setIssues(err.payload.issues as MenuImportIssue[]);
    } finally { setBusy(false); }
  }

  const canReplace = !!preview && !busy && confirm.trim().toUpperCase() === MENU_IMPORT_CONFIRM_PHRASE;

  async function apply(event: FormEvent) {
    event.preventDefault();
    if (!preview || !canReplace) return;
    setBusy(true); setError("");
    try {
      const result = await api<MenuImportApplyResponse>("/api/merchant/menu/import", {
        method: "POST",
        body: JSON.stringify({ importId: preview.importId, confirmPhrase: MENU_IMPORT_CONFIRM_PHRASE }),
      });
      onApplied(result);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not replace the menu."); }
    finally { setBusy(false); }
  }

  const counts = preview ? [
    { label: "New items", value: preview.summary.items.create, tone: "green" },
    { label: "Items updated", value: preview.summary.items.update, tone: "blue" },
    { label: "Items archived", value: preview.summary.items.archive, tone: "red" },
    { label: "Unchanged", value: preview.summary.items.unchanged, tone: "grey" },
  ] : [];

  return (
    <Modal title="Import full menu" subtitle="One CSV becomes the complete live menu for this outlet." onClose={onClose} wide className="menu-import-modal">
      <div className={`menu-import${preview ? " menu-import-preview" : ""}`}>
        <div className="info-box import-warning"><AlertTriangle size={16} /><span><strong>This is a full replacement.</strong> Items missing from the file will be archived, not deleted. Existing orders and their prices stay untouched.</span></div>

        {!preview ? <form className="form-stack" onSubmit={runPreview}>
          <label className="import-file-drop">
            <input type="file" accept=".csv,text/csv" required onChange={(event) => { setFile(event.target.files?.[0] ?? null); setError(""); setIssues([]); }} />
            <FileText size={26} />
            <strong>{file ? file.name : "Choose a CSV file"}</strong>
            <span>UTF-8 CSV with a header row. Up to 5 MB, 5,000 items.</span>
          </label>
          <div className="import-help">
            <strong>Use a stable externalId for every row.</strong>
            <p>New ids create items, changed rows update every field, and missing items are archived. Modifier groups and options can be included in the same file. Paired outlets apply through Marketplace.</p>
          </div>
          {issues.length > 0 && <div className="menu-import-issues"><strong>Fix {issues.length} problem{issues.length === 1 ? "" : "s"}:</strong><ul>{issues.slice(0, 25).map((item, index) => <li key={`${item.code}-${index}`}>{item.row ? `Row ${item.row}: ` : ""}{item.message} <small>{item.code}</small></li>)}{issues.length > 25 && <li>…and {issues.length - 25} more.</li>}</ul></div>}
          {error && <p className="form-error">{error}</p>}
          <div className="modal-actions"><button type="button" className="btn btn-outline" onClick={downloadTemplate}><Download size={16} /> Download template</button><button className="btn btn-primary" disabled={busy || !file}>{busy ? "Checking…" : "Preview changes"} <Upload size={16} /></button></div>
        </form> : <>
          <div className="menu-import-summary">{counts.map((item) => <div className={`menu-import-stat ${item.tone}`} key={item.label}><strong>{item.value}</strong><span>{item.label}</span></div>)}</div>
          <div className="menu-import-meta"><span>Preview ID <code>{preview.importId.slice(0, 8)}</code></span><span>Expected revision {preview.expectedRevision}</span><span>{preview.source === "marketplace" ? "Marketplace is authoritative" : "Saved locally"}</span></div>
          {preview.warnings.length > 0 && <div className="menu-import-warnings"><AlertTriangle size={15} /><div>{preview.warnings.map((warning) => <p key={warning}>{warning}</p>)}</div></div>}
          <div className="menu-import-changes"><div className="menu-import-changes-head"><strong>Planned changes</strong><span>{preview.changes.length} rows</span></div>{preview.changes.length ? <div className="menu-import-change-list">{preview.changes.slice(0, 60).map((change, index) => <div className="menu-import-change" key={`${change.recordType}-${change.externalId}-${index}`}><span className={`import-action ${change.action}`}>{change.action}</span><div><strong>{change.name}</strong><small>{change.recordType === "item" ? "Item" : change.recordType === "modifierGroup" ? "Variant group" : "Option"} · {change.externalId}</small>{change.fields.length > 0 && <p>{change.fields.map((field) => <span key={field}>{field}: <b>{displayValue(field, change.before[field])}</b> → <b>{displayValue(field, change.after[field])}</b></span>)}</p>}</div></div>)}{preview.changes.length > 60 && <p className="import-more">Only the first 60 changes are shown.</p>}</div> : <p className="import-more">Nothing to change — this file already matches the live menu.</p>}</div>
          <form className="form-stack import-confirm" onSubmit={apply}>
            <label>Type <strong>{MENU_IMPORT_CONFIRM_PHRASE}</strong> to confirm the replacement<input value={confirm} onChange={(event) => setConfirm(event.target.value.toUpperCase())} placeholder={MENU_IMPORT_CONFIRM_PHRASE} autoComplete="off" /></label>
            {error && <p className="form-error">{error}</p>}
            <div className="modal-actions"><button type="button" className="btn btn-outline" onClick={() => { setPreview(null); setConfirm(""); setError(""); setIssues([]); }}>Back to file</button><button className="btn btn-primary" disabled={!canReplace}>{busy ? "Replacing menu…" : "Replace menu"} <Check size={16} /></button></div>
          </form>
        </>}
      </div>
    </Modal>
  );
}

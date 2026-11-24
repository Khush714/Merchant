"use client";

import { useEffect } from "react";
import { logError } from "@/lib/telemetry";

function report(error: unknown, digest: string, requestId: string) {
  logError("ui.global_error", error, { ...(requestId ? { requestId } : {}), ...(digest ? { digest } : {}) });
  const detail = error instanceof Error ? error : new Error(String(error));
  void fetch("/api/client-errors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "global",
      name: detail.name,
      message: detail.message.slice(0, 300),
      path: window.location.pathname,
      digest,
      ...(requestId ? { requestId } : {}),
    }),
    keepalive: true,
  }).catch(() => undefined);
}

// This replaces the root layout, so it owns its document and styles instead of using globals.css.
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error && "digest" in error ? String((error as Error & { digest?: string }).digest ?? "") : "";
  const requestId = error instanceof Error && "requestId" in error ? String((error as Error & { requestId?: string }).requestId ?? "") : "";
  const reference = requestId || digest;
  useEffect(() => {
    report(error, digest, requestId);
  }, [error, digest, requestId]);

  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "grid", placeItems: "center", background: "#f7f8f6", color: "#25312f", fontFamily: "Arial, sans-serif" }}>
        <title>Something went wrong | Savour Partner</title>
        <main role="alert" style={{ maxWidth: 420, padding: 28, textAlign: "center" }}>
          <h1 style={{ fontSize: 20, marginBottom: 10 }}>Savour Partner is unavailable</h1>
          <p style={{ fontSize: 13, lineHeight: 1.6, color: "#8a9591", marginBottom: 20 }}>
            An unexpected error stopped this page from loading. Your data is safe; please try again.
          </p>
          <button type="button" onClick={retry} style={{ border: 0, borderRadius: 7, background: "#d95850", color: "#fff", padding: "11px 20px", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
            Try again
          </button>
          {reference ? <p style={{ fontSize: 11, lineHeight: 1.6, color: "#8a9591", marginTop: 16 }}>Reference: {reference}</p> : null}
        </main>
      </body>
    </html>
  );
}

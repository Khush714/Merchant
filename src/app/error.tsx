"use client";

import { useEffect } from "react";
import { Info } from "lucide-react";
import { logError } from "@/lib/telemetry";

function report(error: unknown, digest: string, requestId: string) {
  const path = window.location.pathname;
  logError("ui.route_error", error, { path, ...(requestId ? { requestId } : {}), ...(digest ? { digest } : {}) });
  const detail = error instanceof Error ? error : new Error(String(error));
  void fetch("/api/client-errors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "route",
      name: detail.name,
      message: detail.message.slice(0, 300),
      path,
      digest,
      ...(requestId ? { requestId } : {}),
    }),
    keepalive: true,
  }).catch(() => undefined);
}

export default function ErrorBoundary({ error, retry }: { error: unknown; retry: () => void }) {
  // The digest on server errors matches this entry in the server logs.
  const digest = error instanceof Error && "digest" in error ? String((error as Error & { digest?: string }).digest ?? "") : "";
  const requestId = error instanceof Error && "requestId" in error ? String((error as Error & { requestId?: string }).requestId ?? "") : "";
  const reference = requestId || digest;
  useEffect(() => {
    report(error, digest, requestId);
  }, [error, digest, requestId]);

  return (
    <main className="content-wrap">
      <div className="empty-state" role="alert">
        <span><Info size={25} /></span>
        <strong>We couldn’t load this page.</strong>
        <p>Your data is safe. Try again, or reload the page if the problem continues.</p>
        <button className="btn btn-primary" onClick={retry}>Try again</button>
        {reference && <small className="small-text">Reference: {reference}</small>}
      </div>
    </main>
  );
}

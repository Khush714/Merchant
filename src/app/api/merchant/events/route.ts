import type { NextRequest } from "next/server";
import { MARKETPLACE_LINK_INVALID } from "@/lib/marketplace-link-status";
import { ApiError, fail, rateLimit, requireBusiness } from "@/lib/server";
import { encodeSseComment, encodeSseEvent } from "@/lib/sse";
import { signalChanged, type WorkspaceSyncVersion } from "@/lib/sync-version";
import { getMarketplaceLink } from "@/lib/marketplace-bridge";
import {
  readWorkspaceSignal, SIGNAL_CHECK_MS, STREAM_HEARTBEAT_MS, STREAM_WINDOW_MS,
} from "@/lib/workspace-signal";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
/** The stream closes itself before this; the browser reconnects immediately. */
export const maxDuration = 60;

const EMPTY_SIGNAL: WorkspaceSyncVersion = { orders: "", feedback: "" };

/**
 * Live change signal for the open workspace.
 *
 * One connection replaces the browser's fixed-interval poll: the server compares
 * the shared signal and only pushes a frame when it actually changes. The
 * connection is bounded so it never outlives the platform's function budget;
 * the client reconnects and receives the current version again.
 */
export async function GET(request: NextRequest) {
  try {
    await rateLimit(request, "events-connect", 120);
    const { business } = await requireBusiness("orders.read");
    const paired = Boolean(await getMarketplaceLink(business.id));

    // A failed first read must not stop the stream: the loop keeps retrying and
    // the browser still gets its connection (and the reconnect path).
    let initial: WorkspaceSyncVersion | null = null;
    try { initial = await readWorkspaceSignal(business.id, paired); } catch { /* Retried inside the loop. */ }

    const encoder = new TextEncoder();
    const deadline = Date.now() + STREAM_WINDOW_MS;
    let open = true;
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;

    const close = () => {
      if (!open) return;
      open = false;
      try { controller?.close(); } catch { /* The client may already be gone. */ }
    };
    const send = (chunk: string) => {
      if (!open) return;
      try { controller?.enqueue(encoder.encode(chunk)); } catch { close(); }
    };
    const wait = (ms: number) => new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const done = () => {
        clearTimeout(timer);
        request.signal.removeEventListener("abort", done);
        resolve();
      };
      timer = setTimeout(done, ms);
      request.signal.addEventListener("abort", done, { once: true });
    });

    const stream = new ReadableStream<Uint8Array>({
      start(next) {
        controller = next;
        let last = initial;
        let heartbeatAt = Date.now();
        request.signal.addEventListener("abort", close, { once: true });

        void (async () => {
          try {
            // Always announce readiness so a client with no baseline loads once
            // even while the upstream signal is temporarily unavailable.
            send(encodeSseEvent("ready", last ?? EMPTY_SIGNAL));
            while (open && Date.now() < deadline) {
              await wait(SIGNAL_CHECK_MS);
              if (!open) break;
              if (Date.now() - heartbeatAt >= STREAM_HEARTBEAT_MS) {
                send(encodeSseComment("keep-alive"));
                heartbeatAt = Date.now();
              }
              let nextVersion: WorkspaceSyncVersion | null = null;
              try {
                nextVersion = await readWorkspaceSignal(business.id, paired);
              } catch (error) {
                if (error instanceof ApiError && error.code === MARKETPLACE_LINK_INVALID) {
                  send(encodeSseEvent("error", { code: MARKETPLACE_LINK_INVALID, message: error.message }));
                  break;
                }
                // Transient upstream/DB failure: keep the connection and retry.
              }
              if (nextVersion && signalChanged(last, nextVersion)) {
                last = nextVersion;
                send(encodeSseEvent("version", nextVersion));
              }
            }
          } finally {
            request.signal.removeEventListener("abort", close);
            close();
          }
        })();
      },
      cancel() { close(); },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) { return fail(error, request); }
}

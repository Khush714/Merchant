"use client";
/**
 * Keeps the visible order list and overview fresh from one live connection.
 *
 * The server owns change detection: it compares a shared per-business version
 * and pushes a frame only when something moved, so this loop has no fixed
 * sampling interval and no per-refresh request chain. One `/workspace` request
 * carries the overview and the visible order page together.
 */
import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { Api401Error, AUTH_EXPIRED_EVENT, api } from "@/components/dialogs";
import { HIDDEN_RETRY_MS, MAX_SIGNAL_RETRY_MS, playAlert } from "@/components/merchant-app/helpers";
import { MARKETPLACE_LINK_INVALID } from "@/lib/marketplace-link-status";
import { orderParams, orderQueryKey, type CachedOrders, type OrderQuery } from "@/lib/order-query";
import { parseSseBuffer } from "@/lib/sse";
import type { Business, Order, Overview } from "@/lib/types";

type ChangeVersion = { orders: string; feedback: string };
type ReviewCounts = { reviewCount: number; pendingReplies: number };
type WorkspaceResponse = { business: Business; overview: Overview; orders: Order[]; hasMore: boolean; page?: number };

type OrderSyncOptions = {
  demo: boolean;
  businessId: string | undefined;
  soundEnabled: boolean;
  online: boolean;
  linkInvalid: boolean;
  lastNewCount: MutableRefObject<number | null>;
  lastNewId: MutableRefObject<string | null>;
  versionRef: MutableRefObject<ChangeVersion | null>;
  reviewCountsRef: MutableRefObject<ReviewCounts | null>;
  orderQueryRef: MutableRefObject<OrderQuery>;
  orderCacheRef: MutableRefObject<Map<string, CachedOrders>>;
  loadOrdersRef: MutableRefObject<((force?: boolean) => void) | null>;
  setBusiness: Dispatch<SetStateAction<Business | null>>;
  setFeedbackRefreshKey: Dispatch<SetStateAction<number>>;
  setHasMore: Dispatch<SetStateAction<boolean>>;
  setLinkInvalid: Dispatch<SetStateAction<boolean>>;
  setOrders: Dispatch<SetStateAction<Order[]>>;
  setOverview: Dispatch<SetStateAction<Overview>>;
  setSyncError: Dispatch<SetStateAction<string>>;
  setToast: Dispatch<SetStateAction<string>>;
};

function isChangeVersion(value: unknown): value is ChangeVersion {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ChangeVersion>;
  return typeof candidate.orders === "string" && typeof candidate.feedback === "string";
}

export function useOrderSync({
  demo, businessId, soundEnabled, online, linkInvalid,
  lastNewCount, lastNewId, versionRef, reviewCountsRef, orderQueryRef, orderCacheRef, loadOrdersRef,
  setBusiness, setFeedbackRefreshKey, setHasMore, setLinkInvalid, setOrders, setOverview, setSyncError, setToast,
}: OrderSyncOptions) {
  // Connectivity changes restart the loop; loaders still read navigator.onLine
  // directly so their in-flight guard always sees the current browser state.
  void online;

  useEffect(() => {
    if (demo || !businessId || linkInvalid) return;
    let stopped = false, failures = 0, loadFailures = 0, forceNext = true, pendingForce = false, prefetched = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let loadRetryTimer: ReturnType<typeof setTimeout> | undefined;
    let stream: AbortController | null = null;
    let inFlight: AbortController | null = null;
    let inFlightKey = "";

    /** A failed workspace read must retry even while the pushed version is quiet. */
    const scheduleLoadRetry = (delay: number) => {
      if (stopped) return;
      clearTimeout(loadRetryTimer);
      loadRetryTimer = setTimeout(() => { if (!stopped) loadNow(); }, delay);
    };

    // Only the query on screen writes to visible state. Every other result warms
    // the cache, so the first click on another tab is a zero-request render.
    const writeOrders = (key: string, result: CachedOrders) => {
      orderCacheRef.current.set(key, result);
      if (orderQueryKey(orderQueryRef.current) === key) {
        setOrders(result.orders);
        setHasMore(result.hasMore);
      }
    };

    const prefetchFilters = async () => {
      for (const status of ["active", "new", "preparing", "ready"]) {
        if (stopped) return;
        const query: OrderQuery = { status, page: 1, search: "", from: "", to: "" };
        const key = orderQueryKey(query);
        if (orderCacheRef.current.has(key)) continue;
        try {
          const data = await api<{ orders: Order[]; hasMore: boolean }>(`/api/merchant/orders?${orderParams(query)}`);
          if (!stopped) orderCacheRef.current.set(key, data);
        } catch { /* Best effort: opening the tab revalidates it directly. */ }
      }
    };

    const loadNow = (force = false) => {
      if (stopped || !navigator.onLine || document.hidden) { pendingForce = true; return; }
      const query = orderQueryRef.current;
      const key = orderQueryKey(query);
      if (inFlight && inFlightKey === key && !force) { pendingForce = true; return; }
      if (inFlight) inFlight.abort();
      const controller = new AbortController();
      inFlight = controller;
      inFlightKey = key;
      api<WorkspaceResponse>(`/api/merchant/workspace?${orderParams(query)}`, { signal: controller.signal })
        .then((data) => {
          if (stopped) return;
          const newCount = data.overview.counts.new;
          if (lastNewCount.current !== null && (newCount > lastNewCount.current || (newCount === lastNewCount.current && newCount > 0 && lastNewId.current && data.overview.latestNewOrderId && lastNewId.current !== data.overview.latestNewOrderId))) {
            setToast("A new order needs your attention.");
            if (soundEnabled) playAlert();
            if ("Notification" in window && Notification.permission === "granted") { try { new Notification("New order on Savour", { body: "Open your workspace to review it." }); } catch { /* Notifications may be unavailable in this browser. */ } }
          }
          const nextFeedback = data.overview.feedback;
          if (nextFeedback) {
            const counts = { reviewCount: nextFeedback.reviewCount, pendingReplies: nextFeedback.pendingReplies };
            const previousCounts = reviewCountsRef.current;
            if (!previousCounts || previousCounts.reviewCount !== counts.reviewCount || previousCounts.pendingReplies !== counts.pendingReplies) setFeedbackRefreshKey((n) => n + 1);
            reviewCountsRef.current = counts;
          }
          lastNewCount.current = newCount; lastNewId.current = data.overview.latestNewOrderId || null;
          setBusiness((current) => current && current.id === data.business.id && (!current.updatedAt || (data.business.updatedAt && new Date(data.business.updatedAt).getTime() >= new Date(current.updatedAt).getTime())) ? data.business : current);
          setOverview(data.overview);
          writeOrders(key, { orders: data.orders, hasMore: data.hasMore });
          setSyncError(""); failures = 0; loadFailures = 0;
          clearTimeout(loadRetryTimer);
          if (!prefetched) { prefetched = true; void prefetchFilters(); }
        })
        .catch((error) => {
          if (stopped || controller.signal.aborted) return;
          if (error instanceof Api401Error) {
            if (error.code === MARKETPLACE_LINK_INVALID) setLinkInvalid(true);
            if (!error.sessionExpired) setSyncError(error.message);
            return;
          }
          loadFailures++; forceNext = true; setSyncError("Couldn’t sync the latest data. We’ll retry automatically.");
          scheduleLoadRetry(Math.min(1000 * 2 ** Math.min(loadFailures - 1, 4), 15_000));
        })
        .finally(() => {
          if (inFlight !== controller) return;
          inFlight = null;
          if (pendingForce && !stopped) { pendingForce = false; loadNow(); }
        });
    };
    loadOrdersRef.current = loadNow;

    /** Applies a pushed version; identical versions are a no-op. */
    const applySignal = (next: ChangeVersion) => {
      const previous = versionRef.current;
      const changed = !previous || previous.orders !== next.orders || previous.feedback !== next.feedback;
      versionRef.current = next;
      if (changed || forceNext || pendingForce) {
        forceNext = false; pendingForce = false;
        loadNow();
      }
    };

    const scheduleReconnect = (delay: number) => {
      if (stopped) return;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => { void connect(); }, delay);
    };

    const connect = async () => {
      if (stopped) return;
      if (!navigator.onLine) { scheduleReconnect(HIDDEN_RETRY_MS); return; }
      const controller = new AbortController();
      stream = controller;
      let clean = false;
      try {
        const response = await fetch("/api/merchant/events", {
          signal: controller.signal,
          cache: "no-store",
          headers: { Accept: "text/event-stream" },
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({} as Record<string, unknown>));
          if (response.status === 401) {
            const sessionExpired = response.headers.get("x-savour-auth-required") === "1";
            if (sessionExpired && typeof window !== "undefined") window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
            throw new Api401Error(String(data.error ?? "Please sign in to continue."), sessionExpired, typeof data.code === "string" ? data.code : undefined);
          }
          throw new Error(String(data.error ?? "Couldn’t start live updates."));
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error("Live updates are unavailable in this browser.");
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (stopped) { void reader.cancel().catch(() => {}); return; }
          if (done) { clean = true; break; }
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSseBuffer(buffer);
          buffer = parsed.rest;
          for (const frame of parsed.frames) {
            if (frame.event === "error") {
              let payload: { code?: unknown; message?: unknown } = {};
              try { payload = JSON.parse(frame.data) as typeof payload; } catch { /* Treated as a generic stop below. */ }
              if (payload.code === MARKETPLACE_LINK_INVALID) { stopped = true; setLinkInvalid(true); return; }
              throw new Error(typeof payload.message === "string" ? payload.message : "Live updates stopped.");
            }
            if (frame.event !== "ready" && frame.event !== "version") continue;
            let signal: unknown;
            try { signal = JSON.parse(frame.data); } catch { continue; }
            if (!isChangeVersion(signal)) continue;
            const meaningful = signal.orders !== "" || signal.feedback !== "";
            failures = 0;
            setSyncError("");
            if (frame.event === "ready") {
              // The server may announce readiness before an upstream signal is
              // available; still load once so the workspace is never blank.
              if (!meaningful) { if (forceNext || pendingForce) { forceNext = false; pendingForce = false; loadNow(); } continue; }
              applySignal(signal);
            } else if (meaningful) {
              applySignal(signal);
            }
          }
        }
      } catch (error) {
        if (stopped || controller.signal.aborted) return;
        if (error instanceof Api401Error) {
          if (error.code === MARKETPLACE_LINK_INVALID) setLinkInvalid(true);
          if (!error.sessionExpired) setSyncError(error.message);
          return; // An expired session or revoked link won't recover by reconnecting.
        }
        failures++;
        setSyncError("Couldn’t sync the latest data. We’ll retry automatically.");
      } finally {
        if (stream === controller) stream = null;
      }
      if (stopped) return;
      // A clean end just means the stream window elapsed; reconnect at once.
      scheduleReconnect(clean ? 0 : Math.min(500 * 2 ** failures, MAX_SIGNAL_RETRY_MS));
    };

    // Coming back to the tab, regaining the network, or reconnecting a listing
    // must not wait for the next interval — reconnect and refresh on the next frame.
    const refreshNow = () => {
      if (stopped) return;
      forceNext = true;
      clearTimeout(reconnectTimer);
      clearTimeout(loadRetryTimer);
      if (stream) { stream.abort(); stream = null; }
      if (inFlight) { inFlight.abort(); inFlight = null; }
      void connect();
    };
    const onVisibility = () => { if (!document.hidden) refreshNow(); };
    const onOffline = () => { forceNext = true; };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", refreshNow);
    window.addEventListener("online", refreshNow);
    window.addEventListener("offline", onOffline);
    window.addEventListener("savour-marketplace-link-changed", refreshNow);
    void connect();
    return () => {
      stopped = true; clearTimeout(reconnectTimer); clearTimeout(loadRetryTimer);
      if (stream) stream.abort();
      if (inFlight) inFlight.abort();
      loadOrdersRef.current = null;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", refreshNow);
      window.removeEventListener("online", refreshNow);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("savour-marketplace-link-changed", refreshNow);
    };
  }, [demo, businessId, soundEnabled, online, linkInvalid, lastNewCount, lastNewId, versionRef, reviewCountsRef, orderQueryRef, orderCacheRef, loadOrdersRef, setBusiness, setFeedbackRefreshKey, setHasMore, setLinkInvalid, setOrders, setOverview, setSyncError, setToast]);
}

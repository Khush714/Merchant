"use client";
/**
 * Polls Marketplace’s cheap change signal and keeps the visible order list and
 * overview fresh. Extracted from the workspace shell so the component can focus
 * on rendering and event handlers.
 */
import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { Api401Error, api } from "@/components/dialogs";
import { HIDDEN_RETRY_MS, MAX_SIGNAL_RETRY_MS, playAlert, SIGNAL_INTERVAL_MS } from "@/components/merchant-app/helpers";
import { MARKETPLACE_LINK_INVALID } from "@/lib/marketplace-link-status";
import { orderParams, orderQueryKey, type CachedOrders, type OrderQuery } from "@/lib/order-query";
import type { Business, Order, Overview } from "@/lib/types";

type ChangeVersion = { orders: string; feedback: string };
type ReviewCounts = { reviewCount: number; pendingReplies: number };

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
    let stopped = false, failures = 0, checking = false, forceNext = true, pendingForce = false, prefetched = false;
    let timer: ReturnType<typeof setTimeout>;
    let inFlight: AbortController | null = null;
    let inFlightKey = "";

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
      for (const status of ["all", "new", "accepted", "preparing", "ready", "out_for_delivery", "completed", "feedback", "cancelled"]) {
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
      Promise.all([
        api<{ business: Business; overview: Overview }>("/api/merchant/overview", { signal: controller.signal }),
        api<{ orders: Order[]; hasMore: boolean }>(`/api/merchant/orders?${orderParams(query)}`, { signal: controller.signal }),
      ]).then(([overviewData, orderData]) => {
        if (stopped) return;
        const newCount = overviewData.overview.counts.new;
        if (lastNewCount.current !== null && (newCount > lastNewCount.current || (newCount === lastNewCount.current && newCount > 0 && lastNewId.current && overviewData.overview.latestNewOrderId && lastNewId.current !== overviewData.overview.latestNewOrderId))) {
          setToast("A new order needs your attention.");
          if (soundEnabled) playAlert();
          if ("Notification" in window && Notification.permission === "granted") { try { new Notification("New order on Savour", { body: "Open your workspace to review it." }); } catch { /* Notifications may be unavailable in this browser. */ } }
        }
        const nextFeedback = overviewData.overview.feedback;
        if (nextFeedback) {
          const counts = { reviewCount: nextFeedback.reviewCount, pendingReplies: nextFeedback.pendingReplies };
          const previousCounts = reviewCountsRef.current;
          if (!previousCounts || previousCounts.reviewCount !== counts.reviewCount || previousCounts.pendingReplies !== counts.pendingReplies) setFeedbackRefreshKey((n) => n + 1);
          reviewCountsRef.current = counts;
        }
        lastNewCount.current = newCount; lastNewId.current = overviewData.overview.latestNewOrderId || null;
        setBusiness((current) => current && current.id === overviewData.business.id && (!current.updatedAt || (overviewData.business.updatedAt && new Date(overviewData.business.updatedAt).getTime() >= new Date(current.updatedAt).getTime())) ? overviewData.business : current);
        setOverview(overviewData.overview);
        writeOrders(key, { orders: orderData.orders, hasMore: orderData.hasMore });
        setSyncError(""); failures = 0;
        if (!prefetched) { prefetched = true; void prefetchFilters(); }
      }).catch((error) => {
        if (stopped || controller.signal.aborted) return;
        if (error instanceof Api401Error) {
          if (error.code === MARKETPLACE_LINK_INVALID) setLinkInvalid(true);
          if (!error.sessionExpired) setSyncError(error.message);
          return;
        }
        failures++; forceNext = true; setSyncError("Couldn’t sync the latest data. We’ll retry automatically.");
      }).finally(() => {
        if (inFlight !== controller) return;
        inFlight = null;
        if (pendingForce && !stopped) { pendingForce = false; loadNow(); }
      });
    };
    loadOrdersRef.current = loadNow;

    const check = async () => {
      if (stopped) return;
      if (checking) { pendingForce = true; return; }
      if (!navigator.onLine || document.hidden) { timer = setTimeout(check, HIDDEN_RETRY_MS); return; }
      checking = true;
      let stopPolling = false;
      try {
        const signal = await api<{ ok: true; orders: string; feedback: string }>("/api/merchant/changes");
        if (stopped) return;
        const previous = versionRef.current;
        const changed = !previous || previous.orders !== signal.orders || previous.feedback !== signal.feedback;
        versionRef.current = { orders: signal.orders, feedback: signal.feedback };
        const shouldLoad = changed || forceNext || pendingForce;
        forceNext = false; pendingForce = false;
        if (shouldLoad) loadNow();
      } catch (error) {
        if (stopped) return;
        if (error instanceof Api401Error) {
          if (error.code === MARKETPLACE_LINK_INVALID) setLinkInvalid(true);
          if (!error.sessionExpired) setSyncError(error.message);
          stopPolling = true;
        } else {
          failures++; setSyncError("Couldn’t sync the latest data. We’ll retry automatically.");
        }
      } finally { checking = false; }
      if (!stopped && !stopPolling) timer = setTimeout(check, Math.min(SIGNAL_INTERVAL_MS * 2 ** failures, MAX_SIGNAL_RETRY_MS));
    };

    // Coming back to the tab, regaining the network, or reconnecting a listing
    // must not wait for the next interval — refresh on the next frame.
    const refreshNow = () => {
      if (stopped) return;
      forceNext = true;
      clearTimeout(timer);
      if (inFlight) { inFlight.abort(); inFlight = null; }
      void check();
    };
    const onVisibility = () => { if (!document.hidden) refreshNow(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", refreshNow);
    window.addEventListener("savour-marketplace-link-changed", refreshNow);
    void check();
    return () => {
      stopped = true; clearTimeout(timer);
      if (inFlight) inFlight.abort();
      loadOrdersRef.current = null;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", refreshNow);
      window.removeEventListener("savour-marketplace-link-changed", refreshNow);
    };
  }, [demo, businessId, soundEnabled, online, linkInvalid, lastNewCount, lastNewId, versionRef, reviewCountsRef, orderQueryRef, orderCacheRef, loadOrdersRef, setBusiness, setFeedbackRefreshKey, setHasMore, setLinkInvalid, setOrders, setOverview, setSyncError, setToast]);
}

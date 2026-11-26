/**
 * Pure display/formatting helpers for the merchant workspace.
 * Browser-only effects stay in their callers so these functions remain easy to reason about.
 */
import { localItemAnalytics } from "@/lib/item-analytics-core";
import { normalizeRevenueRange, type RevenueRange } from "@/lib/revenue";
import { indiaNow } from "@/lib/service-config";
import type { Business, ItemAnalytics, Order, RevenueSummary } from "@/lib/types";

export function initials(name: string) { return name.split(" ").filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "S"; }
export function operatingHoursLabel(business: Business | null | undefined) {
  if (!business) return "No schedule set";
  if (Array.isArray(business.weeklyHours) && business.weeklyHours.length === 7 && business.weeklyHours.some((entry) => entry.enabled)) {
    const today = business.weeklyHours.find((entry) => entry.day === indiaNow().day);
    return today?.enabled ? `${today.opensAt} – ${today.closesAt}` : "Closed today";
  }
  return business.hoursEnabled ? `${business.opensAt} – ${business.closesAt}` : "No schedule set";
}
export function playAlert() { try { const audio = new AudioContext(); const oscillator = audio.createOscillator(); const gain = audio.createGain(); oscillator.type = "sine"; oscillator.frequency.value = 740; gain.gain.setValueAtTime(0.08, audio.currentTime); gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35); oscillator.connect(gain); gain.connect(audio.destination); oscillator.start(); oscillator.stop(audio.currentTime + 0.35); oscillator.onended = () => { void audio.close(); }; } catch { /* Browser sound policies may block playback. */ } }
export function greeting() { const hour = new Date().getHours(); return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"; }
export function demoRevenue(orders: Order[], range: RevenueRange): RevenueSummary {
  const normalized = normalizeRevenueRange(range.from, range.to) ?? { from: null, to: null, fromDate: null, toExclusiveDate: null };
  const completed = orders.filter((order) => {
    if (order.status !== "completed") return false;
    const stamp = new Date(order.updatedAt).getTime();
    return (!normalized.fromDate || stamp >= normalized.fromDate.getTime())
      && (!normalized.toExclusiveDate || stamp < normalized.toExclusiveDate.getTime());
  });
  return {
    from: normalized.from,
    to: normalized.to,
    grossSales: completed.reduce((sum, order) => sum + order.total, 0),
    netPaid: 0,
    completedOrders: completed.length,
    paidSettlements: 0,
    currency: "INR",
  };
}
export function demoItemReport(orders: Order[], range: RevenueRange): ItemAnalytics {
  const bounds = normalizeRevenueRange(range.from, range.to) ?? { from: null, to: null, fromDate: null, toExclusiveDate: null };
  const rows = orders.filter((order) => order.status === "completed").flatMap((order) =>
    (order.items ?? []).map((item) => ({
      orderId: order.id,
      itemId: item.id || null,
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      at: order.updatedAt,
    })),
  );
  return localItemAnalytics(rows, bounds);
}
/** How often the open workspace checks Marketplace's cheap change signal. */
export const SIGNAL_INTERVAL_MS = 1500;
export const HIDDEN_RETRY_MS = 5000;
export const MAX_SIGNAL_RETRY_MS = 20000;

export function subscribeToNetwork(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}
export function getNetworkStatus() { return navigator.onLine; }

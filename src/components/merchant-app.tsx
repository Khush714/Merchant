"use client";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowDownRight, ArrowRight, ArrowUpRight, BadgePercent, Bell, BellRing, Bike, BookOpen, CalendarDays, Check, CheckCircle2, ChefHat, ChevronDown, ChevronLeft, ChevronRight, CircleDollarSign, Clock3, CreditCard, Download, ExternalLink, Headphones, HelpCircle, Home, Info, KeyRound, LayoutGrid, Link2, LogOut, Mail, MapPin, Menu as MenuIcon, MoreHorizontal, PackageCheck, Plus, Search, Settings2, ShieldCheck, ShoppingBag, Sparkles, Star, Store, Trash2, Upload, Users, UtensilsCrossed, WifiOff, X } from "lucide-react";
import { AccountModal, Api401Error, AUTH_EXPIRED_EVENT, api, DecisionModal, FulfilmentModal, MenuModal, ModifierGroupModal, Modal, OfferModal, PasswordModal, SetupModal, type ActionConfirmInput, type MenuInput, type ModifierGroupInput } from "@/components/dialogs";
import { MenuImportModal } from "@/components/menu-import-modal";
import { QuickPause } from "@/components/quick-pause";
import { BiDashboard } from "@/components/bi-dashboard";
import { PaymentCheckoutModal } from "@/components/payment-checkout";
import { BusinessSettings } from "@/components/business-settings";
import { FinanceTabs, type EarningsTab } from "@/components/finance-tabs";
import { ServiceSettings } from "@/components/service-settings";
import { buildAdvancedAnalytics } from "@/lib/analytics-core";
import { Compliance } from "@/components/compliance";
import { KotCard } from "@/components/kot-card";
import {
  allowedActions, defaultDelivery, expectedStatusForAction, newIdempotencyKey,
  nextDeliveryState, nextKitchenStatus, type DeliveryAction,
} from "@/lib/delivery-workflow.ts";
import { OrderCard, orderStatusLabel, timeAgo, type OrderAction } from "@/components/order-card";
import { RapidoHandoffModal } from "@/components/rapido-handoff";
import { demoBusiness, demoMenu, demoModifierGroups, demoOverview, makeDemoOffers, makeDemoOrders } from "@/lib/demo";
import { MARKETPLACE_LINK_INVALID } from "@/lib/marketplace-link-status";
import { localItemAnalytics } from "@/lib/item-analytics-core";
import { buildOrderQuery, matchesOrderStatus, orderParams, orderQueryKey, type CachedOrders, type OrderQuery } from "@/lib/order-query";
import { discountLabel, isOfferLive } from "@/lib/offers";
import { PAYMENT_STATE_LABEL } from "@/lib/payment-state";
import { normalizeRevenueRange, rangeForPreset, revenueRangeLabel, REVENUE_PRESETS, type RevenuePreset, type RevenueRange } from "@/lib/revenue";
import { closureState } from "@/lib/closure";
import { can, ROLE_DESCRIPTIONS, ROLE_LABELS, STAFF_ROLES, type AppRole, type Permission, type StaffRole } from "@/lib/roles";
import { indiaNow, isWithinBusinessHours } from "@/lib/service-config";
import { localReviewThemes } from "@/lib/review-themes";
import { money, type AdvancedAnalytics, type AuthResponse, type AuthUser, type Business, type BusinessOption, type FeedbackSummary, type ItemAnalytics, type MenuItem, type MenuModifierGroup, type Offer, type OfferInput, type Order, type OrderStatus, type Overview, type PaymentAttempt, type PaymentInbox, type Review, type ReviewInbox, type ReviewTheme, type RevenueSummary, type StaffMember } from "@/lib/types";

type Page = "home" | "orders" | "kot" | "service" | "menu" | "offers" | "reviews" | "staff" | "earnings" | "compliance" | "more";
type User = AuthUser;
type AuthData = AuthResponse;
type Filter = "active" | "all" | "new" | "accepted" | "preparing" | "ready" | "out_for_delivery" | "completed" | "cancelled" | "feedback";
const emptyOverview: Overview = { counts: { new: 0, accepted: 0, preparing: 0, ready: 0, out_for_delivery: 0, completed: 0, cancelled: 0, rejected: 0 }, todaySales: 0, todayOrders: 0, completedToday: 0, settlements: [], settlementSync: { linked: false, status: "idle", lastSyncedAt: null }, settlementTotals: { count: 0, gross: 0, fees: 0, refunds: 0, adjustments: 0, net: 0 }, feedback: { available: true, windowDays: 30, averageRating: null, reviewCount: 0, badOrders: 0, pendingReplies: 0 } };
const emptyFeedback: FeedbackSummary = { available: true, windowDays: 30, averageRating: null, reviewCount: 0, badOrders: 0, pendingReplies: 0 };
const overviewSignature = (value: Overview) => JSON.stringify([
  value.counts, value.todaySales, value.todayOrders, value.completedToday, value.settlements,
  value.settlementSync, value.settlementTotals, value.feedback, value.latestNewOrderId,
]);
const analyticsDailyColumns = ["Date", "Orders", "Completed", "Sales", "Discounts"];
const analyticsFulfilmentColumns = ["Method", "Orders", "Completed", "Sales"];
const analyticsPaymentColumns = ["Status", "Orders", "Completed", "Value"];
const analyticsOfferColumns = ["Code", "Redemptions", "Discount", "Sales"];
const analyticsDailyIcon = <CalendarDays size={20} />;
const analyticsFulfilmentIcon = <Store size={20} />;
const analyticsPaymentIcon = <CreditCard size={20} />;
const analyticsOfferIcon = <BadgePercent size={20} />;
const emptyAnalyticsRows: string[][] = [];
const dateLabelFormatter = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long" });
const navItems: { id: Page; label: string; icon: typeof Home; permission?: Permission }[] = [
  { id: "home", label: "Home", icon: Home },
  { id: "orders", label: "Orders", icon: ShoppingBag, permission: "orders.read" },
  { id: "kot", label: "KOT", icon: ChefHat, permission: "orders.read" },
  { id: "service", label: "Service", icon: MapPin, permission: "settings.write" },
  { id: "menu", label: "Menu", icon: BookOpen, permission: "menu.read" },
  { id: "offers", label: "Offers", icon: BadgePercent, permission: "offers.read" },
  { id: "reviews", label: "Reviews", icon: Star, permission: "feedback.write" },
  { id: "staff", label: "Staff", icon: Users, permission: "staff.write" },
  { id: "earnings", label: "Earnings", icon: CircleDollarSign, permission: "settlements.read" },
  { id: "compliance", label: "Compliance", icon: ShieldCheck, permission: "compliance.read" },
  { id: "more", label: "More", icon: LayoutGrid },
];
const primaryNavIds = new Set<Page>(["home", "orders", "kot", "menu", "offers"]);
const primaryNav = navItems.filter((item) => primaryNavIds.has(item.id));
const overflowNav = navItems.filter((item) => !primaryNavIds.has(item.id));
const filters: { id: Filter; label: string }[] = [{ id: "active", label: "Active" }, { id: "new", label: "New" }, { id: "accepted", label: "Accepted" }, { id: "preparing", label: "Preparing" }, { id: "ready", label: "Ready" }, { id: "out_for_delivery", label: "Old delivery" }, { id: "completed", label: "Completed" }, { id: "feedback", label: "Feedback" }, { id: "cancelled", label: "Cancelled" }, { id: "all", label: "All" }];

function initials(name: string) { return name.split(" ").filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "S"; }
function operatingHoursLabel(business: Business | null | undefined) {
  if (!business) return "No schedule set";
  if (Array.isArray(business.weeklyHours) && business.weeklyHours.length === 7 && business.weeklyHours.some((entry) => entry.enabled)) {
    const today = business.weeklyHours.find((entry) => entry.day === indiaNow().day);
    return today?.enabled ? `${today.opensAt} – ${today.closesAt}` : "Closed today";
  }
  return business.hoursEnabled ? `${business.opensAt} – ${business.closesAt}` : "No schedule set";
}
function playAlert() { try { const audio = new AudioContext(); const oscillator = audio.createOscillator(); const gain = audio.createGain(); oscillator.type = "sine"; oscillator.frequency.value = 740; gain.gain.setValueAtTime(0.08, audio.currentTime); gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35); oscillator.connect(gain); gain.connect(audio.destination); oscillator.start(); oscillator.stop(audio.currentTime + 0.35); oscillator.onended = () => { void audio.close(); }; } catch { /* Browser sound policies may block playback. */ } }
function greeting() { const hour = new Date().getHours(); return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"; }
function demoRevenue(orders: Order[], range: RevenueRange): RevenueSummary {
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
function demoItemReport(orders: Order[], range: RevenueRange): ItemAnalytics {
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
const SIGNAL_INTERVAL_MS = 1500;
const HIDDEN_RETRY_MS = 5000;
const MAX_SIGNAL_RETRY_MS = 20000;

function subscribeToNetwork(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}
function getNetworkStatus() { return navigator.onLine; }

export default function MerchantApp() {
  const [demo, setDemo] = useState(true), [user, setUser] = useState<User | null>(null), [verificationRequired, setVerificationRequired] = useState(false), [business, setBusiness] = useState<Business | null>(demoBusiness), [role, setRole] = useState<AppRole>("owner"), [businesses, setBusinesses] = useState<BusinessOption[]>([]);
  const [authChecked, setAuthChecked] = useState(false);
  const [orders, setOrders] = useState<Order[]>(() => makeDemoOrders()), [items, setItems] = useState<MenuItem[]>(demoMenu), [modifierGroups, setModifierGroups] = useState<MenuModifierGroup[]>(demoModifierGroups), [overview, setOverview] = useState<Overview>(emptyOverview), [offers, setOffers] = useState<Offer[]>(() => makeDemoOffers(makeDemoOrders()));
  const [page, setPage] = useState<Page>("home"), [orderFilter, setOrderFilter] = useState<Filter>("active"), [homeFilter, setHomeFilter] = useState<"all" | "new" | "preparing" | "ready" | "out_for_delivery">("all");
  const [search, setSearch] = useState(""), [debouncedSearch, setDebouncedSearch] = useState(""), [from, setFrom] = useState(""), [to, setTo] = useState(""), [orderPage, setOrderPage] = useState(1), [hasMore, setHasMore] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false), [profileOpen, setProfileOpen] = useState(false), [passwordOpen, setPasswordOpen] = useState(false), [setupOpen, setSetupOpen] = useState(false), [menuDialog, setMenuDialog] = useState<{ item: MenuItem | null } | null>(null), [modifierGroupDialog, setModifierGroupDialog] = useState<{ group: MenuModifierGroup | null } | null>(null), [decision, setDecision] = useState<{ order: Order; action: DeliveryAction; idempotencyKey: string } | null>(null), [fulfilmentDialog, setFulfilmentDialog] = useState<{ order: Order; fulfilment: "pickup" | "delivery" } | null>(null), [fulfilmentBusy, setFulfilmentBusy] = useState(""), [details, setDetails] = useState<Order | null>(null), [rapidoOrder, setRapidoOrder] = useState<Order | null>(null), [notificationsOpen, setNotificationsOpen] = useState(false), [helpOpen, setHelpOpen] = useState(false), [offerDialog, setOfferDialog] = useState<{ offer: Offer | null } | null>(null), [offerFilter, setOfferFilter] = useState<"active" | "archived">("active"), [offerBusy, setOfferBusy] = useState(""), [offersError, setOffersError] = useState(""), [staff, setStaff] = useState<StaffMember[]>([]), [staffEmail, setStaffEmail] = useState(""), [staffRole, setStaffRole] = useState<StaffRole>("server"), [staffBusy, setStaffBusy] = useState(""), [staffError, setStaffError] = useState("");
  const online = useSyncExternalStore(subscribeToNetwork, getNetworkStatus, () => true);
  const [syncError, setSyncError] = useState(""), [toast, setToast] = useState(""), [busyStore, setBusyStore] = useState(false), [busyItem, setBusyItem] = useState(""), [busyGroup, setBusyGroup] = useState(""), [dataEpoch, setDataEpoch] = useState(0), [catalogEpoch, setCatalogEpoch] = useState(0), [soundEnabled, setSoundEnabled] = useState(() => typeof window !== "undefined" && localStorage.getItem("savour-sound") === "on"), [notificationPermission, setNotificationPermission] = useState(() => typeof Notification !== "undefined" ? Notification.permission : "default"), [menuError, setMenuError] = useState(""), [resendingVerification, setResendingVerification] = useState(false), [settlementBusy, setSettlementBusy] = useState(false), [feedbackBusy, setFeedbackBusy] = useState(""), [linkInvalid, setLinkInvalid] = useState(false);
  const [agreementStatus, setAgreementStatus] = useState<"unsigned" | "reviewed" | "signed" | "activated" | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [menuImportOpen, setMenuImportOpen] = useState(false);
  const [pauseOpen, setPauseOpen] = useState(false);
  const [earningsTab, setEarningsTab] = useState<EarningsTab>("overview"), [revenuePreset, setRevenuePreset] = useState<RevenuePreset>("1m"), [revenueRange, setRevenueRange] = useState<RevenueRange>(() => rangeForPreset("1m"));
  const [revenue, setRevenue] = useState<RevenueSummary | null>(null), [revenueBusy, setRevenueBusy] = useState(false), [revenueError, setRevenueError] = useState("");
  const [itemReport, setItemReport] = useState<ItemAnalytics | null>(null), [itemReportBusy, setItemReportBusy] = useState(false), [itemReportError, setItemReportError] = useState("");
  const [analytics, setAnalytics] = useState<AdvancedAnalytics | null>(null), [analyticsBusy, setAnalyticsBusy] = useState(false), [analyticsError, setAnalyticsError] = useState("");
  const [paymentInbox, setPaymentInbox] = useState<PaymentInbox | null>(null), [paymentBusy, setPaymentBusy] = useState(false), [paymentError, setPaymentError] = useState(""), [paymentConfirmBusy, setPaymentConfirmBusy] = useState(""), [checkoutOrderId, setCheckoutOrderId] = useState<string | null>(null);
  const [reviews, setReviews] = useState<Review[]>([]), [reviewSummary, setReviewSummary] = useState<FeedbackSummary>(emptyFeedback), [reviewThemes, setReviewThemes] = useState<ReviewTheme[]>([]), [reviewsBusy, setReviewsBusy] = useState(false), [reviewsError, setReviewsError] = useState(""), [reviewReplyBusy, setReviewReplyBusy] = useState("");
  const [feedbackRefreshKey, setFeedbackRefreshKey] = useState(0);
  const [outletMenuOpen, setOutletMenuOpen] = useState(false), [switchingOutlet, setSwitchingOutlet] = useState(false), [addOutletOpen, setAddOutletOpen] = useState(false);
  const lastNewCount = useRef<number | null>(null), lastNewId = useRef<string | null>(null), actionBusyRef = useRef<Set<string>>(new Set());
  const soundEnabledRef = useRef(soundEnabled);
  const versionRef = useRef<{ orders: string; feedback: string } | null>(null);
  const reviewCountsRef = useRef<{ reviewCount: number; pendingReplies: number } | null>(null);
  // Tab switches read from this cache and revalidate in the background, so the
  // UI never waits for the next poll (or for /changes) to show the right orders.
  const orderQueryRef = useRef<OrderQuery>(buildOrderQuery(page, orderFilter, orderPage, debouncedSearch, from, to));
  const orderCacheRef = useRef<Map<string, CachedOrders>>(new Map());
  const orderRevisionRef = useRef(0);
  const loadOrdersRef = useRef<((force?: boolean) => void) | null>(null);
  const [actionBusy, setActionBusy] = useState<Record<string, boolean>>({});

  const activate = useCallback((data: AuthData, openSetup = true) => {
    if (!data.user) return;
    setDemo(false); setUser(data.user); setVerificationRequired(data.verificationRequired); setBusiness(data.business); setRole(data.role ?? "owner"); setBusinesses(data.businesses ?? []); setOrders([]); setItems([]); setOverview(emptyOverview); setOffers([]); setOffersError(""); setRevenue(null); setRevenueError(""); setItemReport(null); setItemReportError(""); setPaymentInbox(null); setPaymentError(""); setPaymentConfirmBusy(""); setReviews([]); setReviewSummary(emptyFeedback); setReviewThemes([]); setReviewsError(""); setStaff([]); setStaffError(""); setOfferFilter("active"); setPage("home"); setAccountOpen(false); setMenuImportOpen(false); setPauseOpen(false); setLinkInvalid(false); lastNewCount.current = null; lastNewId.current = null; versionRef.current = null; reviewCountsRef.current = null; orderCacheRef.current.clear(); orderQueryRef.current = buildOrderQuery("home", "active", 1, "", "", "");
    if (openSetup && (!data.business || data.business.approvalStatus === "draft")) setSetupOpen(true);
  }, []);
  /**
   * Apply a new order query in the same render as the tab change: show the cached
   * result immediately, then revalidate directly. The query ref keeps the polling
   * loop stable, so switching tabs never tears it down or waits for /changes.
   */
  const applyQuery = useCallback((next: OrderQuery) => {
    const key = orderQueryKey(next);
    if (key === orderQueryKey(orderQueryRef.current)) return;
    orderQueryRef.current = next;
    const cached = orderCacheRef.current.get(key);
    if (cached) { setOrders(cached.orders); setHasMore(cached.hasMore); }
    loadOrdersRef.current?.();
  }, []);
  /** Explicit refresh/action revalidation: always issue a fresh request now. */
  const revalidateOrders = useCallback(() => loadOrdersRef.current?.(true), []);
  // Keeps the ref in step with state-driven changes (debounced search, dates,
  // navigation) that do not go through a click handler.
  useEffect(() => {
    applyQuery(buildOrderQuery(page, orderFilter, orderPage, debouncedSearch, from, to));
  }, [page, orderFilter, orderPage, debouncedSearch, from, to, applyQuery]);
  async function switchOutlet(id: string) {
    if (demo || switchingOutlet || id === business?.id) { setOutletMenuOpen(false); return; }
    setSwitchingOutlet(true); setOutletMenuOpen(false);
    try {
      const data = await api<AuthData>("/api/merchant/active-business", { method: "POST", body: JSON.stringify({ businessId: id }) });
      activate(data);
      setToast(`Switched to ${data.business?.name || "outlet"}.`);
    } catch (error) { setToast(error instanceof Error ? error.message : "Could not switch outlets."); }
    finally { setSwitchingOutlet(false); }
  }
  async function refreshAfterOutlet() {
    try { activate(await api<AuthData>("/api/auth"), false); }
    catch { setToast("Outlet created. Refresh to see it."); }
  }
  // Proactively check the pairing token so a dead link is obvious before any sync call fails.
  const checkLink = useCallback(async () => {
    if (demo || !business?.id) return;
    try {
      const status = await api<{ linked: boolean; valid: boolean | null }>("/api/merchant/marketplace-link");
      setLinkInvalid(Boolean(status.linked && status.valid === false));
    } catch { /* Best effort: live requests still surface a genuine failure. */ }
  }, [demo, business?.id]);
  // Check on mount; the setState in checkLink only resolves after the request settles.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void checkLink(); }, [checkLink]);
  // Block menu/POS until the restaurant partner agreement is signed (or activated).
  useEffect(() => {
    if (demo || !business?.id) return;
    let active = true;
    api<{ agreement: { status: "unsigned" | "reviewed" | "signed" | "activated" } | null }>("/api/merchant/agreement", { fresh: true }).then((data) => { if (active) setAgreementStatus(data.agreement?.status ?? null); }).catch(() => { if (active) setAgreementStatus(null); });
    return () => { active = false; };
  }, [demo, business?.id, dataEpoch]);
  useEffect(() => {
    let active = true;
    api<AuthData>("/api/auth")
      .then((data) => {
        if (active && data.user) {
          activate(data);
          // Fetch agreement status immediately after auth resolves so the
          // agreement banner doesn’t flash while waiting for a separate effect.
          if (!demo && data.business?.id) {
            api<{ agreement: { status: "unsigned" | "reviewed" | "signed" | "activated" } | null }>("/api/merchant/agreement", { fresh: true })
              .then((agreementData) => { if (active) setAgreementStatus(agreementData.agreement?.status ?? null); })
              .catch(() => { if (active) setAgreementStatus(null); });
          }
        }
      })
      .catch(() => { if (active) setSyncError("Couldn’t reach the server. Try again when you’re online."); })
      .finally(() => { if (active) setAuthChecked(true); });
    return () => { active = false; };
  }, [activate]);
  useEffect(() => {
    const reset = () => {
      setDemo(true); setUser(null); setVerificationRequired(false); setBusiness(demoBusiness); setRole("owner"); setBusinesses([]); setOutletMenuOpen(false); setAddOutletOpen(false);
      setOrders(makeDemoOrders()); setItems(demoMenu); setOverview(emptyOverview); setOffers(makeDemoOffers(makeDemoOrders())); setRevenue(null); setRevenueError(""); setItemReport(null); setItemReportError(""); setReviews([]); setReviewSummary(emptyFeedback); setReviewThemes([]); setReviewsError("");
      setPage("home"); setAccountOpen(false); setProfileOpen(false); setSetupOpen(false); setOfferFilter("active"); setMenuImportOpen(false); setPauseOpen(false);
      setSyncError(""); setMenuError(""); setOffersError(""); setLinkInvalid(false); setToast("Your session expired. Please sign in again.");
      lastNewCount.current = null; lastNewId.current = null; versionRef.current = null; reviewCountsRef.current = null; orderCacheRef.current.clear();
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, reset);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, reset);
  }, []);
  useEffect(() => { soundEnabledRef.current = soundEnabled; }, [soundEnabled]);
  useEffect(() => { const timeout = window.setTimeout(() => { setDebouncedSearch(search); setOrderPage(1); }, 350); return () => window.clearTimeout(timeout); }, [search]);
  useEffect(() => { if (!toast) return; const timeout = window.setTimeout(() => setToast(""), 4200); return () => window.clearTimeout(timeout); }, [toast]);
  useEffect(() => {
    if (demo || !business?.id || linkInvalid) return;
    let active = true;
    api<{ items: MenuItem[]; modifierGroups: MenuModifierGroup[] }>("/api/merchant/menu").then((data) => { if (active) { setItems(data.items); setModifierGroups(data.modifierGroups); setMenuError(""); } }).catch((error) => { if (active && !(error instanceof Api401Error && error.sessionExpired)) setMenuError(error.message); });
    return () => { active = false; };
  }, [demo, business?.id, dataEpoch, catalogEpoch, linkInvalid]);
  useEffect(() => {
    if (demo || !business?.id) return;
    let active = true;
    api<{ offers: Offer[] }>("/api/merchant/offers").then((data) => { if (active) { setOffers(data.offers); setOffersError(""); } }).catch((error) => { if (active && !(error instanceof Api401Error && error.sessionExpired)) setOffersError(error.message); });
    return () => { active = false; };
  }, [demo, business?.id, dataEpoch, catalogEpoch]);
  useEffect(() => {
    const refreshAfterLinkChange = () => { setDataEpoch((n) => n + 1); void checkLink(); };
    window.addEventListener("savour-marketplace-link-changed", refreshAfterLinkChange);
    return () => window.removeEventListener("savour-marketplace-link-changed", refreshAfterLinkChange);
  }, [checkLink]);
  useEffect(() => {
    if (demo || !business?.id || linkInvalid) return;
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

    const prefetchFilters = () => {
      const statuses = ["all", "new", "accepted", "preparing", "ready", "out_for_delivery", "completed", "feedback", "cancelled"] as const;
      let cursor = 0;
      const worker = async () => {
        while (cursor < statuses.length) {
          if (stopped || document.hidden) return;
          const status = statuses[cursor++];
          const query: OrderQuery = { status, page: 1, search: "", from: "", to: "" };
          const key = orderQueryKey(query);
          if (orderCacheRef.current.has(key)) continue;
          try {
            const revision = orderRevisionRef.current;
            const data = await api<{ orders: Order[]; hasMore: boolean }>(`/api/merchant/orders?${orderParams(query)}`);
            if (!stopped && revision === orderRevisionRef.current) orderCacheRef.current.set(key, data);
          } catch { /* Best effort: opening the tab revalidates it directly. */ }
        }
      };
      // Warming nine tabs should never compete with the orders already on screen.
      const warm = () => { void Promise.all([worker(), worker(), worker()]); };
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(warm, { timeout: 1200 });
      else warm();
    };

    const loadNow = (force = false) => {
      if (stopped || !navigator.onLine || document.hidden) { pendingForce = true; return; }
      const query = orderQueryRef.current;
      const key = orderQueryKey(query);
      const ordersRevision = orderRevisionRef.current;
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
          if (soundEnabledRef.current) playAlert();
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
        setOverview((current) => overviewSignature(current) === overviewSignature(overviewData.overview) ? current : overviewData.overview);
        if (ordersRevision === orderRevisionRef.current) writeOrders(key, { orders: orderData.orders, hasMore: orderData.hasMore });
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
  }, [demo, business?.id, online, linkInvalid]);

  const vendor = business?.type === "vendor";
  const stats = useMemo(() => demo ? demoOverview(orders) : overview, [demo, orders, overview]);
  // Server aggregates every saved paid settlement; the 50-row list is only a preview.
  const settlementTotals = stats.settlementTotals;
  const revenueForView = useMemo(() => demo ? demoRevenue(orders, revenueRange) : revenue, [demo, orders, revenueRange, revenue]);
  const itemReportForView = useMemo(() => demo ? demoItemReport(orders, revenueRange) : itemReport, [demo, orders, revenueRange, itemReport]);
  const demoAnalytics = useMemo(() => {
    if (!demo || page !== "earnings" || earningsTab !== "insights") return null;
    const range = normalizeRevenueRange(revenueRange.from, revenueRange.to);
    const rows = orders.filter((order) => {
      const placed = new Date(order.createdAt);
      return (!range?.fromDate || placed >= range.fromDate) && (!range?.toExclusiveDate || placed < range.toExclusiveDate);
    });
    return buildAdvancedAnalytics(rows, revenueRange, demoRevenue(orders, revenueRange));
  }, [demo, page, earningsTab, orders, revenueRange]);
  const analyticsForView = demo ? demoAnalytics : analytics;
  const analyticsRows = useMemo(() => {
    if (!analyticsForView) return null;
    return {
      daily: analyticsForView.daily.map((row) => [row.date, String(row.orders), String(row.completed), money(row.grossSales), money(row.discounts)]),
      fulfilment: analyticsForView.fulfilment.map((row) => [row.label, String(row.orders), String(row.completed), money(row.grossSales)]),
      payments: analyticsForView.payments.map((row) => [row.label, String(row.orders), String(row.completed), money(row.grossSales)]),
      offers: analyticsForView.offers.map((row) => [row.code, String(row.redemptions), money(row.discountGiven), money(row.grossSales)]),
    };
  }, [analyticsForView]);
  const reviewInboxForView = useMemo<ReviewInbox>(() => {
    if (page !== "reviews") return { reviews: [], summary: stats.feedback, themes: [] };
    if (!demo) return { reviews, summary: reviewSummary, themes: reviewThemes };
    const sample = orders.filter((order) => order.feedbackAt).map((order): Review => ({
      orderCode: order.id,
      rating: order.rating,
      review: order.review,
      feedbackAt: order.feedbackAt,
      merchantResponse: order.merchantResponse,
      merchantRespondedAt: order.merchantRespondedAt,
    }));
    return { reviews: sample, summary: stats.feedback, themes: localReviewThemes(sample) };
  }, [page, demo, orders, reviews, reviewSummary, reviewThemes, stats.feedback]);
  useEffect(() => {
    if (page !== "earnings" || earningsTab !== "revenue" || demo || !business?.id) return;
    let stopped = false;
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (revenueRange.from && revenueRange.to) {
      params.set("from", revenueRange.from);
      params.set("to", revenueRange.to);
    }
    api<{ revenue: RevenueSummary }>(`/api/merchant/revenue?${params}`, { signal: controller.signal })
      .then((data) => { if (!stopped) { setRevenue(data.revenue); setRevenueError(""); } })
      .catch((error) => {
        if (stopped) return;
        if (error instanceof Api401Error && error.sessionExpired) return;
        if (error instanceof Api401Error && error.code === MARKETPLACE_LINK_INVALID) setLinkInvalid(true);
        setRevenueError(error instanceof Error ? error.message : "Could not load revenue.");
      })
      .finally(() => { if (!stopped) setRevenueBusy(false); });
    return () => { stopped = true; controller.abort(); };
  }, [page, earningsTab, demo, business?.id, revenueRange, dataEpoch]);
  useEffect(() => {
    if (page !== "earnings" || earningsTab !== "items" || demo || !business?.id || !can(role, "settlements.read")) return;
    let stopped = false;
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (revenueRange.from && revenueRange.to) {
      params.set("from", revenueRange.from);
      params.set("to", revenueRange.to);
    }
    api<{ analytics: ItemAnalytics }>(`/api/merchant/item-analytics?${params}`, { signal: controller.signal })
      .then((data) => { if (!stopped) { setItemReport(data.analytics); setItemReportError(""); } })
      .catch((error) => {
        if (stopped) return;
        if (error instanceof Api401Error && error.sessionExpired) return;
        if (error instanceof Api401Error && error.code === MARKETPLACE_LINK_INVALID) setLinkInvalid(true);
        setItemReportError(error instanceof Error ? error.message : "Could not load item sales.");
      })
      .finally(() => { if (!stopped) setItemReportBusy(false); });
    return () => { stopped = true; controller.abort(); };
  }, [page, earningsTab, demo, business?.id, role, revenueRange, dataEpoch]);
  useEffect(() => {
    if (page !== "earnings" || earningsTab !== "payments" || demo || !business?.id || !can(role, "payments.read")) return;
    let stopped = false;
    const controller = new AbortController();
    api<PaymentInbox>("/api/merchant/payments", { signal: controller.signal })
      .then((data) => { if (!stopped) { setPaymentInbox(data); setPaymentError(""); } })
      .catch((error) => {
        if (stopped) return;
        if (error instanceof Api401Error && error.sessionExpired) return;
        setPaymentError(error instanceof Error ? error.message : "Could not load payments.");
      })
      .finally(() => { if (!stopped) setPaymentBusy(false); });
    return () => { stopped = true; controller.abort(); };
  }, [page, earningsTab, demo, business?.id, role, dataEpoch]);
  useEffect(() => {
    if (page !== "earnings" || earningsTab !== "insights" || demo || !business?.id || !can(role, "settlements.read") || linkInvalid) return;
    let stopped = false;
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (revenueRange.from && revenueRange.to) {
      params.set("from", revenueRange.from);
      params.set("to", revenueRange.to);
    }
    api<{ analytics: AdvancedAnalytics }>(`/api/merchant/analytics?${params}`, { signal: controller.signal })
      .then((data) => { if (!stopped) { setAnalytics(data.analytics); setAnalyticsError(""); } })
      .catch((error) => {
        if (stopped) return;
        if (error instanceof Api401Error && error.sessionExpired) return;
        if (error instanceof Api401Error && error.code === MARKETPLACE_LINK_INVALID) setLinkInvalid(true);
        setAnalyticsError(error instanceof Error ? error.message : "Could not load analytics.");
      })
      .finally(() => { if (!stopped) setAnalyticsBusy(false); });
    return () => { stopped = true; controller.abort(); };
  }, [page, earningsTab, demo, business?.id, role, revenueRange, dataEpoch, linkInvalid]);
  useEffect(() => {
    if (page !== "reviews" || demo || !business?.id || !can(role, "feedback.write") || linkInvalid) return;
    let stopped = false;
    const controller = new AbortController();
    api<ReviewInbox>("/api/merchant/feedback", { signal: controller.signal })
      .then((data) => {
        if (stopped) return;
        setReviews(data.reviews); setReviewSummary(data.summary); setReviewThemes(data.themes); setReviewsError("");
      })
      .catch((error) => {
        if (stopped || (error instanceof Api401Error && error.sessionExpired)) return;
        if (error instanceof Api401Error && error.code === MARKETPLACE_LINK_INVALID) setLinkInvalid(true);
        setReviewsError(error instanceof Error ? error.message : "Could not load reviews.");
      })
      .finally(() => { if (!stopped) setReviewsBusy(false); });
    return () => { stopped = true; controller.abort(); };
  }, [page, demo, business?.id, role, feedbackRefreshKey, linkInvalid, dataEpoch]);
  const visiblePrimaryNav = primaryNav.filter((item) => !item.permission || can(role, item.permission));
  const visibleOverflowNav = overflowNav.filter((item) => !item.permission || can(role, item.permission));
  useEffect(() => {
    if (demo || !business?.id || !can(role, "staff.write")) return;
    let active = true;
    api<{ staff: StaffMember[] }>("/api/merchant/staff").then((data) => { if (active) { setStaff(data.staff); setStaffError(""); } }).catch((error) => { if (active && !(error instanceof Api401Error && error.sessionExpired)) setStaffError(error.message); });
    return () => { active = false; };
  }, [demo, business?.id, role, dataEpoch]);
  const activeCount = stats.counts.new + stats.counts.accepted + stats.counts.preparing + stats.counts.ready + stats.counts.out_for_delivery;
  const pauseState = useMemo(() => business ? closureState(business) : null, [business]);
  const agreementSigned = demo || agreementStatus === "signed" || agreementStatus === "activated";
  const timedPauseActive = pauseState?.source === "pause";
  const accepting = useMemo(() => !!business && !!pauseState && business.approvalStatus === "approved" && !pauseState.closed && agreementSigned && (demo || isWithinBusinessHours(business)), [business, pauseState, demo, agreementSigned]);
  const offlineDetail = useMemo(() => pauseState?.closed
    ? `${pauseState.reason || "Paused"}${pauseState.until ? ` · reopens ${new Date(pauseState.until).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} IST` : ""}. Orders already in your queue are unaffected.`
    : business && !isWithinBusinessHours(business)
      ? "Outside your scheduled hours. Customers see the store as offline."
      : business && !business.isOpen
        ? "Your store switch is off. Customers see the store as offline."
        : "Customers see the store as offline. Check your hours or resume orders.", [pauseState, business]);
  const filteredOrders = useMemo(() => {
    let result = orders;
    if (demo && page === "orders") {
      if (orderFilter === "active") result = result.filter((o) => ["new", "accepted", "preparing", "ready", "out_for_delivery"].includes(o.status));
      else if (orderFilter === "cancelled") result = result.filter((o) => ["rejected", "cancelled"].includes(o.status));
      else if (orderFilter !== "all") result = result.filter((o) => o.status === orderFilter);
      if (debouncedSearch) result = result.filter((o) => String(o.orderNumber).includes(debouncedSearch.replace(/\D/g, "")));
      if (from) result = result.filter((o) => o.createdAt.slice(0, 10) >= from);
      if (to) result = result.filter((o) => o.createdAt.slice(0, 10) <= to);
    }
    if (page === "orders" && orderFilter === "feedback") result = result.filter((o) => !!o.feedbackAt);
    if (page === "home") { result = result.filter((o) => ["new", "accepted", "preparing", "ready", "out_for_delivery"].includes(o.status)); if (homeFilter === "preparing") result = result.filter((o) => ["accepted", "preparing"].includes(o.status)); else if (homeFilter !== "all") result = result.filter((o) => o.status === homeFilter); }
    return result;
  }, [orders, demo, page, orderFilter, homeFilter, debouncedSearch, from, to]);
  const activeOrders = filteredOrders.slice(0, 4);
  const kotOrders = useMemo(() => orders.filter((order) => ["new", "accepted", "preparing", "ready"].includes(order.status)), [orders]);
  const dateLabel = dateLabelFormatter.format(new Date());
  const revenueLabel = useMemo(() => revenueRangeLabel(revenueRange), [revenueRange]);
  const revenueExportHref = revenueRange.from && revenueRange.to
    ? `/api/merchant/exports?type=revenue&from=${encodeURIComponent(revenueRange.from)}&to=${encodeURIComponent(revenueRange.to)}`
    : "/api/merchant/exports?type=revenue";
  const name = business?.name || "Your business";
  const fulfilmentSettings = useMemo(() => ({ pickup: business?.pickupEnabled ?? true, delivery: business?.deliveryEnabled ?? true }), [business?.pickupEnabled, business?.deliveryEnabled]);
  const financeChanged = useCallback(() => { setDataEpoch((n) => n + 1); revalidateOrders(); }, [revalidateOrders]);

  function chooseRevenuePreset(preset: RevenuePreset) {
    setRevenuePreset(preset);
    if (preset === "custom") return;
    const next = rangeForPreset(preset);
    if (next.from !== revenueRange.from || next.to !== revenueRange.to) {
      if (!demo && business?.id) {
        setRevenueBusy(true);
        if (earningsTab === "items") setItemReportBusy(true);
        if (earningsTab === "insights") setAnalyticsBusy(true);
      }
      setRevenueRange(next);
    }
  }
  function changeRevenueDate(side: "from" | "to", value: string) {
    const current = revenueRange.from && revenueRange.to ? revenueRange : rangeForPreset("1m");
    const next = side === "from"
      ? { from: value, to: current.to && current.to < value ? value : current.to }
      : { from: current.from && current.from > value ? value : current.from, to: value };
    if (next.from === revenueRange.from && next.to === revenueRange.to) return;
    setRevenuePreset("custom");
    if (!demo && business?.id) {
      setRevenueBusy(true);
      if (earningsTab === "items") setItemReportBusy(true);
      if (earningsTab === "insights") setAnalyticsBusy(true);
    }
    setRevenueRange(next);
  }
  async function toggleStore() {
    if (!business || busyStore) return;
    if (timedPauseActive) { setToast("New orders are paused. Resume the pause before changing availability."); return; }
    if (business.isOpen && activeCount > 0 && !window.confirm(`You have ${activeCount} active order${activeCount === 1 ? "" : "s"}. Closing stops new orders but does not cancel existing ones. Continue?`)) return;
    setBusyStore(true);
    try { if (demo) setBusiness({ ...business, isOpen: !business.isOpen }); else { const data = await api<{ business: Business }>("/api/merchant/business", { method: "PATCH", body: JSON.stringify({ action: "availability", isOpen: !business.isOpen }) }); setBusiness(data.business); } setToast(business.isOpen ? "Store closed to new orders." : "Store availability updated."); }
    catch (err) { setToast(err instanceof Error ? err.message : "Could not update store."); } finally { setBusyStore(false); }
  }
  async function confirmOrder(input: ActionConfirmInput) {
    if (!decision) return;
    const { order, action, idempotencyKey } = decision;
    await runOrderAction(order, action, { ...input, idempotencyKey });
    setDecision(null);
  }
  function handleSendViaRapido(order: Order) {
    if (order.fulfilmentChannel === "POS" || order.status !== "ready" || order.fulfilment !== "delivery") return;
    setRapidoOrder(order);
  }
  async function saveRapidoBooking(reference: string, idempotencyKey: string) {
    if (!rapidoOrder) return;
    await runOrderAction(rapidoOrder, "RECORD_BOOKING", { reference, idempotencyKey });
  }
  const changeFulfilment = useCallback(async (order: Order, fulfilment: "pickup" | "delivery", addressText?: string) => {
    setFulfilmentBusy(order.id);
    try {
      if (demo) {
        const nextAddress = addressText || order.deliveryAddress;
        setOrders((current) => current.map((o) => o.id === order.id ? { ...o, fulfilment, deliveryAddress: nextAddress, updatedAt: new Date().toISOString() } : o));
        setDetails((current) => current && current.id === order.id ? { ...current, fulfilment, deliveryAddress: nextAddress } : current);
        setToast(`Sample order #${order.orderNumber} switched to ${fulfilment}.`);
        return;
      }
      const data = await api<{ order: Partial<Order> }>("/api/merchant/orders", { method: "PATCH", body: JSON.stringify({ id: order.id, fulfilment, fulfilmentChannel: order.fulfilmentChannel, ...(addressText ? { addressText } : {}) }) });
      const returnedFulfilment = data.order.fulfilment === "pickup" || data.order.fulfilment === "delivery" ? data.order.fulfilment : fulfilment;
      const nextAddress = typeof data.order.deliveryAddress === "string" ? data.order.deliveryAddress : addressText || order.deliveryAddress;
      setOrders((current) => current.map((o) => o.id === order.id ? { ...o, fulfilment: returnedFulfilment, deliveryAddress: nextAddress, updatedAt: data.order.updatedAt || new Date().toISOString() } : o));
      setDetails((current) => current && current.id === order.id ? { ...current, fulfilment: returnedFulfilment, deliveryAddress: nextAddress } : current);
      setToast(`Order #${order.orderNumber} switched to ${returnedFulfilment}.`);
      revalidateOrders();
    } catch (error) {
      revalidateOrders();
      throw error;
    } finally {
      setFulfilmentBusy("");
    }
  }, [demo, revalidateOrders]);
  const handleFulfilmentChange = useCallback((order: Order, fulfilment: "pickup" | "delivery") => {
    if (order.fulfilmentChannel === "POS") { setToast("This order is managed by the point of sale."); return; }
    if (fulfilment === order.fulfilment) return;
    if (fulfilment === "delivery" && !order.deliveryAddress.trim()) { setFulfilmentDialog({ order, fulfilment }); return; }
    void changeFulfilment(order, fulfilment).catch((error) => setToast(error instanceof Error ? error.message : "Could not update fulfilment."));
  }, [changeFulfilment]);
  const applyOrderLocally = useCallback((order: Order, status: OrderStatus, patch: Partial<Order> = {}) => {
    const updatedAt = patch.updatedAt ?? new Date().toISOString();
    const updated: Order = { ...order, ...patch, status, updatedAt };
    setOrders((current) => current.map((o) => o.id === order.id ? { ...o, ...patch, status, updatedAt } : o));
    setDetails((current) => current && current.id === order.id ? { ...current, ...patch, status, updatedAt } : current);
    // Keep every cached tab in step with the optimistic change so a later switch
    // never flashes the old status (or an order that has left that tab).
    for (const [key, cached] of orderCacheRef.current) {
      const tabStatus = key.split("|")[0];
      orderCacheRef.current.set(key, {
        ...cached,
        orders: matchesOrderStatus(updated, tabStatus)
          ? cached.orders.map((o) => o.id === order.id ? updated : o)
          : cached.orders.filter((o) => o.id !== order.id),
      });
    }
    if (!demo && !matchesOrderStatus(updated, orderQueryRef.current.status)) {
      setOrders((current) => current.filter((o) => o.id !== order.id));
    }
  }, [demo]);
  async function runOrderAction(order: Order, action: DeliveryAction, options: ActionConfirmInput & { idempotencyKey: string }) {
    if (order.fulfilmentChannel === "POS") {
      setToast("This order is managed by the point of sale.");
      return;
    }
    if (actionBusyRef.current.has(order.id)) return;
    actionBusyRef.current.add(order.id);
    orderRevisionRef.current += 1;
    setActionBusy((current) => ({ ...current, [order.id]: true }));
    const previousStatus = order.status;
    const currentDelivery = order.delivery ?? defaultDelivery(order);
    const optimisticStatus = nextKitchenStatus(action, order.status, order.fulfilment) ?? order.status;
    const optimisticState = nextDeliveryState(action, currentDelivery.state, order.fulfilment) ?? currentDelivery.state;
    const stamp = new Date().toISOString();
    // Canonical paired OUT_FOR_DELIVERY is a real precondition only for closing
    // or cancelling an already picked-up order; never for a new booking step.
    const expectedStatus = expectedStatusForAction(order, action) ?? order.status;
    const optimisticDelivery = {
      ...currentDelivery,
      state: optimisticState,
      reference: action === "RECORD_BOOKING" && options.reference ? options.reference : currentDelivery.reference,
      recordedAt: action === "RECORD_BOOKING" ? stamp : currentDelivery.recordedAt,
      pickupConfirmedAt: action === "CONFIRM_PICKUP" ? stamp : currentDelivery.pickupConfirmedAt,
      deliveredAt: action === "CONFIRM_DELIVERY" ? stamp : currentDelivery.deliveredAt,
    };
    const cancellation = action === "REJECT" || action === "CANCEL";
    const patch: Partial<Order> = {
      delivery: optimisticDelivery,
      allowedActions: allowedActions({ status: optimisticStatus, fulfilment: order.fulfilment, delivery: optimisticDelivery, fulfilmentChannel: order.fulfilmentChannel }),
      ...(options.prepMinutes === undefined ? {} : { prepMinutes: options.prepMinutes }),
      ...(cancellation && options.reason ? { rejectionReason: options.reason } : {}),
    };
    applyOrderLocally(order, optimisticStatus, patch);
    try {
      if (demo) {
        setToast(`Sample order #${order.orderNumber} updated.`);
        return;
      }
      if (cancellation) {
        const result = await api<{ status: string; notice: string; refundRequested: boolean }>(`/api/merchant/orders/${order.id}/cancel`, {
          method: "POST",
          body: JSON.stringify({
            expectedStatus,
            nextStatus: action === "REJECT" ? "rejected" : "cancelled",
            reason: options.reason ?? "",
            idempotencyKey: options.idempotencyKey,
            fulfilmentChannel: order.fulfilmentChannel,
          }),
        });
        applyOrderLocally(order, (result.status as OrderStatus) || optimisticStatus, patch);
        setToast(result.notice || `Order #${order.orderNumber} updated.`);
      } else {
        const data = await api<{ order?: Partial<Order> }>("/api/merchant/orders", {
          method: "PATCH",
          body: JSON.stringify({
            id: order.id,
            orderCode: order.id,
            expectedStatus,
            fulfilment: order.fulfilment,
            fulfilmentChannel: order.fulfilmentChannel,
            addressText: order.deliveryAddress,
            customerPhone: order.customerPhone,
            action,
            idempotencyKey: options.idempotencyKey,
            reference: options.reference,
            prepMinutes: options.prepMinutes,
            reason: options.reason,
            occurredAt: stamp,
          }),
        });
        const merged: Order = { ...order, ...patch, ...data.order, status: (data.order?.status as OrderStatus) ?? optimisticStatus };
        applyOrderLocally(order, merged.status, merged);
        setToast(`Order #${order.orderNumber} updated.`);
      }
      orderRevisionRef.current += 1;
      revalidateOrders();
      setDataEpoch((n) => n + 1);
    } catch (error) {
      orderRevisionRef.current += 1;
      applyOrderLocally(order, previousStatus, {
        prepMinutes: order.prepMinutes,
        rejectionReason: order.rejectionReason,
        delivery: order.delivery,
        allowedActions: order.allowedActions,
      });
      revalidateOrders();
      throw error;
    } finally {
      actionBusyRef.current.delete(order.id);
      setActionBusy((current) => { const next = { ...current }; delete next[order.id]; return next; });
    }
  }

  async function handleOrderAction(order: Order, action: OrderAction) {
    if (actionBusyRef.current.has(order.id)) return;

    // Accept immediately with a default 25-minute preparation estimate.
    // The shared workflow handles optimistic updates, idempotency and rollback.
    if (action === "ACCEPT") {
      try {
        await runOrderAction(order, action, {
          prepMinutes: 25,
          idempotencyKey: newIdempotencyKey(),
        });
      } catch (error) {
        setToast(error instanceof Error ? error.message : "Could not accept order.");
      }
      return;
    }

    // These actions still require additional input.
    if (action === "REJECT" || action === "CANCEL" || action === "RECORD_BOOKING") {
      setDecision({ order, action, idempotencyKey: newIdempotencyKey() });
      return;
    }

    try {
      await runOrderAction(order, action, { idempotencyKey: newIdempotencyKey() });
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Could not update order.");
    }
  }

  async function saveMenu(input: MenuInput, id?: string) {
    if (demo) { if (id) setItems((current) => current.map((item) => item.id === id ? { ...item, ...input } : item)); else setItems((current) => [...current, { ...input, id: `demo-${Date.now()}`, businessId: "demo", available: true, archived: false }]); setToast("Sample menu updated."); return; }
    const data = await api<{ item: MenuItem }>("/api/merchant/menu", { method: id ? "PATCH" : "POST", body: JSON.stringify({ ...input, id }) });
    setItems((current) => id ? current.map((item) => item.id === id ? data.item : item) : [...current, data.item]); setToast("Menu item saved.");
  }
  async function saveModifierGroup(input: ModifierGroupInput, id?: string) {
    const options = input.options;
    if (demo) {
      const group: MenuModifierGroup = { id: id ?? `demo-group-${Date.now()}`, name: input.name, minSelect: input.minSelect, maxSelect: input.maxSelect, isActive: input.isActive, posSynced: false, itemCount: 0,
        options: options.map((option, index) => ({ id: option.id ?? `demo-option-${Date.now()}-${index}`, name: option.name, priceCents: option.priceCents, isVeg: option.isVeg, available: option.available, posSynced: false })) };
      setModifierGroups((current) => id ? current.map((row) => row.id === id ? group : row) : [...current, group]); setToast("Variants saved."); return;
    }
    const data = await api<{ group: MenuModifierGroup }>("/api/merchant/menu/modifier-groups", { method: id ? "PATCH" : "POST", body: JSON.stringify({ ...input, options, id }) });
    setModifierGroups((current) => id ? current.map((group) => group.id === id ? data.group : group) : [...current, data.group]); setToast("Variants saved.");
  }
  async function deleteModifierGroup(group: MenuModifierGroup) {
    if (!window.confirm(`Remove ${group.name}? Items using it will lose these choices.`)) return;
    setBusyGroup(group.id);
    try {
      if (!demo) await api("/api/merchant/menu/modifier-groups", { method: "DELETE", body: JSON.stringify({ id: group.id }) });
      setModifierGroups((current) => current.filter((row) => row.id !== group.id));
      setItems((current) => current.map((item) => ({ ...item, modifierGroupIds: item.modifierGroupIds.filter((id) => id !== group.id) })));
      setToast("Variant group removed.");
    } catch (err) { setToast(err instanceof Error ? err.message : "Could not remove variant group."); }
    finally { setBusyGroup(""); }
  }
  async function toggleItem(item: MenuItem) {
    setBusyItem(item.id);
    try { if (demo) setItems((current) => current.map((i) => i.id === item.id ? { ...i, available: !i.available } : i)); else { const data = await api<{ item: MenuItem }>("/api/merchant/menu", { method: "PATCH", body: JSON.stringify({ action: "availability", id: item.id, available: !item.available }) }); setItems((current) => current.map((i) => i.id === item.id ? data.item : i)); } setToast(item.available ? "Item marked sold out." : "Item is available again."); }
    catch (err) { setToast(err instanceof Error ? err.message : "Could not update item."); } finally { setBusyItem(""); }
  }
  async function deleteItem(item: MenuItem) {
    if (!window.confirm(`Archive ${item.name}? It will no longer appear on your menu.`)) return;
    setBusyItem(item.id);
    try { if (!demo) await api("/api/merchant/menu", { method: "DELETE", body: JSON.stringify({ id: item.id }) }); setItems((current) => current.filter((i) => i.id !== item.id)); setToast("Item archived."); } catch (err) { setToast(err instanceof Error ? err.message : "Could not archive item."); } finally { setBusyItem(""); }
  }
  async function saveSettings(payload: Record<string, unknown>) {
    if (!business) return;
    if (demo) {
      if (payload.action === "closure") {
        const closing = payload.closed === true;
        const until = closing && payload.minutes !== undefined
          ? new Date(Date.now() + Number(payload.minutes) * 60_000).toISOString()
          : null;
        setBusiness({ ...business, isOpen: business.isOpen, closureReason: closing ? String(payload.reason ?? "") : "", closureUntil: until });
      } else if (payload.action === "leaves") {
        setBusiness({ ...business, scheduledLeaves: payload.leaves as Business["scheduledLeaves"] });
      } else setBusiness({ ...business, ...payload } as Business);
      return;
    }
    const data = await api<{ business: Business }>("/api/merchant/business", { method: "PATCH", body: JSON.stringify(payload) }); setBusiness(data.business);
  }
  async function runQuickPause(payload: Record<string, unknown>) {
    if (!business) return;
    const pausing = payload.action === "pause";
    if (demo) {
      const until = pausing ? new Date(Date.now() + Number(payload.minutes) * 60_000).toISOString() : null;
      setBusiness({ ...business, isOpen: business.isOpen, closureReason: pausing ? String(payload.reason ?? "") : "", closureUntil: until });
    } else {
      const data = await api<{ business: Business }>("/api/merchant/orders/pause", { method: "POST", body: JSON.stringify(payload) });
      setBusiness(data.business);
    }
    setToast(pausing ? "New orders paused. Existing orders are unchanged." : "Accepting new orders again.");
  }
  async function endSession(action: "logout" | "logout-all", message: string) { try { await api("/api/auth", { method: "POST", body: JSON.stringify({ action }) }); setDemo(true); setUser(null); setVerificationRequired(false); setBusiness(demoBusiness); setBusinesses([]); setOutletMenuOpen(false); setAddOutletOpen(false); setOrders(makeDemoOrders()); setItems(demoMenu); setPage("home"); setToast(message); } catch (err) { setToast(err instanceof Error ? err.message : "Could not sign out."); } }
  function signOut() { return endSession("logout", "Signed out."); }
  function signOutEverywhere() { return endSession("logout-all", "Signed out of all devices."); }
  async function resendVerification() {
    setResendingVerification(true);
    try {
      const data = await api<{ sent: boolean; configured: boolean }>("/api/auth", { method: "POST", body: JSON.stringify({ action: "resend-verification" }) });
      setToast(data.configured ? data.sent ? "Verification email sent." : "We couldn’t send the email. Please try again later." : "Email delivery isn’t configured in this environment.");
    } catch (err) { setToast(err instanceof Error ? err.message : "Could not send verification email."); }
    finally { setResendingVerification(false); }
  }
  async function refreshSettlements() {
    if (demo || settlementBusy || !can(role, "settlements.read")) return;
    setSettlementBusy(true);
    try {
      const result = await api<{ applied: number; message?: string }>("/api/merchant/settlements/sync", { method: "POST" });
      revalidateOrders();
      setDataEpoch((n) => n + 1);
      setToast(result.message ?? (result.applied ? `Settlements updated: ${result.applied} record${result.applied === 1 ? "" : "s"} changed.` : "Settlements are up to date."));
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Could not refresh settlements.");
      revalidateOrders();
    } finally { setSettlementBusy(false); }
  }
  async function confirmPayment(attempt: PaymentAttempt) {
    if (demo || paymentConfirmBusy) return;
    if (!window.confirm(`Confirm ${money(attempt.amountPaise)} as received for order #${attempt.orderNumber}? This records money as collected; it does not call a payment gateway.`)) return;
    const previous = paymentInbox;
    setPaymentConfirmBusy(attempt.id);
    setPaymentInbox((current) => current ? {
      ...current,
      attempts: current.attempts.map((row) => row.id === attempt.id ? { ...row, status: "paid", failureCode: "", failureMessage: "" } : row),
      counts: { ...current.counts, [attempt.status]: Math.max(0, current.counts[attempt.status] - 1), paid: current.counts.paid + 1 },
    } : current);
    try {
      await api(`/api/merchant/payments/${attempt.id}/confirm`, { method: "POST", body: JSON.stringify({ note: "Confirmed in Merchant" }) });
      setToast("Payment confirmed.");
      revalidateOrders();
      setDataEpoch((n) => n + 1);
    } catch (error) {
      setPaymentInbox(previous);
      setToast(error instanceof Error ? error.message : "Could not confirm this payment.");
    } finally { setPaymentConfirmBusy(""); }
  }
  async function submitFeedbackReply(order: Order, response: string) {
    if (!response.trim() || feedbackBusy === order.id) return;
    const repliedAt = new Date().toISOString();
    if (demo) {
      setOrders((current) => current.map((o) => o.id === order.id ? { ...o, merchantResponse: response.trim(), merchantRespondedAt: repliedAt } : o));
      setDetails((current) => current && current.id === order.id ? { ...current, merchantResponse: response.trim(), merchantRespondedAt: repliedAt } : current);
      setToast("Your reply was added.");
      return;
    }
    setFeedbackBusy(order.id);
    try {
      const data = await api<{ feedback: { merchantResponse: string; merchantRespondedAt: string | null } | null; proxied: boolean }>("/api/merchant/feedback", { method: "PATCH", body: JSON.stringify({ id: order.id, orderCode: order.id, response }) });
      const reply = data.feedback?.merchantResponse ?? response.trim();
      const at = data.feedback?.merchantRespondedAt ?? repliedAt;
      setOrders((current) => current.map((o) => o.id === order.id ? { ...o, merchantResponse: reply, merchantRespondedAt: at } : o));
      setDetails((current) => current && current.id === order.id ? { ...current, merchantResponse: reply, merchantRespondedAt: at } : current);
      setToast(data.proxied ? "Reply sent to Marketplace." : "Your reply was added.");
      if (data.proxied) revalidateOrders();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Could not send your reply.");
    } finally { setFeedbackBusy(""); }
  }
  async function submitReviewReply(review: Review, response: string) {
    if (!can(role, "feedback.write") || !response.trim() || reviewReplyBusy === review.orderCode) return;
    const repliedAt = new Date().toISOString();
    if (demo) {
      setOrders((current) => current.map((order) => order.id === review.orderCode ? { ...order, merchantResponse: response.trim(), merchantRespondedAt: repliedAt } : order));
      setToast("Your reply was added.");
      return;
    }
    setReviewReplyBusy(review.orderCode);
    try {
      const data = await api<{ feedback: { merchantResponse: string; merchantRespondedAt: string | null } | null; proxied: boolean }>("/api/merchant/feedback", { method: "PATCH", body: JSON.stringify({ id: review.orderCode, orderCode: review.orderCode, response }) });
      const reply = data.feedback?.merchantResponse ?? response.trim();
      const at = data.feedback?.merchantRespondedAt ?? repliedAt;
      setReviews((current) => current.map((row) => row.orderCode === review.orderCode ? { ...row, merchantResponse: reply, merchantRespondedAt: at } : row));
      if (!review.merchantResponse) setReviewSummary((current) => ({ ...current, pendingReplies: Math.max(0, current.pendingReplies - 1) }));
      setToast(data.proxied ? "Reply sent to Marketplace." : "Your reply was added.");
      if (data.proxied) setDataEpoch((n) => n + 1);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Could not send your reply.");
    } finally { setReviewReplyBusy(""); }
  }
  function refreshReviews() { if (demo || linkInvalid) return; setReviewsBusy(true); setFeedbackRefreshKey((n) => n + 1); }
  async function saveOffer(input: OfferInput, id?: string) {
    if (demo) {
      const stamp = new Date().toISOString();
      setOffers((current) => id
        ? current.map((offer) => offer.id === id ? { ...offer, ...input, updatedAt: stamp } : offer)
        : [{ id: `demo-offer-${Date.now()}`, businessId: demoBusiness.id, ...input, archived: false, createdAt: stamp, updatedAt: stamp, redemptions: 0, discountGiven: 0, influencedGross: 0 }, ...current]);
      setToast(id ? "Offer updated." : "Offer created.");
      return;
    }
    const data = await api<{ offer: Offer }>("/api/merchant/offers", { method: id ? "PATCH" : "POST", body: JSON.stringify({ ...input, ...(id ? { id } : {}) }) });
    setOffers((current) => id ? current.map((offer) => offer.id === id ? data.offer : offer) : [data.offer, ...current]);
    setOffersError(""); setToast(id ? "Offer updated." : "Offer created.");
  }
  async function toggleOffer(offer: Offer) {
    if (offerBusy === offer.id) return;
    const next = !offer.active;
    if (demo) { setOffers((current) => current.map((row) => row.id === offer.id ? { ...row, active: next } : row)); setToast(next ? `${offer.code} is live.` : `${offer.code} is paused.`); return; }
    setOfferBusy(offer.id);
    try {
      const data = await api<{ offer: Offer }>("/api/merchant/offers", { method: "PATCH", body: JSON.stringify({ id: offer.id, action: "toggle" }) });
      setOffers((current) => current.map((row) => row.id === offer.id ? data.offer : row)); setOffersError(""); setToast(next ? `${offer.code} is live.` : `${offer.code} is paused.`);
    } catch (error) { setToast(error instanceof Error ? error.message : "Could not update the offer."); }
    finally { setOfferBusy(""); }
  }
  async function archiveOffer(offer: Offer) {
    if (!window.confirm(`Archive ${offer.code}? Customers will no longer see it at checkout.`)) return;
    if (demo) { setOffers((current) => current.filter((row) => row.id !== offer.id)); setToast(`${offer.code} was archived.`); return; }
    setOfferBusy(offer.id);
    try {
      await api("/api/merchant/offers", { method: "DELETE", body: JSON.stringify({ id: offer.id }) });
      setOffers((current) => current.filter((row) => row.id !== offer.id)); setOffersError(""); setToast(`${offer.code} was archived.`);
    } catch (error) { setToast(error instanceof Error ? error.message : "Could not archive the offer."); }
    finally { setOfferBusy(""); }
  }
  async function addStaff(event: FormEvent) {
    event.preventDefault();
    const email = staffEmail.trim().toLowerCase();
    if (!email) return;
    setStaffBusy("new"); setStaffError("");
    try {
      const data = await api<{ staff: StaffMember }>("/api/merchant/staff", { method: "POST", body: JSON.stringify({ email, role: staffRole }) });
      setStaff((current) => [data.staff, ...current.filter((member) => member.userId !== data.staff.userId)]);
      setStaffEmail(""); setToast(`${email} can now access this outlet as ${ROLE_LABELS[staffRole].toLowerCase()}.`);
    } catch (error) { setStaffError(error instanceof Error ? error.message : "Could not add this person."); }
    finally { setStaffBusy(""); }
  }
  async function changeStaffRole(member: StaffMember, next: StaffRole) {
    if (next === member.role || staffBusy) return;
    setStaffBusy(member.id); setStaffError("");
    try {
      const data = await api<{ staff: StaffMember }>("/api/merchant/staff", { method: "PATCH", body: JSON.stringify({ id: member.id, role: next }) });
      setStaff((current) => current.map((row) => row.id === member.id ? data.staff : row));
      setToast(`${member.email} is now ${ROLE_LABELS[next].toLowerCase()}.`);
    } catch (error) { setStaffError(error instanceof Error ? error.message : "Could not change this role."); }
    finally { setStaffBusy(""); }
  }
  async function removeStaff(member: StaffMember) {
    if (!window.confirm(`Remove ${member.email} from this outlet?`)) return;
    setStaffBusy(member.id); setStaffError("");
    try {
      await api("/api/merchant/staff", { method: "DELETE", body: JSON.stringify({ id: member.id }) });
      setStaff((current) => current.filter((row) => row.id !== member.id));
      setToast(`${member.email} no longer has access.`);
    } catch (error) { setStaffError(error instanceof Error ? error.message : "Could not remove this person."); }
    finally { setStaffBusy(""); }
  }
  function switchDemoMode() { if (!business) return; const next = business.type === "restaurant" ? "vendor" : "restaurant"; setBusiness({ ...business, type: next }); if (page === "more") setPage("home"); setToast(`Exploring ${next === "vendor" ? "street vendor" : "restaurant"} mode with sample data.`); }
  function navigate(next: Page, filter?: Filter) {
    const nextFilter = next === "orders" ? (filter ?? "active") : orderFilter;
    const nextPage = next === "orders" ? 1 : orderPage;
    applyQuery(buildOrderQuery(next, nextFilter, nextPage, debouncedSearch, from, to));
    setPage(next);
    if (next === "orders") { setOrderPage(1); setOrderFilter(nextFilter); }
    // Menu and offers are paired-aware reads that can be stale after an outage or
    // a link change. Revalidate in the background on tab entry while keeping the
    // last rendered data on screen, so the page never flashes empty.
    if (next === "menu" || next === "offers") setCatalogEpoch((n) => n + 1);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function toggleOutletMenu() {
    if (demo) { setAccountOpen(true); return; }
    if (businesses.length > 1) setOutletMenuOpen((open) => !open);
    else setProfileOpen(true);
  }
  const storeSwitch = <button className={`switch ${business?.isOpen ? "on" : ""}`} role="switch" aria-checked={!!business?.isOpen} aria-label="Store open for orders" title={timedPauseActive ? "Resume the pause before changing availability" : undefined} disabled={!business || busyStore || timedPauseActive} onClick={toggleStore}><span /></button>;
  const overflowActive = visibleOverflowNav.some((item) => item.id === page);
  const overflowButton = <button className={`nav-item nav-overflow header-tab ${overflowActive ? "active" : ""}`} aria-expanded={overflowOpen} onClick={() => setOverflowOpen(!overflowOpen)}><LayoutGrid size={19} strokeWidth={1.8} /><span>{vendor ? "Settings" : "More"}</span><ChevronDown className={`nav-chevron ${overflowOpen ? "open" : ""}`} size={14} /></button>;
  const overflowItems = <>{visibleOverflowNav.map(({ id, label, icon: Icon }) => <button key={id} className={`nav-subitem ${page === id ? "active" : ""}`} onClick={() => { setOverflowOpen(false); navigate(id); }}><Icon size={16} /><span>{vendor && id === "more" ? "Business settings" : label}</span></button>)}<button className="nav-subitem" onClick={() => { setOverflowOpen(false); setHelpOpen(true); }}><Headphones size={16} /><span>Help &amp; support</span></button></>;
  const outletMenu = outletMenuOpen && !demo && businesses.length > 1 ? <><button className="outlet-menu-backdrop" aria-label="Close outlet menu" onClick={() => setOutletMenuOpen(false)} /><div className="outlet-menu" role="menu"><div className="outlet-menu-head">Your outlets</div>{businesses.map((option) => <button key={option.id} role="menuitem" className={`outlet-menu-item ${option.id === business?.id ? "active" : ""}`} disabled={switchingOutlet} onClick={() => void switchOutlet(option.id)}><span className="store-avatar small-avatar">{initials(option.name)}</span><span className="outlet-menu-text"><strong>{option.name || "Unnamed outlet"}</strong><small>{option.linked ? "Marketplace connected" : "Not connected"}</small></span>{option.id === business?.id && <Check size={16} />}</button>)}{role === "owner" && <button className="outlet-menu-add" onClick={() => { setOutletMenuOpen(false); setAddOutletOpen(true); }}><Plus size={15} /> Add outlet</button>}<div className="outlet-menu-divider" /><button className="outlet-menu-account" onClick={() => { setOutletMenuOpen(false); setProfileOpen(true); }}>Account &amp; settings</button></div></> : null;

  // Render a premium luxury skeleton until the auth session resolves, so the
  // app never flashes sample/demo data before switching to the real workspace.
  if (!authChecked) {
    return (
      <div className="app-shell" style={{ minHeight: "100vh", background: "linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%)" }}>
        <main className="main-area" style={{ padding: 0, margin: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: "100vh" }}>
          <header className="topbar app-header" style={{ padding: "24px 20px", borderBottom: "1px solid rgba(226,232,240,0.6)", background: "rgba(255,255,255,0.65)", backdropFilter: "blur(20px)", position: "sticky", top: 0, zIndex: 10, WebkitBackdropFilter: "blur(20px)" }}>
            <div className="brand header-brand" style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span className="brand-mark"><UtensilsCrossed size={22} strokeWidth={2.4} style={{ color: "#15803d" }} /></span>
              <div>
                <strong style={{ fontSize: "21px", letterSpacing: "-0.025em", color: "#0f172a", fontFamily: "ui-serif, Georgia, Cambria, 'Times New Roman', serif", fontWeight: 600 }}>savour<span style={{ fontWeight: 400, color: "#64748b" }}>.</span></strong>
                <small style={{ fontSize: "10px", letterSpacing: "0.2em", textTransform: "uppercase", color: "#94a3b8" }}>PARTNER</small>
              </div>
            </div>
          </header>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", flex: 1, width: "100%" }}>
            <div className="premium-loader-wrapper">
              <div className="premium-loader-ring">
                <div className="premium-loader-circle"></div>
                <div className="premium-loader-fill"></div>
              </div>
            </div>
            <div style={{ marginTop: 28, textAlign: "center" }}>
              <strong style={{ fontSize: "19px", fontWeight: 600, letterSpacing: "-0.02em", color: "#0f172a", fontFamily: "ui-serif, Georgia, Cambria, 'Times New Roman', serif" }}>
                Loading workspace…
              </strong>
              <div style={{ marginTop: 10, fontSize: "13px", letterSpacing: "0.08em", textTransform: "uppercase", color: "#64748b", fontFamily: "ui-sans-serif, system-ui, -apple-system, sans-serif" }}>
                Preparing your restaurant dashboard
              </div>
            </div>
            <div style={{ marginTop: 40, width: 260, height: 5, background: "#e2e8f0", borderRadius: "3px", overflow: "hidden" }}>
              <div
                style={{
                  height: "100%",
                  background: "linear-gradient(90deg, transparent, #15803d, #0ea5e9, #7c3aed, transparent)",
                  backgroundSize: "400% 400%",
                  width: "100%",
                  borderRadius: "3px",
                  animation: "premium-shimmer 2.2s ease-in-out infinite",
                }}
              />
            </div>
            <style>{`
              .premium-loader-wrapper {
                position: relative;
                width: 112px;
                height: 112px;
              }
              .premium-loader-ring {
                width: 100%;
                height: 100%;
                border-radius: 50%;
                border: 8px solid #e2e8f0;
                position: relative;
              }
              .premium-loader-circle {
                position: absolute;
                top: 8px;
                left: 8px;
                right: 8px;
                bottom: 8px;
                border-radius: 50%;
                border: 8px solid transparent;
                border-top-color: #15803d;
                border-right-color: #0ea5e9;
                border-bottom-color: #7c3aed;
                border-left-color: transparent;
                animation: premium-spin 1.4s linear infinite;
              }
              .premium-loader-fill {
                position: absolute;
                top: 0;
                left: 0;
                right: 0;
                bottom: 0;
                border-radius: 50%;
                clip: rect(0, 56px, 56px, 28px);
                animation: premium-fill 1.6s cubic-bezier(0.4, 0, 0.2, 1) infinite;
              }
              .premium-loader-fill::after {
                content: '';
                position: absolute;
                top: -8px;
                left: -8px;
                right: -8px;
                bottom: -8px;
                border-radius: 50%;
                border: 8px solid transparent;
                border-top-color: #15803d;
                border-right-color: #0ea5e9;
                border-bottom-color: #7c3aed;
                border-left-color: transparent;
              }
              @keyframes premium-spin {
                to { transform: rotate(360deg); }
              }
              @keyframes premium-fill {
                0% { transform: rotate(0deg); }
                100% { transform: rotate(360deg); }
              }
              @keyframes premium-shimmer {
                0% { background-position: 200% 0%; }
                100% { background-position: -200% 0%; }
              }
            `}</style>
          </div>
        </main>
      </div>
    );
  }

  return <div className="app-shell">
    <main className="main-area"><header className="topbar app-header">
      <div className="brand header-brand"><span className="brand-mark"><UtensilsCrossed size={20} strokeWidth={2.4} /></span><div><strong>savour<span>.</span></strong><small>PARTNER</small></div></div>
      <nav className="header-nav" aria-label="Main navigation">{visiblePrimaryNav.map(({ id, label, icon: Icon }) => <button key={id} className={`nav-item header-tab ${page === id ? "active" : ""}`} onClick={() => navigate(id)}><Icon size={17} strokeWidth={page === id ? 2.2 : 1.8} /><span>{label}</span>{id === "orders" && stats.counts.new > 0 && <em>{String(stats.counts.new).padStart(2, "0")}</em>}</button>)}<div className="header-overflow-wrap">{overflowButton}{overflowOpen && <div className="header-overflow" role="group" aria-label={vendor ? "Settings" : "More"}>{overflowItems}</div>}</div></nav>
      <div className="topbar-right"><div className="top-search"><Search size={17} /><input aria-label="Search order number" placeholder="Search orders..." value={search} onChange={(e) => { setSearch(e.target.value); setPage("orders"); setOrderFilter("all"); }} /></div><button className="top-notification" aria-label="Notification settings" onClick={() => setNotificationsOpen(true)}><Bell size={19} /><span /></button><div className="top-divider" /><div className="outlet-switcher"><button className="top-store" aria-expanded={outletMenuOpen} onClick={toggleOutletMenu}><div className="store-avatar small-avatar">{initials(name)}</div><div><strong>{name}</strong><span>{demo ? "Sample workspace" : user?.email}</span></div><ChevronDown size={15} /></button>{outletMenu}</div><button className="icon-button small header-account" aria-label="Account options" onClick={() => demo ? setAccountOpen(true) : vendor ? setProfileOpen(true) : navigate("more")}><MoreHorizontal size={19} /></button></div>
      {overflowOpen && <button className="header-overflow-backdrop" aria-label="Close navigation menu" onClick={() => setOverflowOpen(false)} />}
    </header>
      <div className="mobile-topbar"><div className="mobile-brand"><span className="brand-mark"><UtensilsCrossed size={18} /></span><strong>savour<span>.</span></strong><small>PARTNER</small></div><div className="mobile-top-actions"><button className="icon-button" aria-label="Notifications" onClick={() => setNotificationsOpen(true)}><Bell size={20} /></button><div className="outlet-switcher"><button className="store-avatar small-avatar avatar-button" aria-label={`Switch outlet, current: ${name}`} aria-expanded={outletMenuOpen} onClick={toggleOutletMenu}><Store size={15} /></button>{outletMenu}</div><button className="store-avatar small-avatar avatar-button" aria-label="Account" onClick={() => demo ? setAccountOpen(true) : setProfileOpen(true)}>{initials(name)}</button></div></div>
      {!online && <div className="connection-banner"><WifiOff size={16} /> You’re offline. New orders and changes won’t sync until you reconnect.</div>}
      {online && !demo && linkInvalid && <div className="connection-banner reconnect-banner"><Link2 size={16} /><div><strong>Marketplace connection needs attention.</strong><span>Orders and menu won’t sync until you reconnect. Open Business settings → Marketplace connection and generate a fresh pairing code.</span></div><button onClick={() => navigate("more")}>Open settings</button></div>}
      {online && syncError && !linkInvalid && <div className="connection-banner"><WifiOff size={16} /> {syncError} <button onClick={revalidateOrders}>Retry</button></div>}
      {!demo && user && !user.emailVerified && <div className="verification-banner"><Mail size={16} /><div><strong>{verificationRequired ? "Verify your email to continue" : "Email verification is optional for now"}</strong><span>{verificationRequired ? `We sent a link to ${user.email}. Check your inbox and spam folder.` : "Your workspace is ready to use; you can confirm your address whenever delivery is available."}</span></div><button disabled={resendingVerification} onClick={() => void resendVerification()}>{resendingVerification ? "Sending…" : "Resend verification email"}</button></div>}
      {demo && <div className="demo-banner"><div><Sparkles size={15} /><strong>Explore your sample workspace</strong><span>Sample data · changes are temporary</span></div><div><button className="demo-mode-button" onClick={switchDemoMode}>Try {vendor ? "restaurant" : "street vendor"} mode</button><button className="demo-signup" onClick={() => setAccountOpen(true)}>Get started <ArrowRight size={14} /></button></div></div>}
      {business?.approvalStatus === "approved" && !accepting && !demo && agreementStatus !== null && <div className="store-offline-banner" role="status"><Clock3 size={18} /><div><strong>Your store is offline — not accepting new orders</strong><span>{offlineDetail}</span></div>{can(role, "orders.pause") && pauseState?.closed ? <button className="btn btn-outline" onClick={() => setPauseOpen(true)}>Manage pause</button> : <button className="btn btn-outline" onClick={() => navigate("service")}>Check hours</button>}</div>}
      <div className="content-wrap">
        {page === "home" && <>
          <div className="page-intro home-intro"><div><div className="eyebrow">YOUR BUSINESS AT A GLANCE <span>✳</span></div><h1 suppressHydrationWarning>{greeting()}{business?.ownerName ? `, ${business.ownerName.split(" ")[0]}` : ""} <span className="wave">✦</span></h1><p>Here’s what’s happening at <strong>{name}</strong> today.</p></div><div className="date-chip" suppressHydrationWarning><Clock3 size={16} /> {dateLabel}</div></div>
          {(!business || business.approvalStatus === "draft") && !demo && <div className="setup-banner"><div><strong>Let’s get your business ready.</strong><span>Finish your details and add your first menu item to get started.</span></div><button className="btn btn-primary" onClick={() => setSetupOpen(true)}>Continue setup <ArrowRight size={15} /></button></div>}
          {business?.approvalStatus === "pending" && !demo && <div className="approval-banner"><Info size={18} /><div><strong>Your listing is pending review</strong><span>You can set up your menu while your business awaits approval. It isn’t visible to customers yet.</span></div></div>}
          {!demo && business?.approvalStatus === "approved" && (agreementStatus === "unsigned" || agreementStatus === "reviewed") && <div className="approval-banner"><Info size={18} /><div><strong>Complete the partner agreement before accepting orders.</strong><span>Generate, review and sign the Savour Restaurant Partner Agreement in Compliance → Agreement. New orders stay blocked until it is executed.</span></div><button className="btn btn-primary" onClick={() => navigate("compliance")}>Go to agreement <ArrowRight size={15} /></button></div>}
          {vendor && <div className="vendor-store-bar"><div><strong>Your store is {accepting ? "open" : "offline"}</strong><p>{accepting ? "You’re accepting new orders" : pauseState?.closed ? `${pauseState.reason || "Paused"}${pauseState.until ? ` · reopens ${new Date(pauseState.until).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })} IST` : ""}` : "Not accepting new orders right now"}</p></div>{storeSwitch}</div>}
          <div className={`metrics-grid ${vendor ? "vendor-metrics" : ""}`}><Metric icon={<CircleDollarSign size={21} />} tone="red" title="Today’s sales" value={money(stats.todaySales)} detail="Gross value of completed orders" /><Metric icon={<ShoppingBag size={21} />} tone="blue" title="Total orders" value={String(stats.todayOrders).padStart(2, "0")} detail="Marketplace orders today" /><Metric icon={<BellRing size={21} />} tone="amber" title="New orders" value={String(stats.counts.new).padStart(2, "0")} detail="Waiting for your response" accent={stats.counts.new > 0} />{vendor && <Metric icon={<ChefHat size={21} />} tone="blue" title="Preparing" value={String(stats.counts.accepted + stats.counts.preparing).padStart(2, "0")} detail="Orders in the kitchen" />}<Metric icon={<PackageCheck size={21} />} tone="green" title="Ready for handoff" value={String(stats.counts.ready).padStart(2, "0")} detail="Ready for handoff" /><Metric icon={<Star size={21} />} tone="amber" title="Customer rating" value={stats.feedback.available && stats.feedback.averageRating !== null ? stats.feedback.averageRating.toFixed(1) : "—"} detail={stats.feedback.available ? `${stats.feedback.reviewCount} reviews · last ${stats.feedback.windowDays} days` : "Not published by Marketplace"} /></div>
          <div className={`dashboard-columns ${vendor ? "vendor-dashboard" : ""}`}><section className="live-section"><div className="section-header"><div><div className="title-line"><h2>Live orders</h2><span className="live-indicator"><span /> LIVE</span></div><p>Keep things moving, one order at a time.</p></div><button className="text-link" onClick={() => navigate("orders")}>View all orders <ArrowRight size={16} /></button></div>
            <div className="home-tabs">{([{ id: "all", label: "All active", count: activeCount }, { id: "new", label: "New", count: stats.counts.new }, { id: "preparing", label: "Preparing", count: stats.counts.accepted + stats.counts.preparing }, { id: "ready", label: "Ready", count: stats.counts.ready }, { id: "out_for_delivery", label: "Legacy", count: stats.counts.out_for_delivery }] as const).map((tab) => <button key={tab.id} onClick={() => setHomeFilter(tab.id)} className={homeFilter === tab.id ? "selected" : ""}>{tab.label} <span>{tab.count}</span></button>)}</div>
            {activeOrders.length ? <div className="order-grid">{activeOrders.map((order) => <OrderCard key={order.id} order={order} onAction={handleOrderAction} onDetails={setDetails} onFulfilmentChange={handleFulfilmentChange} onSendViaRapido={handleSendViaRapido} fulfilmentSettings={fulfilmentSettings} fulfilmentBusy={fulfilmentBusy === order.id} busy={!!actionBusy[order.id]} />)}</div> : <Empty icon={<ShoppingBag size={25} />} title="All caught up" text="New and active orders will appear here as they come in." />}
          </section>{!vendor && <aside className="dashboard-aside"><div className="panel store-panel"><div className="store-panel-head"><div className="widget-icon"><Store size={19} /></div><span className={`online-badge ${accepting ? "" : "closed"}`}><span />{accepting ? "ONLINE" : "OFFLINE"}</span></div><div className="store-panel-title"><div><h3>Your store is {accepting ? "open" : "offline"}</h3><p>{accepting ? "You’re accepting new orders" : pauseState?.closed ? `${pauseState.reason || "Paused"}${pauseState.until ? ` · reopens ${new Date(pauseState.until).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })} IST` : ""}` : business?.approvalStatus === "approved" && !isWithinBusinessHours(business) ? "Outside your scheduled hours" : "Not accepting new orders"}</p></div>{storeSwitch}</div><div className="store-panel-line" /><div className="hours-row"><Clock3 size={16} /><div><span>Operating hours</span><strong>{operatingHoursLabel(business)}</strong></div></div><button className="widget-link" onClick={() => navigate("service")}>Hours, map &amp; delivery <ArrowRight size={15} /></button>{can(role, "orders.pause") && <button className="widget-link subtle-link" onClick={() => setPauseOpen(true)}>{pauseState?.closed ? "Resume or manage pause" : "Pause new orders"} <ArrowRight size={15} /></button>}<button className="widget-link subtle-link" onClick={() => navigate("more")}>Manage store settings <ArrowRight size={15} /></button></div>
            <div className="panel snapshot-panel"><div className="widget-title"><h3>Today’s snapshot</h3><span>SO FAR</span></div><div className="snapshot-row"><span><span className="snapshot-icon blush"><ShoppingBag size={15} /></span> Orders received</span><strong>{stats.todayOrders}</strong></div><div className="snapshot-row"><span><span className="snapshot-icon gold"><ChefHat size={15} /></span> In the kitchen</span><strong>{stats.counts.accepted + stats.counts.preparing}</strong></div><div className="snapshot-row"><span><span className="snapshot-icon mint"><CheckCircle2 size={15} /></span> Completed today</span><strong>{stats.completedToday}</strong></div></div>
            <div className="panel feedback-panel"><div className="widget-title"><h3>Customer feedback</h3><span>{stats.feedback.windowDays} DAYS</span></div>{stats.feedback.available ? <><div className="feedback-score"><Star size={22} fill="currentColor" /><strong>{stats.feedback.averageRating !== null ? stats.feedback.averageRating.toFixed(1) : "—"}</strong><span>average rating</span></div><div className="snapshot-row"><span>Bad orders (2★ or less)</span><strong>{stats.feedback.badOrders}</strong></div><div className="snapshot-row"><span>Awaiting your reply</span><strong>{stats.feedback.pendingReplies}</strong></div><button className="widget-link" onClick={() => navigate("orders", "feedback")}>Read reviews <ArrowRight size={15} /></button></> : <p className="feedback-unavailable">Connected listings keep customer feedback in Marketplace. Publish feedback metrics there to see them here.</p>}</div>
            {!vendor && <div className="menu-promo"><span className="promo-label">A LITTLE TIP</span><h3>A great menu<br />goes a long way.</h3><p>Keep your items fresh and ready to order.</p><button onClick={() => navigate("menu")}>Manage menu <ArrowRight size={15} /></button></div>}
          </aside>}</div>
        </>}
        {page === "orders" && <><div className="page-intro"><div><div className="eyebrow">YOUR ORDER BOOK <span>✳</span></div><h1>Orders</h1><p>Everything you need to keep your orders moving.</p></div><div className="settings-actions"><button className="btn btn-outline" onClick={revalidateOrders}>Refresh orders</button>{can(role, "orders.pause") && <button className={`btn ${pauseState?.closed ? "btn-primary" : "btn-outline"}`} onClick={() => setPauseOpen(true)}><Clock3 size={15} /> {pauseState?.closed ? "Paused · Manage" : "Pause new orders"}</button>}</div></div>{pauseState?.closed && <div className="closing-status closed" role="status"><Clock3 size={17} /><div><strong>New orders are paused</strong><span>{pauseState.reason || "Paused"}{pauseState.until ? ` · reopens automatically ${new Date(pauseState.until).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })} IST` : ""}. Orders already in your queue are unaffected.</span></div>{can(role, "orders.pause") && <button className="btn btn-outline" onClick={() => setPauseOpen(true)}>Manage</button>}</div>}<section className="orders-page"><div className="filter-tabs">{filters.map((filter) => <button key={filter.id} className={orderFilter === filter.id ? "selected" : ""} onClick={() => { applyQuery(buildOrderQuery("orders", filter.id, 1, debouncedSearch, from, to)); setOrderFilter(filter.id); setOrderPage(1); }}>{filter.label}{filter.id === "new" && stats.counts.new > 0 && <span>{stats.counts.new}</span>}</button>)}</div><div className="order-tools"><div className="search-field"><Search size={17} /><input placeholder="Search order number" aria-label="Search order number" value={search} onChange={(e) => { setSearch(e.target.value); setPage("orders"); setOrderFilter("all"); }} /></div><div className="date-filters"><label>From <input type="date" value={from} onChange={(e) => { const value = e.target.value; applyQuery(buildOrderQuery("orders", orderFilter, 1, debouncedSearch, value, to)); setFrom(value); setOrderPage(1); }} /></label><label>To <input type="date" value={to} onChange={(e) => { const value = e.target.value; applyQuery(buildOrderQuery("orders", orderFilter, 1, debouncedSearch, from, value)); setTo(value); setOrderPage(1); }} /></label></div></div>{filteredOrders.length ? <div className="order-grid orders-full-grid">{filteredOrders.map((order) => <OrderCard key={order.id} order={order} onAction={handleOrderAction} onDetails={setDetails} onFulfilmentChange={handleFulfilmentChange} onSendViaRapido={handleSendViaRapido} fulfilmentSettings={fulfilmentSettings} fulfilmentBusy={fulfilmentBusy === order.id} busy={!!actionBusy[order.id]} />)}</div> : <Empty icon={<ShoppingBag size={25} />} title="No orders here yet" text="Orders matching this view will show up here." />}{!demo && <div className="pagination"><button className="btn btn-outline" disabled={orderPage <= 1} onClick={() => { applyQuery(buildOrderQuery("orders", orderFilter, orderPage - 1, debouncedSearch, from, to)); setOrderPage((n) => n - 1); }}><ChevronLeft size={16} /> Previous</button><span>Page {orderPage}</span><button className="btn btn-outline" disabled={!hasMore} onClick={() => { applyQuery(buildOrderQuery("orders", orderFilter, orderPage + 1, debouncedSearch, from, to)); setOrderPage((n) => n + 1); }}>Next <ChevronRight size={16} /></button></div>}</section></>}
        {page === "kot" && <div className="kot-grid">{kotOrders.map((order) => <KotCard key={order.id} order={order} />)}</div>}
        {page === "reviews" && <>
          <div className="page-intro"><div><div className="eyebrow">WHAT CUSTOMERS ARE SAYING <span>✳</span></div><h1>Reviews</h1><p>{demo ? "Sample feedback from your demo orders." : "Delivered-order feedback from Marketplace, with replies sent back to the customer."}</p></div>{!demo && <button className="btn btn-outline" disabled={reviewsBusy || linkInvalid} onClick={refreshReviews}>{reviewsBusy ? "Refreshing…" : "Refresh reviews"}</button>}</div>
          {reviewsError && <div className="approval-banner"><Info size={18} /> {reviewsError} <button onClick={refreshReviews}>Retry</button></div>}
          {!demo && <div className="approval-banner"><Info size={18} /> Reviews, themes and public ratings are owned by Marketplace. Your reply is written back to the same listing.</div>}
          <div className="metrics-grid reviews-metrics"><Metric icon={<Star size={21} />} tone="amber" title="Average rating" value={reviewInboxForView.summary.averageRating !== null ? reviewInboxForView.summary.averageRating.toFixed(1) : "—"} detail={`Last ${reviewInboxForView.summary.windowDays} days`} /><Metric icon={<ShoppingBag size={21} />} tone="blue" title="Reviews" value={String(reviewInboxForView.summary.reviewCount)} detail="Delivered orders with feedback" /><Metric icon={<Info size={21} />} tone="red" title="Low ratings" value={String(reviewInboxForView.summary.badOrders)} detail="Two stars or fewer" /><Metric icon={<BellRing size={21} />} tone="green" title="Awaiting reply" value={String(reviewInboxForView.summary.pendingReplies)} detail="Reviews without a merchant reply" /></div>
          <div className="reviews-columns"><section className="panel review-themes"><div className="widget-title"><h3>What people mention</h3><span>30 DAYS</span></div>{reviewInboxForView.themes.length ? <div className="review-theme-list">{reviewInboxForView.themes.map((theme) => <div className="review-theme" key={theme.key}><div><strong>{theme.label}</strong><span>{theme.count} mention{theme.count === 1 ? "" : "s"}</span></div><span className="review-theme-score">{theme.averageRating !== null ? `${theme.averageRating.toFixed(1)}★` : "—"}</span></div>)}</div> : <p className="feedback-unavailable">No written themes in the last 30 days yet.</p>}</section>
            <section className="panel review-list-panel"><div className="widget-title"><h3>Latest reviews</h3><span>{reviewInboxForView.reviews.length} SHOWN</span></div>{reviewInboxForView.reviews.length ? <div className="review-list">{reviewInboxForView.reviews.map((review) => <div className="review-row" key={review.orderCode}>
              <div className="review-row-head"><div><strong>Order {review.orderCode.length > 14 ? `${review.orderCode.slice(0, 14)}…` : review.orderCode}</strong><span suppressHydrationWarning>{review.feedbackAt ? new Date(review.feedbackAt).toLocaleDateString("en-IN") : "Date unavailable"}</span></div><span className={`review-stars ${review.rating !== null && review.rating <= 2 ? "negative" : ""}`}>{review.rating !== null ? `${"★".repeat(review.rating)}${"☆".repeat(5 - review.rating)}` : "—"}</span></div>
              {review.review ? <p className="review-text">{review.review}</p> : <p className="review-text muted">No written comment.</p>}
              {review.merchantResponse ? <div className="feedback-reply-sent"><strong>Your reply</strong><p>{review.merchantResponse}</p></div> : can(role, "feedback.write") ? <ReviewReply review={review} busy={reviewReplyBusy === review.orderCode} onSend={submitReviewReply} /> : <p className="feedback-unavailable">Awaiting a reply from your team.</p>}
            </div>)}</div> : <Empty icon={<Star size={25} />} title="No reviews yet" text="Feedback from delivered orders will appear here." />}</section></div>
        </>}
        {page === "menu" && <><div className="page-intro"><div><div className="eyebrow">MADE BY YOU <span>✳</span></div><h1>Your menu</h1><p>Good food starts here. Keep your menu up to date.</p></div><div className="menu-page-actions">{!demo && role === "owner" && <button className="btn btn-outline" onClick={() => setMenuImportOpen(true)}><Upload size={17} /> Import CSV</button>}{can(role, "menu.write") && <button className="btn btn-primary" onClick={() => setMenuDialog({ item: null })}><Plus size={17} /> Add item</button>}</div></div><div className="menu-summary"><span><BookOpen size={18} /> <strong>{items.length}</strong> menu items</span><span className="summary-divider" /><span><span className="green-dot" /> {items.filter((i) => i.available).length} available</span><span><span className="grey-dot" /> {items.filter((i) => !i.available).length} sold out</span></div>{menuError && <div className="approval-banner"><Info size={18} /> {menuError} <button onClick={() => { api<{ items: MenuItem[]; modifierGroups: MenuModifierGroup[] }>("/api/merchant/menu").then((data) => { setItems(data.items); setModifierGroups(data.modifierGroups); setMenuError(""); }).catch((error) => setMenuError(error.message)); }}>Retry</button></div>}{items.length ? <div className="panel menu-list"><div className="menu-list-head"><span>ITEM</span><span>CATEGORY</span><span>PRICE</span><span>AVAILABILITY</span><span /></div>{items.map((item) => <div className="menu-row" key={item.id}><div className="menu-item-info">{item.imageUrl ? <Image src={item.imageUrl} alt="" width={50} height={50} unoptimized className="menu-thumb" /> : <div className="menu-thumb menu-placeholder"><UtensilsCrossed size={20} /></div>}<div><strong>{item.name}</strong><span>{item.description || "A favourite from your kitchen"}</span><small className="menu-meta">{item.stockQuantity === null ? "Stock untracked" : `${item.stockQuantity} in stock`}{item.modifierGroupIds.length ? ` · ${item.modifierGroupIds.length} variant group${item.modifierGroupIds.length > 1 ? "s" : ""}` : ""}</small></div></div><div className="menu-category">{item.category}</div><strong className="menu-price">{money(item.price)}</strong><div className="menu-availability">{can(role, "menu.availability") && <button className={`switch small-switch ${item.available ? "on" : ""}`} role="switch" aria-checked={item.available} aria-label={`${item.name} availability`} disabled={busyItem === item.id} onClick={() => toggleItem(item)}><span /></button>}<span>{item.available ? "Available" : "Sold out"}</span></div>{can(role, "menu.write") && <div className="menu-row-actions"><button className="icon-button small" aria-label={`Edit ${item.name}`} onClick={() => setMenuDialog({ item })}><Settings2 size={17} /></button><button className="icon-button small" aria-label={`Archive ${item.name}`} disabled={busyItem === item.id} onClick={() => deleteItem(item)}><Trash2 size={16} /></button></div>}</div>)}</div> : <Empty icon={<BookOpen size={25} />} title="Your menu starts here" text="Add your first item and price so customers know what’s cooking." action={can(role, "menu.write") ? <button className="btn btn-primary" onClick={() => setMenuDialog({ item: null })}><Plus size={16} /> Add your first item</button> : undefined} />}</>}
        {page === "menu" && <section className="panel variant-panel"><div className="variant-panel-head"><div><h2>Variants &amp; modifiers</h2><p>One-of choices like size are variants. Multi-choice groups are add-ons. Prices are extras over the item price.</p></div>{can(role, "menu.write") && <button className="btn btn-quiet" onClick={() => setModifierGroupDialog({ group: null })}><Plus size={16} /> Add group</button>}</div>{modifierGroups.length ? <div className="variant-grid">{modifierGroups.map((group) => <div className="variant-card" key={group.id}><div className="variant-card-head"><div><strong>{group.name}</strong><span>{group.minSelect === group.maxSelect ? `Choose 1 of ${group.options.length}` : `Choose ${group.minSelect}–${group.maxSelect}`} · used by {group.itemCount ?? 0} items</span></div><div className="variant-actions">{can(role, "menu.write") && !group.posSynced && <><button className="icon-button small" aria-label={`Edit ${group.name}`} onClick={() => setModifierGroupDialog({ group })}><Settings2 size={16} /></button><button className="icon-button small" aria-label={`Remove ${group.name}`} disabled={busyGroup === group.id} onClick={() => deleteModifierGroup(group)}><Trash2 size={16} /></button></>}</div></div><div className="variant-options">{group.options.map((option) => <span key={option.id} className={option.available ? "" : "sold-out-option"}>{option.name}{option.priceCents ? ` +${money(option.priceCents)}` : ""}</span>)}</div>{group.posSynced && <small className="variant-note">Managed by your connected POS.</small>}</div>)}</div> : <p className="variant-empty">No groups yet. Add a size or topping group to start offering variants.</p>}</section>}
        {page === "offers" && <>
          <div className="page-intro"><div><div className="eyebrow">MORE REASONS TO ORDER <span>✳</span></div><h1>Offers</h1><p>Create discount codes your customers can use at checkout. Savings are calculated on your menu prices, never guessed by the browser.</p></div>{can(role, "offers.write") && <button className="btn btn-primary" onClick={() => setOfferDialog({ offer: null })}><Plus size={17} /> Create offer</button>}</div>
          {offersError && <div className="approval-banner"><Info size={18} /> {offersError} <button onClick={() => setDataEpoch((n) => n + 1)}>Retry</button></div>}
          {!demo && stats.settlementSync.linked && <div className="approval-banner"><Info size={18} /> This listing is connected to Savour Marketplace. Offers are owned there; your changes are proxied and never stored twice.</div>}
          <div className="offer-summary"><span><BadgePercent size={18} /> <strong>{offers.filter((offer) => !offer.archived && offer.active && isOfferLive(offer)).length}</strong> live offers</span><span className="summary-divider" /><span><strong>{offers.reduce((sum, offer) => sum + offer.redemptions, 0)}</strong> redemptions</span><span className="summary-divider" /><span><strong>{money(offers.reduce((sum, offer) => sum + offer.discountGiven, 0))}</strong> discount given</span></div>
          <div className="filter-tabs offer-tabs"><button className={offerFilter === "active" ? "selected" : ""} onClick={() => setOfferFilter("active")}>Active</button><button className={offerFilter === "archived" ? "selected" : ""} onClick={() => setOfferFilter("archived")}>Archived</button></div>
          {offers.filter((offer) => offerFilter === "archived" ? offer.archived : !offer.archived).length ? (
            <div className="offer-grid">{offers.filter((offer) => offerFilter === "archived" ? offer.archived : !offer.archived).map((offer) => {
              const status = offer.archived ? "Archived" : !offer.active ? "Paused" : !isOfferLive(offer) ? "Scheduled" : "Live";
              return <div className="panel offer-card" key={offer.id}>
                <div className="offer-card-head"><span className="offer-code">{offer.code}</span><span className={`offer-status ${status.toLowerCase()}`}>{status}</span></div>
                <h3>{offer.title}</h3>{offer.description && <p className="offer-description">{offer.description}</p>}
                <div className="offer-value"><strong>{discountLabel(offer)}</strong><span>{offer.minOrder ? `On orders above ${money(offer.minOrder)}` : "No minimum order"}</span></div>
                <div className="offer-detail-row"><span>Used</span><strong>{offer.redemptions}{offer.usageLimit ? ` / ${offer.usageLimit}` : ""}</strong></div>
                <div className="offer-detail-row"><span>Discount given</span><strong>{money(offer.discountGiven)}</strong></div>
                <div className="offer-detail-row"><span>Order value influenced</span><strong>{money(offer.influencedGross)}</strong></div>
                {(offer.startsAt || offer.endsAt) && <div className="offer-schedule" suppressHydrationWarning>{offer.startsAt ? `From ${new Date(offer.startsAt).toLocaleDateString("en-IN")}` : "Starts immediately"}{offer.endsAt ? ` · Until ${new Date(offer.endsAt).toLocaleDateString("en-IN")}` : " · No end date"}</div>}
                <div className="offer-card-actions"><button className="btn btn-outline" onClick={() => setOfferDialog({ offer })}>Edit</button><button className={`switch small-switch ${offer.active && !offer.archived ? "on" : ""}`} role="switch" aria-checked={offer.active && !offer.archived} aria-label={`${offer.code} active`} disabled={!!offerBusy || offer.archived} onClick={() => void toggleOffer(offer)}><span /></button><button className="icon-button small" aria-label={`Archive ${offer.code}`} disabled={!!offerBusy} onClick={() => void archiveOffer(offer)}><Trash2 size={16} /></button></div>
              </div>;
            })}</div>
          ) : <Empty icon={<BadgePercent size={25} />} title={offerFilter === "archived" ? "No archived offers" : "No offers yet"} text={offerFilter === "archived" ? "Archived codes will appear here." : "Create a code to give customers a reason to order."} action={offerFilter === "active" ? <button className="btn btn-primary" onClick={() => setOfferDialog({ offer: null })}>Create your first offer</button> : undefined} />}
        </>}
        {page === "staff" && <>
          <div className="page-intro"><div><div className="eyebrow">YOUR TEAM <span>✳</span></div><h1>Staff access</h1><p>Invite teammates with only the access they need. Permissions are enforced by the server on every action.</p></div><span className="role-chip"><ShieldCheck size={15} /> {ROLE_LABELS[role]}</span></div>
          {staffError && <div className="approval-banner"><Info size={18} /> {staffError}</div>}
          <form className="panel staff-add" onSubmit={(event) => void addStaff(event)}><div><strong>Add a teammate</strong><span>They need a Savour account with this email address.</span></div><input type="email" required placeholder="name@example.com" value={staffEmail} onChange={(event) => setStaffEmail(event.target.value)} disabled={!!staffBusy} /><select aria-label="Staff role" value={staffRole} onChange={(event) => setStaffRole(event.target.value as StaffRole)} disabled={!!staffBusy}>{STAFF_ROLES.map((value) => <option value={value} key={value}>{ROLE_LABELS[value]}</option>)}</select><button className="btn btn-primary" disabled={!!staffBusy || !staffEmail.trim()}>{staffBusy === "new" ? "Adding…" : "Add staff"}</button></form>
          <div className="staff-list panel">{staff.length ? staff.map((member) => <div className="staff-row" key={member.id}><div className="staff-identity"><div className="staff-avatar">{initials(member.email)}</div><div><strong>{member.email}</strong><span>Added {timeAgo(member.createdAt)}</span></div></div><select aria-label={`Role for ${member.email}`} value={member.role} onChange={(event) => void changeStaffRole(member, event.target.value as StaffRole)} disabled={!!staffBusy}>{STAFF_ROLES.map((value) => <option value={value} key={value}>{ROLE_LABELS[value]}</option>)}</select><button className="icon-button small" aria-label={`Remove ${member.email}`} disabled={!!staffBusy} onClick={() => void removeStaff(member)}><Trash2 size={15} /></button></div>) : <Empty icon={<Users size={25} />} title="No staff yet" text="Add a teammate to share the workload." />}</div>
          <div className="staff-guide"><div className="staff-guide-head"><ShieldCheck size={17} /><strong>What each role can do</strong></div><div className="staff-guide-grid">{(["owner", ...STAFF_ROLES] as AppRole[]).map((value) => <div className="staff-guide-card" key={value}><strong>{ROLE_LABELS[value]}</strong><span>{ROLE_DESCRIPTIONS[value]}</span></div>)}</div></div>
        </>}
        {page === "earnings" && <><div className="page-intro"><div><div className="eyebrow">THE BIGGER PICTURE <span>✳</span></div><h1>Earnings</h1><p>A clear view of your marketplace sales and settlements.</p></div><div className="earnings-actions">{!demo && can(role, "settlements.read") && <button className="btn btn-outline" disabled={settlementBusy} onClick={() => void refreshSettlements()}>{settlementBusy ? "Refreshing…" : "Refresh settlements"}</button>}{!demo && can(role, "settlements.read") && <a className="btn btn-outline" href="/api/merchant/exports?type=settlements" download><Download size={16} /> Settlements CSV</a>}<div className="date-chip"><Clock3 size={16} /> {earningsTab === "overview" || earningsTab === "breakdown" ? "Today" : ["revenue", "items", "insights"].includes(earningsTab) ? revenueLabel : "All time"}</div></div></div>
        <div className="earnings-tabs" role="tablist" aria-label="Earnings views"><button role="tab" aria-selected={earningsTab === "overview"} className={earningsTab === "overview" ? "selected" : ""} onClick={() => setEarningsTab("overview")}>Overview</button><button role="tab" aria-selected={earningsTab === "revenue"} className={earningsTab === "revenue" ? "selected" : ""} onClick={() => setEarningsTab("revenue")}>Revenue</button><button role="tab" aria-selected={earningsTab === "items"} className={earningsTab === "items" ? "selected" : ""} onClick={() => { setEarningsTab("items"); if (!demo && business?.id) setItemReportBusy(true); }}>Items</button>{!demo && can(role, "payments.read") && <button role="tab" aria-selected={earningsTab === "payments"} className={earningsTab === "payments" ? "selected" : ""} onClick={() => { setEarningsTab("payments"); if (!demo && business?.id) setPaymentBusy(true); }}>Payments</button>}<button role="tab" aria-selected={earningsTab === "insights"} className={earningsTab === "insights" ? "selected" : ""} onClick={() => { setEarningsTab("insights"); if (!demo && business?.id) setAnalyticsBusy(true); }}>Insights</button>{!demo && can(role, "settlements.read") && <button role="tab" aria-selected={earningsTab === "breakdown"} className={earningsTab === "breakdown" ? "selected" : ""} onClick={() => setEarningsTab("breakdown")}>Breakdown</button>}{!demo && can(role, "payments.read") && <button role="tab" aria-selected={earningsTab === "refunds"} className={earningsTab === "refunds" ? "selected" : ""} onClick={() => setEarningsTab("refunds")}>Refunds</button>}{!demo && can(role, "settlements.read") && <button role="tab" aria-selected={earningsTab === "statements"} className={earningsTab === "statements" ? "selected" : ""} onClick={() => setEarningsTab("statements")}>Statements</button>}{!demo && can(role, "settlements.read") && <button role="tab" aria-selected={earningsTab === "reconciliation"} className={earningsTab === "reconciliation" ? "selected" : ""} onClick={() => setEarningsTab("reconciliation")}>Reconciliation</button>}{!demo && can(role, "settlements.read") && <button role="tab" aria-selected={earningsTab === "payouts"} className={earningsTab === "payouts" ? "selected" : ""} onClick={() => setEarningsTab("payouts")}>Payouts</button>}{!demo && can(role, "settlements.read") && <button role="tab" aria-selected={earningsTab === "fees"} className={earningsTab === "fees" ? "selected" : ""} onClick={() => setEarningsTab("fees")}>Fees</button>}{!demo && can(role, "settlement-schedule.read") && <button role="tab" aria-selected={earningsTab === "schedule"} className={earningsTab === "schedule" ? "selected" : ""} onClick={() => setEarningsTab("schedule")}>Schedule</button>}{!demo && can(role, "settlement-schedule.read") && <button role="tab" aria-selected={earningsTab === "batches"} className={earningsTab === "batches" ? "selected" : ""} onClick={() => setEarningsTab("batches")}>Batches</button>}{!demo && can(role, "settlement-schedule.read") && <button role="tab" aria-selected={earningsTab === "balance"} className={earningsTab === "balance" ? "selected" : ""} onClick={() => setEarningsTab("balance")}>Balance</button>}{!demo && can(role, "compliance.read") && <button role="tab" aria-selected={earningsTab === "bank"} className={earningsTab === "bank" ? "selected" : ""} onClick={() => setEarningsTab("bank")}>Bank account</button>}</div>
        {(earningsTab === "revenue" || earningsTab === "items" || earningsTab === "insights") && <div className="revenue-toolbar"><div className="revenue-presets">{REVENUE_PRESETS.map((preset) => <button key={preset.id} className={revenuePreset === preset.id ? "selected" : ""} onClick={() => chooseRevenuePreset(preset.id)}>{preset.label}</button>)}<button className={revenuePreset === "custom" ? "selected" : ""} onClick={() => chooseRevenuePreset("custom")}>Custom</button></div><div className="revenue-custom" suppressHydrationWarning><CalendarDays size={16} /><label>From <input aria-label="Report from date" type="date" value={revenueRange.from ?? ""} max={revenueRange.to ?? undefined} onChange={(event) => changeRevenueDate("from", event.target.value)} /></label><span>to</span><label>To <input aria-label="Report to date" type="date" value={revenueRange.to ?? ""} min={revenueRange.from ?? undefined} onChange={(event) => changeRevenueDate("to", event.target.value)} /></label></div>{earningsTab === "revenue" && !demo && can(role, "settlements.read") && <a className="btn btn-outline" href={revenueExportHref} download><Download size={16} /> Export CSV</a>}{(revenueBusy || itemReportBusy || analyticsBusy) && !demo && <span className="revenue-updating">Updating…</span>}</div>}
        {earningsTab === "overview" && <>{!demo && can(role, "settlements.read") && ["error", "throttled", "truncated"].includes(stats.settlementSync.status) && <div className="approval-banner"><Info size={18} /><div><strong>{stats.settlementSync.status === "truncated" ? "Settlement history is capped" : stats.settlementSync.status === "throttled" ? "Settlements were refreshed recently" : "Settlements could not be refreshed"}</strong><span>{stats.settlementSync.message ?? "Showing the last saved records."}</span></div>{stats.settlementSync.canRetry && <button disabled={settlementBusy} onClick={() => void refreshSettlements()}>{settlementBusy ? "Retrying…" : "Retry"}</button>}</div>}<div className="earnings-grid"><Metric icon={<CircleDollarSign size={21} />} tone="red" title="Gross sales today" value={money(stats.todaySales)} detail="Completed order value, before fees" /><Metric icon={<CheckCircle2 size={21} />} tone="green" title="Completed today" value={String(stats.completedToday)} detail="Orders marked completed" /><Metric icon={<CreditCard size={21} />} tone="blue" title="Net settlement" value={settlementTotals.count > 0 ? money(settlementTotals.net) : "—"} detail={settlementTotals.count > 0 ? "Confirmed in Marketplace settlements" : "No confirmed settlement records yet"} /><Metric icon={<ArrowDownRight size={21} />} tone="amber" title="Settlements" value={String(settlementTotals.count).padStart(2, "0")} detail={stats.settlementSync.status === "error" ? "Showing last saved records" : stats.settlementSync.lastSyncedAt ? `Synced ${stats.settlementSync.lastSyncedAt.slice(11, 16)} UTC` : "Awaiting Marketplace settlement records"} /></div><div className="earnings-columns"><section className="panel earnings-panel"><div className="section-heading"><div><h3>How earnings work</h3><p>Sales and settlement are not the same thing.</p></div><span className="settings-icon"><CircleDollarSign size={20} /></span></div><div className="earnings-line"><span>Gross completed order value today</span><strong>{money(stats.todaySales)}</strong></div><div className="earnings-line"><span>Settled gross</span><strong>{settlementTotals.count > 0 ? money(settlementTotals.gross) : "—"}</strong></div><div className="earnings-line"><span>Marketplace fees & adjustments</span><strong>{settlementTotals.count > 0 ? money(settlementTotals.fees + settlementTotals.adjustments) : "—"}</strong></div><div className="earnings-line"><span>Refunds</span><strong>{settlementTotals.count > 0 ? money(settlementTotals.refunds) : "—"}</strong></div><div className="earnings-line total"><span>Net settlement</span><strong>{settlementTotals.count > 0 ? money(settlementTotals.net) : "Not available"}</strong></div><div className="info-box">{stats.settlementSync.status === "error" ? stats.settlementSync.message : settlementTotals.count > 0 ? "Amounts come from authoritative Marketplace settlement records, not estimates." : demo ? "Sample settlements are not included. Connect a Marketplace listing to see real settlement records." : "Marketplace settlement records will appear here after the first completed order is captured."}</div></section><section className="panel earnings-panel"><div className="section-heading"><div><h3>Settlement history</h3><p>Net records mirrored from Marketplace settlements.</p></div></div>{stats.settlements.length ? stats.settlements.map((settlement) => <div className="earnings-line" key={settlement.id}><span>#{settlement.marketplaceOrderId || settlement.orderNumber} · {settlement.status} · {new Date(settlement.paidAt ?? settlement.createdAt).toISOString().slice(0, 10)}</span><strong>{money(settlement.netAmount)}</strong></div>) : <div className="settlement-empty"><CreditCard size={24} /><strong>No settlement records yet</strong><span>{demo ? "Connect a Marketplace listing to see real settlement records." : "Settlement records will appear after Marketplace captures an order."}</span></div>}</section></div></>}
        {earningsTab === "revenue" && <>
          {revenueError && <div className="approval-banner"><Info size={18} /> {revenueError}</div>}
          <div className="panel revenue-hero"><div className="revenue-primary"><span>Total revenue</span><strong>{revenueForView ? money(revenueForView.grossSales) : "—"}</strong><small suppressHydrationWarning>{revenueLabel} · gross completed sales, before fees</small></div><div className="revenue-divider" /><div className="revenue-secondary"><span>Net after fees</span><strong>{revenueForView ? money(revenueForView.netPaid) : "—"}</strong><small>Marketplace-confirmed net after fees in the same period</small></div></div>
          <div className="earnings-grid revenue-stats"><Metric icon={<CheckCircle2 size={21} />} tone="green" title="Completed orders" value={revenueForView ? String(revenueForView.completedOrders) : "—"} detail="Orders completed in this range" /><Metric icon={<CalendarDays size={21} />} tone="blue" title="Average order value" value={revenueForView && revenueForView.completedOrders ? money(Math.round(revenueForView.grossSales / revenueForView.completedOrders)) : "—"} detail="Gross sales ÷ completed orders" /><Metric icon={<CreditCard size={21} />} tone="red" title="Settlement records" value={revenueForView ? String(revenueForView.paidSettlements).padStart(2, "0") : "—"} detail="Marketplace settlement records in this range" /></div>
          <div className="info-box">{demo ? "Demo revenue is calculated from completed sample orders. Connect a Marketplace listing to see real totals." : "Revenue is calculated by Marketplace from completed orders and confirmed payments, not from the settlement records shown in Overview."}</div>
        </>}
        {earningsTab === "items" && <>
          {itemReportError && <div className="approval-banner"><Info size={18} /> {itemReportError}</div>}
          <div className="earnings-grid revenue-stats"><Metric icon={<PackageCheck size={21} />} tone="green" title="Units sold" value={itemReportForView ? String(itemReportForView.unitsSold) : "—"} detail="Item quantities in this range" /><Metric icon={<CircleDollarSign size={21} />} tone="red" title="Item sales" value={itemReportForView ? money(itemReportForView.grossSales) : "—"} detail="Gross line value including modifiers" /><Metric icon={<UtensilsCrossed size={21} />} tone="blue" title="Items sold" value={itemReportForView ? String(itemReportForView.itemsSold) : "—"} detail="Distinct menu items in this range" /></div>
          <div className="panel item-report"><div className="section-heading"><div><h3>Best-selling items</h3><p>Ranked by gross sales in the selected period.</p></div><span className="settings-icon"><UtensilsCrossed size={20} /></span></div>
            {itemReportForView && itemReportForView.items.length ? <div className="item-report-table"><div className="item-report-head"><span>Item</span><span>Orders</span><span>Units</span><span>Sales</span></div>{itemReportForView.items.map((row) => <div className="item-report-row" key={row.itemId ?? row.name}><span><strong>{row.name}</strong></span><span>{row.orders}</span><span>{row.unitsSold}</span><span><strong>{money(row.grossSales)}</strong></span></div>)}</div> : <Empty icon={<UtensilsCrossed size={25} />} title="No item sales yet" text="Completed orders with item lines will appear here for the selected range." />}
          </div>
          <div className="info-box">{demo ? "Demo item sales are calculated from the items in your completed sample orders." : "Item sales are calculated by Marketplace from completed order snapshots, including modifier charges. Renamed or removed menu items still show the name customers ordered."}</div>
        </>}
        {earningsTab === "payments" && <>
          {paymentError && <div className="approval-banner"><Info size={18} /> {paymentError}</div>}
          {demo ? <div className="info-box">Online payment attempts will appear here once you leave demo mode.</div>
            : paymentInbox && !paymentInbox.available ? <div className="info-box">{paymentInbox.notice}</div>
              : <>
                <div className="earnings-grid revenue-stats">
                  <Metric icon={<Clock3 size={21} />} tone="amber" title="Awaiting payment" value={String(paymentInbox?.counts.created ?? 0)} detail="Authorisation received, not captured" />
                  <Metric icon={<CreditCard size={21} />} tone="blue" title="Authorised" value={String(paymentInbox?.counts.authorized ?? 0)} detail="Ready to be confirmed" />
                  <Metric icon={<X size={21} />} tone="red" title="Failed" value={String(paymentInbox?.counts.failed ?? 0)} detail="Declined or expired attempts" />
                  <Metric icon={<CheckCircle2 size={21} />} tone="green" title="Paid" value={String(paymentInbox?.counts.paid ?? 0)} detail="Confirmed attempts" />
                </div>
                <div className="panel item-report"><div className="section-heading"><div><h3>Payment attempts</h3><p>Local online payments and confirmations for this outlet.</p></div><div className="finance-actions">{!demo && paymentInbox?.available && can(role, "payments.write") && <button className="btn btn-primary" onClick={() => setCheckoutOrderId("")}><CreditCard size={15} /> Start online payment</button>}<span className="settings-icon"><CreditCard size={20} /></span></div></div>
                  {paymentInbox?.attempts.length ? <div className="item-report-table">
                    <div className="item-report-head"><span>Order</span><span>Reference</span><span>Status</span><span>Amount</span><span /></div>
                    {paymentInbox.attempts.map((attempt) => <div className="item-report-row" key={attempt.id}>
                      <span><strong>#{attempt.orderNumber}</strong><small>{attempt.customerName}</small></span>
                      <span>{attempt.providerReference || "—"}</span>
                      <span>{PAYMENT_STATE_LABEL[attempt.status]}{attempt.failureMessage && <small title={attempt.failureCode}>{attempt.failureMessage}</small>}</span>
                      <span><strong>{money(attempt.amountPaise)}</strong></span>
                      <span className="finance-actions">{attempt.status === "failed" && can(role, "payments.write") && <button className="btn btn-outline" onClick={() => setCheckoutOrderId(attempt.orderId)}>Retry online</button>}{["created", "authorized", "failed"].includes(attempt.status) && can(role, "payments.write") && <button className="btn btn-outline" disabled={!!paymentConfirmBusy} onClick={() => void confirmPayment(attempt)}>{paymentConfirmBusy === attempt.id ? "Confirming…" : "Confirm"}</button>}</span>
                    </div>)}
                  </div> : <Empty icon={<CreditCard size={25} />} title="No payment attempts yet" text="Signed payment events and manual confirmations will appear here." />}
                  {paymentInbox?.truncated && <div className="info-box">Showing the latest 50 attempts.</div>}
                </div>
                <div className="info-box">This ledger covers unpaired outlets only. Connected outlets are managed by Savour Marketplace; use the settlement feed for confirmed money.</div>
              </>}
          {paymentBusy && <span className="revenue-updating">Updating…</span>}
        </>}
        {earningsTab === "insights" && <>
          {analyticsError && <div className="approval-banner"><Info size={18} /> {analyticsError}</div>}
          {analyticsForView ? <>
            <div className="earnings-grid revenue-stats">
              <Metric icon={<CheckCircle2 size={21} />} tone="green" title="Completed orders" value={String(analyticsForView.summary.completedOrders)} detail="Completed orders in this range" />
              <Metric icon={<CircleDollarSign size={21} />} tone="red" title="Gross sales" value={money(analyticsForView.summary.grossSales)} detail="Completed order value, before fees" />
              <Metric icon={<CalendarDays size={21} />} tone="blue" title="Average order value" value={analyticsForView.summary.completedOrders ? money(Math.round(analyticsForView.summary.grossSales / analyticsForView.summary.completedOrders)) : "—"} detail="Gross sales ÷ completed orders" />
            </div>
            <BiDashboard report={analyticsForView} />
            {analyticsForView.kpis ? <>
              <div className="earnings-grid revenue-stats">
                <Metric icon={<ShoppingBag size={21} />} tone="blue" title="Orders placed" value={String(analyticsForView.kpis.ordersPlaced)} detail="Orders created in this range" />
                <Metric icon={<CheckCircle2 size={21} />} tone="green" title="Completion rate" value={analyticsForView.kpis.ordersPlaced ? `${analyticsForView.kpis.completionRate}%` : "—"} detail="Completed ÷ orders placed" />
                <Metric icon={<BadgePercent size={21} />} tone="amber" title="Discounts given" value={money(analyticsForView.kpis.discountsGiven)} detail="Discounts on completed orders" />
                <Metric icon={<CreditCard size={21} />} tone="red" title="Failed payments" value={String(analyticsForView.kpis.failedPayments)} detail="Orders with a failed payment" />
              </div>
              <div className="analytics-tables">
                <AnalyticsTable title="Daily performance" subtitle={`Orders placed by day${analyticsForView.truncated ? " · showing the latest 100 days" : ""}`} icon={analyticsDailyIcon} columns={analyticsDailyColumns} rows={analyticsRows?.daily ?? emptyAnalyticsRows} emptyTitle="No orders in this range" emptyText="Orders placed in the selected period will appear here." />
                <AnalyticsTable title="Fulfilment mix" subtitle="How orders were fulfilled" icon={analyticsFulfilmentIcon} columns={analyticsFulfilmentColumns} rows={analyticsRows?.fulfilment ?? emptyAnalyticsRows} emptyTitle="No fulfilment data" emptyText="Orders in the selected period will appear here." />
                <AnalyticsTable title="Payment status" subtitle="Payment state of orders placed" icon={analyticsPaymentIcon} columns={analyticsPaymentColumns} rows={analyticsRows?.payments ?? emptyAnalyticsRows} emptyTitle="No payment data" emptyText="Orders in the selected period will appear here." />
                <AnalyticsTable title="Offer codes" subtitle="Discounts on completed orders" icon={analyticsOfferIcon} columns={analyticsOfferColumns} rows={analyticsRows?.offers ?? emptyAnalyticsRows} emptyTitle="No offers used" emptyText="Completed orders that redeemed a code will appear here." />
              </div>
            </> : <div className="info-box">{analyticsForView.notice}</div>}
          </> : analyticsError ? null : <div className="info-box">Loading analytics…</div>}
          <div className="info-box">{demo ? "Demo analytics are calculated from the sample orders in this workspace." : "Totals follow the Revenue tab (completion date). Tables group orders by placement date in India Standard Time."}</div>
        </>}
        <FinanceTabs active={earningsTab} role={role} demo={demo} businessId={business?.id} epoch={dataEpoch} onChanged={financeChanged} notify={setToast} />
      </>}
        {page === "service" && <>
          <div className="page-intro"><div><div className="eyebrow">WHERE &amp; WHEN YOU SERVE <span>✳</span></div><h1>Service area &amp; hours</h1><p>Set your map pin, delivery area, weekly hours and time-slot menus in one place.</p></div><button className="btn btn-outline" onClick={() => navigate("more")}>Business settings</button></div>
          {!can(role, "settings.write") ? <Empty icon={<ShieldCheck size={25} />} title="Read-only access" text={`Your ${ROLE_LABELS[role].toLowerCase()} role cannot change service settings.`} /> : business ? <ServiceSettings key={business.id} business={business} items={items} onSave={saveSettings} /> : <Empty icon={<MapPin size={25} />} title="Finish setting up" text="Add your business details before configuring its service area." action={<button className="btn btn-primary" onClick={() => setSetupOpen(true)}>Continue setup</button>} />}
        </>}
        {page === "compliance" && business && <Compliance key={business.id} business={business} role={role} demo={demo} onToast={setToast} onChanged={() => setDataEpoch((n) => n + 1)} />}
        {page === "more" && <><div className="page-intro"><div><div className="eyebrow">MAKE IT YOURS <span>✳</span></div><h1>Business settings</h1><p>Manage the details that keep this outlet running.</p></div><div className="settings-actions">{!demo && role === "owner" && <button className="btn btn-outline" onClick={() => setAddOutletOpen(true)}><Plus size={16} /> Add outlet</button>}{user && <button className="btn btn-outline" onClick={signOut}><LogOut size={16} /> Sign out</button>}</div></div>{!can(role, "settings.write") ? <Empty icon={<ShieldCheck size={25} />} title="Read-only access" text={`Your ${ROLE_LABELS[role].toLowerCase()} role cannot change business settings.`} /> : business ? <BusinessSettings key={business.id} business={business} onSave={saveSettings} demo={demo} /> : <Empty icon={<Store size={25} />} title="Finish setting up" text="Add your business details to manage your workspace." action={<button className="btn btn-primary" onClick={() => setSetupOpen(true)}>Continue setup</button>} />}</>}
        <footer className="page-footer"><span>Made for the people behind the plate <span>♥</span></span><span>© Savour Partner</span></footer>
      </div>
    </main>
    <nav className="bottom-nav" aria-label="Mobile navigation">{visiblePrimaryNav.map(({ id, label, icon: Icon }) => <button key={id} className={page === id ? "active" : ""} onClick={() => navigate(id)}><span><Icon size={21} strokeWidth={page === id ? 2.3 : 1.8} />{id === "orders" && stats.counts.new > 0 && <i />}</span><small>{label}</small></button>)}<button className={overflowActive ? "active" : ""} aria-expanded={overflowOpen} onClick={() => setOverflowOpen(!overflowOpen)}><span><LayoutGrid size={21} strokeWidth={1.8} /></span><small>{vendor ? "Settings" : "More"}</small></button></nav>
    {overflowOpen && <><button className="mobile-overflow-backdrop" aria-label="Close navigation menu" onClick={() => setOverflowOpen(false)} /><div className="mobile-overflow-sheet" role="group" aria-label={vendor ? "Settings" : "More"}><div className="mobile-overflow-title">{vendor ? "Settings" : "More"}</div><div className="mobile-overflow-grid">{overflowItems}</div></div></>}
    {toast && <div className="toast" role="status"><Info size={17} /> {toast}<button onClick={() => setToast("")} aria-label="Dismiss"><X size={15} /></button></div>}
    {profileOpen && <Modal title="Your account" subtitle={user?.email} onClose={() => setProfileOpen(false)}><div className="form-stack"><div className="info-box"><strong>{name}</strong><br />{vendor ? "Street vendor" : "Restaurant partner"} · {business?.approvalStatus === "approved" ? "Approved" : "Listing not live"}</div><button className="btn btn-outline full large" onClick={() => { setProfileOpen(false); navigate("more"); }}><Settings2 size={16} /> Business details & hours</button>{user && !user.emailVerified && <button className="btn btn-outline full large" onClick={() => { setProfileOpen(false); void resendVerification(); }}><Mail size={16} /> Resend verification email</button>}<button className="btn btn-outline full large" onClick={() => { setProfileOpen(false); setPasswordOpen(true); }}><KeyRound size={16} /> Change password</button><button className="btn btn-outline full large" onClick={() => { setProfileOpen(false); void signOut(); }}><LogOut size={16} /> Sign out</button><button className="btn btn-outline full large" onClick={() => { setProfileOpen(false); void signOutEverywhere(); }}><LogOut size={16} /> Sign out of all devices</button></div></Modal>}
    {accountOpen && <AccountModal onClose={() => setAccountOpen(false)} onSuccess={activate} />}
    {passwordOpen && <PasswordModal onClose={() => setPasswordOpen(false)} onSuccess={() => { setPasswordOpen(false); setToast("Password changed. Other devices were signed out."); }} />}
    {setupOpen && <SetupModal initial={business && !demo ? business : null} onClose={() => setSetupOpen(false)} onBusiness={(value) => { setBusiness(value); setDemo(false); }} />}
    {addOutletOpen && <SetupModal createNew initial={null} onClose={() => { setAddOutletOpen(false); void refreshAfterOutlet(); }} onBusiness={() => { void refreshAfterOutlet(); }} />}
    {menuDialog && <MenuModal item={menuDialog.item} vendor={!!vendor} groups={modifierGroups} onClose={() => setMenuDialog(null)} onSave={saveMenu} />}
    {modifierGroupDialog && <ModifierGroupModal group={modifierGroupDialog.group} onClose={() => setModifierGroupDialog(null)} onSave={saveModifierGroup} />}
    {menuImportOpen && <MenuImportModal onClose={() => setMenuImportOpen(false)} onApplied={(result) => { setMenuImportOpen(false); setToast(`Menu replaced. Revision ${result.revision}.`); setCatalogEpoch((n) => n + 1); }} />}
    {pauseOpen && business && can(role, "orders.pause") && <Modal title="Pause new orders" subtitle="Stop incoming orders for a short, auto-expiring window." onClose={() => setPauseOpen(false)}><QuickPause business={business} onSave={runQuickPause} onDone={() => setPauseOpen(false)} /></Modal>}
    {offerDialog && <OfferModal offer={offerDialog.offer} onClose={() => setOfferDialog(null)} onSave={saveOffer} />}
    {decision && <DecisionModal order={decision.order} action={decision.action} onClose={() => setDecision(null)} onConfirm={confirmOrder} />}
    {rapidoOrder && <RapidoHandoffModal order={rapidoOrder} business={business} onClose={() => setRapidoOrder(null)} onSave={saveRapidoBooking} />}
    {checkoutOrderId !== null && <PaymentCheckoutModal initialOrderId={checkoutOrderId} orders={orders} onClose={() => setCheckoutOrderId(null)} onChanged={() => { revalidateOrders(); setDataEpoch((n) => n + 1); }} notify={setToast} />}
    {fulfilmentDialog && <FulfilmentModal order={fulfilmentDialog.order} fulfilment={fulfilmentDialog.fulfilment} onClose={() => setFulfilmentDialog(null)} onConfirm={(addressText) => changeFulfilment(fulfilmentDialog.order, fulfilmentDialog.fulfilment, addressText)} />}
    {details && <Modal title={`Order #${details.orderNumber}`} subtitle={`${orderStatusLabel(details)} · ${timeAgo(details.createdAt)}`} onClose={() => setDetails(null)}><div className="detail-meta"><span>{details.fulfilment === "delivery" ? <Bike size={17} /> : <Store size={17} />}{details.fulfilment === "delivery" ? "Delivery" : "Pickup"}</span><span><CreditCard size={17} />{details.paymentStatus === "paid" ? "Paid" : "Payment pending"} · {details.paymentMethod}</span></div>{details.courierStatus && <div className="info-box"><strong>Courier update:</strong> {details.courierStatus.replaceAll("_", " ")}{details.courierTrackingId ? ` · tracking ${details.courierTrackingId}` : ""}</div>}{details.paymentReference && <div className="info-box"><strong>Payment reference:</strong> {details.paymentReference}</div>}<div className="detail-items">{details.items.map((item) => <div key={item.id}><span><b>{item.quantity} ×</b> {item.name}{item.modifiers?.length ? <small className="block muted">{item.modifiers.map((modifier) => `${modifier.quantity > 1 ? `${modifier.quantity} × ` : ""}${modifier.name}`).join(", ")}</small> : null}</span><strong>{money(item.lineTotal ?? item.quantity * item.unitPrice)}</strong></div>)}{details.discount > 0 && <div className="detail-discount"><span>Offer {details.offerCode ? `(${details.offerCode})` : "discount"}</span><strong>−{money(details.discount)}</strong></div>}<div className="detail-total"><span>Order total</span><strong>{money(details.total)}</strong></div></div>{details.deliveryAddress.trim() && <div className="info-box"><strong>{details.fulfilment === "delivery" ? "Delivery address:" : "Customer address:"}</strong> {details.deliveryAddress}</div>}{details.customerNote && <div className="info-box"><strong>Customer note:</strong> {details.customerNote}</div>}{details.prepMinutes && <p className="dialog-copy">Preparation time: {details.prepMinutes} minutes</p>}{details.rejectionReason && <p className="dialog-copy">Cancellation reason: {details.rejectionReason}</p>}{details.rating !== null && <div className="feedback-block"><div className="feedback-head"><strong>Customer review</strong><span className={`feedback-stars ${details.rating <= 2 ? "negative" : ""}`}>{"★".repeat(details.rating)}{"☆".repeat(5 - details.rating)}</span></div>{details.review ? <p className="feedback-review">“{details.review}”</p> : <p className="feedback-review muted">No written comment.</p>}<span className="feedback-date" suppressHydrationWarning>{details.feedbackAt ? `Submitted ${timeAgo(details.feedbackAt)}` : ""}</span>{details.merchantResponse ? <div className="feedback-reply-sent"><strong>Your reply</strong><p>{details.merchantResponse}</p></div> : <FeedbackReply order={details} busy={feedbackBusy === details.id} onSend={submitFeedbackReply} />}</div>}<button className="btn btn-outline full large" onClick={() => setDetails(null)}>Close details</button></Modal>}
    {notificationsOpen && <Modal title="Order notifications" subtitle="Choose how you’d like to hear about new orders." onClose={() => setNotificationsOpen(false)}><div className="notification-setting"><div><strong>Play a sound</strong><p>When a new order is detected in this workspace.</p></div><button className={`switch ${soundEnabled ? "on" : ""}`} role="switch" aria-checked={soundEnabled} onClick={() => { const next = !soundEnabled; setSoundEnabled(next); localStorage.setItem("savour-sound", next ? "on" : "off"); if (next) playAlert(); }}><span /></button></div><div className="notification-setting"><div><strong>Browser notifications</strong><p>Permission: {notificationPermission}. Availability depends on your browser.</p></div><button className="btn btn-outline" onClick={async () => { if (!("Notification" in window)) { setToast("Browser notifications aren’t supported here."); return; } const permission = await Notification.requestPermission(); setNotificationPermission(permission); }}>Enable</button></div><div className="info-box">This web workspace checks for new orders while open. Background or closed-app delivery isn’t guaranteed.</div></Modal>}
    {helpOpen && <Modal title="Here to help" subtitle="A few tips for your workspace." onClose={() => setHelpOpen(false)}><div className="help-content"><p><strong>Getting started</strong><br />Create an account, complete your business details and add your first menu item. Your listing needs approval before it can go live.</p><p><strong>Orders and connectivity</strong><br />Keep this page open and connected to receive order updates. If your connection drops, reconnect and refresh for the latest state.</p><p><strong>Need to preview the marketplace?</strong><br /><Link href="/marketplace">Visit the customer marketplace <ExternalLink size={14} /></Link></p></div></Modal>}
  </div>;
}
function Metric({ icon, tone, title, value, detail, accent = false }: { icon: React.ReactNode; tone: string; title: string; value: string; detail: string; accent?: boolean }) { return <div className="metric-card"><div className="metric-top"><span className={`metric-icon ${tone}`}>{icon}</span><ArrowUpRight size={16} className="metric-arrow" /></div><span className="metric-title">{title}</span><strong className="metric-value">{value}</strong><span className={`metric-detail ${accent ? "accent" : ""}`}>{accent && <span className="tiny-pulse" />}{detail}</span></div>; }
function Empty({ icon, title, text, action }: { icon: React.ReactNode; title: string; text: string; action?: React.ReactNode }) { return <div className="empty-state"><span>{icon}</span><strong>{title}</strong><p>{text}</p>{action}</div>; }
const AnalyticsTable = memo(function AnalyticsTable({ title, subtitle, columns, rows, icon, emptyTitle, emptyText }: { title: string; subtitle: string; columns: string[]; rows: string[][]; icon: React.ReactNode; emptyTitle: string; emptyText: string }) {
  const grid = { gridTemplateColumns: `minmax(0,1fr) repeat(${Math.max(1, columns.length - 1)}, minmax(62px, 0.7fr))` } as React.CSSProperties;
  return <section className="panel item-report"><div className="section-heading"><div><h3>{title}</h3><p>{subtitle}</p></div><span className="settings-icon">{icon}</span></div>
    {rows.length ? <div className="item-report-table"><div className="analytics-head" style={grid}>{columns.map((column) => <span key={column}>{column}</span>)}</div>{rows.map((cells, index) => <div className="analytics-row" style={grid} key={`${cells[0]}-${index}`}>{cells.map((cell, cellIndex) => <span key={cellIndex}>{cell}</span>)}</div>)}</div> : <Empty icon={icon} title={emptyTitle} text={emptyText} />}
  </section>;
});
function FeedbackReply({ order, busy, onSend }: { order: Order; busy: boolean; onSend: (order: Order, response: string) => Promise<void> }) {
  const [response, setResponse] = useState("");
  return <form className="feedback-reply" onSubmit={(event) => { event.preventDefault(); if (response.trim() && !busy) { const sent = response.trim(); void onSend(order, sent).then(() => setResponse("")); } }}>
    <label>Reply to this review<textarea maxLength={500} rows={3} required value={response} onChange={(event) => setResponse(event.target.value)} placeholder="Thank them, or explain what happened…" /></label>
    <button className="btn btn-primary" disabled={busy || !response.trim()}>{busy ? "Sending…" : "Send reply"}</button>
  </form>;
}
function ReviewReply({ review, busy, onSend }: { review: Review; busy: boolean; onSend: (review: Review, response: string) => Promise<void> }) {
  const [response, setResponse] = useState("");
  return <form className="feedback-reply" onSubmit={(event) => { event.preventDefault(); if (response.trim() && !busy) { const sent = response.trim(); void onSend(review, sent).then(() => setResponse("")); } }}>
    <label>Reply to this review<textarea maxLength={500} rows={3} required value={response} onChange={(event) => setResponse(event.target.value)} placeholder="Thank them, or explain what happened…" /></label>
    <button className="btn btn-primary" disabled={busy || !response.trim()}>{busy ? "Sending…" : "Send reply"}</button>
  </form>;
}

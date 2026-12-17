import type { AppRole, StaffRole } from "@/lib/roles";
import type { DeliveryAction, FulfilmentChannel, OrderDelivery } from "@/lib/delivery-workflow";

export type { DeliveryAction, DeliveryEvent, DeliveryState, FulfilmentChannel, OrderDelivery } from "@/lib/delivery-workflow";
import type { PaymentState } from "@/lib/payment-state";
import type { DayPart, DeliveryZone, ServicePoint, WeeklyDayHours } from "@/lib/service-config";

export type { DayPart, DeliveryZone, ServicePoint, WeeklyDayHours } from "@/lib/service-config";

export type AuthUser = { id: string; email: string; emailVerified: boolean };
export type BusinessType = "restaurant" | "vendor";
export type OrderStatus = "new" | "accepted" | "preparing" | "ready" | "out_for_delivery" | "completed" | "rejected" | "cancelled";
export type Business = {
  id: string; type: BusinessType; name: string; ownerName: string; phone: string; address: string;
  category: string; registrationDetails: string; approvalStatus: "draft" | "pending" | "approved" | "rejected";
  isOpen: boolean; pickupEnabled: boolean; deliveryEnabled: boolean; hoursEnabled: boolean;
  opensAt: string; closesAt: string; updatedAt?: string;
  /** Optional overlays on isOpen; older demo and cached records may omit them. */
  closureReason?: string; closureUntil?: string | null; scheduledLeaves?: { date: string; reason: string }[];
  /** Optional map pin, service circles, weekly schedule and time-slot menus. Older rows omit them. */
  latitude?: number | null; longitude?: number | null; deliveryRadiusMeters?: number;
  deliveryZones?: DeliveryZone[]; weeklyHours?: WeeklyDayHours[]; dayParts?: DayPart[];
};
/** Outlet shown in the switcher. `role` is specific to this outlet, not to the account. */
export type BusinessOption = {
  id: string; name: string; type: BusinessType;
  approvalStatus: Business["approvalStatus"]; isOpen: boolean;
  role: AppRole; linked: boolean;
};
export type GstRateBps = 0 | 500 | 1200 | 1800 | 2800;
/** Marketplace-owned operational tax settings for a paired outlet. */
export type GstSettings = {
  gstRegistered: boolean;
  gstin: string;
  /** Derived from the first two GSTIN characters; never accepted as a write field. */
  gstStateCode: string;
  gstRateBps: GstRateBps;
  gstInclusive: boolean;
  hsnSacCode: string;
};
export type GstSettingsInput = Omit<GstSettings, "gstStateCode">;
export type AuthResponse = {
  user: AuthUser | null;
  business: Business | null;
  role: AppRole | null;
  businesses: BusinessOption[];
  verificationRequired: boolean;
};
export type StaffMember = {
  id: string; businessId: string; userId: string; email: string; role: StaffRole;
  status: "active" | "removed"; createdAt: string; updatedAt: string;
};
export type MenuModifierOption = {
  id: string; externalId?: string; name: string; priceCents: number; isVeg: boolean; available: boolean; posSynced: boolean;
};
export type MenuModifierGroup = {
  id: string; externalId?: string; name: string; minSelect: number; maxSelect: number; isActive: boolean;
  options: MenuModifierOption[]; itemCount?: number; posSynced: boolean;
};
export type MenuItem = {
  id: string; businessId: string; externalId?: string; name: string; description: string; price: number; category: string;
  imageUrl: string; dietary: string; available: boolean; archived: boolean;
  /** Null means untracked; zero is sold out. Paired items take this from Marketplace. */
  stockQuantity: number | null;
  modifierGroupIds: string[];
  posSynced?: boolean;
};
export type OrderItem = { id: string; name: string; quantity: number; unitPrice: number; lineTotal?: number; modifiers?: { name: string; quantity: number; priceCents: number }[] };
export type Order = {
  id: string; orderNumber: number; businessId: string; customerName: string; customerNote: string;
  /** Paired-only pass-through from Marketplace; local/unpaired orders may omit it. Display and copy only. */
  customerPhone?: string;
  total: number; status: OrderStatus; fulfilment: "pickup" | "delivery"; deliveryAddress: string; paymentStatus: string;
  paymentMethod: string; prepMinutes: number | null; rejectionReason: string; createdAt: string;
  updatedAt: string; items: OrderItem[];
  rating: number | null; review: string; feedbackAt: string | null;
  merchantResponse: string; merchantRespondedAt: string | null;
  offerId: string | null; offerCode: string; discount: number;
  /** Provider-sourced state from signed webhooks; verification only, never a rider assignment claim. */
  courierStatus?: string; courierTrackingId?: string; courierUpdatedAt?: string | null;
  /** Explicit, verifiable delivery facts. Kitchen status alone never implies pickup or delivery. */
  delivery?: OrderDelivery;
  allowedActions?: DeliveryAction[];
  fulfilmentChannel?: FulfilmentChannel;
  paymentReference?: string; paymentUpdatedAt?: string | null;
};
export type SettlementStatus = "pending" | "paid" | "failed" | "reversed";
export type Settlement = {
  id: string; externalId: string; marketplaceOrderId: string; orderNumber: number | null;
  netAmount: number; grossAmount: number; commissionAmount: number; refundAmount: number; adjustmentAmount: number;
  currency: string; status: SettlementStatus; reference: string; paidAt: string | null;
  sourceUpdatedAt: string | null; createdAt: string;
};
export type SettlementSync = {
  linked: boolean;
  status: "idle" | "synced" | "throttled" | "truncated" | "error";
  lastSyncedAt: string | null;
  message?: string;
  canRetry?: boolean;
};
/** All-time paid settlement totals, independent of the latest-rows list shown in the UI. Money is in paise. */
export type SettlementTotals = {
  count: number;
  gross: number;
  fees: number;
  refunds: number;
  adjustments: number;
  net: number;
};
/** Marketplace-owned totals for the selected revenue period; money is in paise. */
export type RevenueSummary = {
  from: string | null;
  to: string | null;
  grossSales: number;
  netPaid: number;
  completedOrders: number;
  paidSettlements: number;
  currency: "INR";
};
/** A local/unpaired payment attempt shown in Earnings → Payments. */
export type PaymentAttempt = {
  id: string;
  orderId: string;
  orderNumber: number;
  customerName: string;
  providerReference: string;
  amountPaise: number;
  currency: "INR";
  status: PaymentState;
  failureCode: string;
  failureMessage: string;
  lastEventAt: string | null;
  createdAt: string;
};
/** Payment inbox for the active outlet. Paired outlets report where authoritative state lives. */
export type PaymentInbox = {
  available: boolean;
  notice: string;
  attempts: PaymentAttempt[];
  counts: Record<PaymentState, number>;
  truncated: boolean;
};

/** Money components shared by the gross → net waterfall and statements. All values are paise. */
export type MoneyBreakdown = {
  grossPaise: number;
  commissionPaise: number;
  gatewayFeePaise: number;
  taxPaise: number;
  refundPaise: number;
  adjustmentPaise: number;
  netPaise: number;
};

export type FinanceSummary = MoneyBreakdown & {
  settlementCount: number;
  statementCount: number;
  allocatedPaise: number;
  unallocatedPaise: number;
};

export type RefundRecord = {
  id: string;
  orderNumber: string;
  customerName: string;
  amountPaise: number;
  reason: string;
  status: string;
  providerRefundId: string;
  note: string;
  createdAt: string;
  settledAt: string | null;
};

export type RefundInbox = {
  available: boolean;
  notice: string;
  refunds: RefundRecord[];
  canWrite: boolean;
};

export type SettlementLineRecord = MoneyBreakdown & {
  id: string;
  settlementId: string;
  orderNumber: string;
  source: string;
  createdAt: string;
  lineVersion?: string;
  feeScheduleId?: string | null;
  sourceUpdatedAt?: string | null;
  rebuiltAt?: string | null;
  expectedNetPaise?: number;
  matchesAuthoritative?: boolean;
};

/** Frozen line amounts embedded in a generated statement. */
export type SettlementLineSnapshot = SettlementLineRecord & {
  lineVersion: string;
  feeScheduleId: string | null;
  sourceUpdatedAt: string | null;
  rebuiltAt: string | null;
};

export type SettlementLinePage = {
  lines: SettlementLineRecord[];
  count: number;
  hasMore: boolean;
  nextCursor: string | null;
};

export type StatementRecord = MoneyBreakdown & {
  id: string;
  number: string;
  periodFrom: string;
  periodTo: string;
  lineCount: number;
  status: string;
  checksum: string;
  createdAt: string;
};

export type StatementDetail = StatementRecord & { lines: SettlementLineRecord[] };

export type PayoutRecord = {
  id: string;
  reference: string;
  methodLabel: string;
  status: string;
  amountPaise: number;
  allocatedPaise: number;
  source: string;
  initiatedAt: string | null;
  completedAt: string | null;
  createdAt: string;
};

export type PayoutInbox = { available: boolean; notice: string; payouts: PayoutRecord[]; summary: { totalPaise: number; completedPaise: number; unallocatedPaise: number } };

export type PayoutCycle = "DAILY" | "T1" | "T2" | "WEEKLY";

export type PayoutSchedule = {
  id: number;
  restaurantId: number;
  cycle: PayoutCycle;
  weeklyDay: string;
  status: string;
  version: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  approvedBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PayoutScheduleRequest = {
  id: number;
  restaurantId: number;
  currentScheduleId: number | null;
  requestedCycle: PayoutCycle;
  requestedWeeklyDay: string | null;
  requestedEffectiveAt: string | null;
  requestedBy: string;
  reason: string | null;
  idempotencyKey: string;
  decision: string | null;
  decisionReason: string | null;
  eligibilitySnapshot: Record<string, unknown>;
  policyVersion: string | null;
  reviewedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
};

export type PayoutBatch = {
  id: string;
  restaurantId: number;
  reference: string;
  idempotencyKey: string;
  cycle: PayoutCycle;
  status: string;
  periodStart: string;
  periodEnd: string;
  targetProcessingDate: string | null;
  actualProcessingDate: string | null;
  batchType: string;
  grossCents: number;
  commissionCents: number;
  refundCents: number;
  adjustmentCents: number;
  netCents: number;
  lineCount: number;
  checksum: string;
  approvedAt: string | null;
  paidAt: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  scheduleId: number | null;
  scheduleVersion: number | null;
  createdAt: string;
  updatedAt: string;
};

export type PayoutBatchLine = {
  id: number;
  batchId: string;
  settlementExternalId: string;
  marketplaceOrderId: string;
  grossCents: number;
  commissionCents: number;
  refundCents: number;
  adjustmentCents: number;
  netCents: number;
  currency: string;
  capturedAt: string;
  settlementVersion: number | null;
  reservedPaise: number;
  allocatedPaise: number;
  createdAt: string;
};

export type PayoutBalance = {
  pending: number;
  available: number;
  reserved: number;
  processing: number;
  lifetimeSettled: number;
};

export type ReconciliationExceptionRecord = {
  id: string;
  kind: string;
  severity: string;
  status: string;
  detail: string;
  expectedPaise: number;
  actualPaise: number;
  orderNumber: string | null;
  createdAt: string;
};

export type ReconciliationRunRecord = {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  orderCount: number;
  paymentCount: number;
  settlementCount: number;
  payoutCount: number;
  exceptionCount: number;
};

export type ReconciliationReportDto = {
  available: boolean;
  notice: string;
  latestRun: ReconciliationRunRecord | null;
  exceptions: ReconciliationExceptionRecord[];
  counts: Record<string, number>;
  summary: { matchedSettlements: number; allocatedSettlements: number; openExceptions: number };
};

export type FeeScheduleDto = {
  id: string | null;
  scope: string;
  effectiveFrom: string;
  commissionBps: number;
  platformFixedPaise: number;
  gatewayBps: number;
  gatewayFixedPaise: number;
  gstBps: number;
  active: boolean;
  inherited: boolean;
};

/** One menu item's sales in the selected range; money is in paise. */
export type ItemAnalyticsRow = {
  itemId: string | null;
  name: string;
  unitsSold: number;
  grossSales: number;
  orders: number;
};
/** Paired reports come from Marketplace; unpaired/demo reports use local order lines. */
export type ItemAnalytics = {
  from: string | null;
  to: string | null;
  items: ItemAnalyticsRow[];
  unitsSold: number;
  grossSales: number;
  itemsSold: number;
  currency: "INR";
};
/** Order-level analytics for a range; money is in paise. Placement and completion dates are deliberately distinct. */
export type AdvancedKpis = {
  ordersPlaced: number;
  completionRate: number;
  discountsGiven: number;
  failedPayments: number;
};
export type AnalyticsDailyRow = { date: string; orders: number; completed: number; grossSales: number; discounts: number };
export type AnalyticsGroupRow = { label: string; orders: number; completed: number; grossSales: number };
export type AnalyticsOfferRow = { code: string; redemptions: number; discountGiven: number; grossSales: number };
/** Today's snapshot, grouped by the same India Standard Time day used by Revenue. */
export type AnalyticsToday = {
  date: string;
  revenue: number;
  completedOrders: number;
  ordersPlaced: number;
  averageOrderValue: number;
  completionRate: number;
};
export type AnalyticsHourRow = { hour: number; label: string; orders: number; completed: number; grossSales: number };
export type AnalyticsProductRow = {
  name: string;
  unitsSold: number;
  grossSales: number;
  orders: number;
  avgPrepMinutes: number | null;
};
export type AnalyticsReasonRow = { reason: string; orders: number; lostValue: number };
export type AnalyticsRepeat = {
  customers: number;
  repeatCustomers: number;
  repeatOrders: number;
  repeatRate: number;
  basis: string;
};
export type AnalyticsDeliveryRow = {
  label: string;
  orders: number;
  completed: number;
  cancelled: number;
  completionRate: number;
};
export type AnalyticsProfitability = {
  grossSales: number;
  discounts: number;
  commission: number;
  refunds: number;
  adjustments: number;
  netPaid: number;
  netAfterFees: number;
  source: "settlements" | "revenue" | "none";
};
export type AnalyticsComparisonRow = {
  label: string;
  current: number;
  previous: number;
  changePct: number | null;
  money: boolean;
};
/**
 * Order-level business intelligence for a range. Money stays in paise; every
 * breakdown is derived from order facts while the headline totals stay
 * Marketplace-owned for paired outlets.
 */
export type AdvancedAnalytics = {
  from: string | null;
  to: string | null;
  currency: "INR";
  source: "local" | "marketplace";
  /** Same definition as the Revenue tab (completion date), so the two views agree. */
  summary: RevenueSummary;
  kpis: AdvancedKpis | null;
  daily: AnalyticsDailyRow[];
  fulfilment: AnalyticsGroupRow[];
  payments: AnalyticsGroupRow[];
  offers: AnalyticsOfferRow[];
  today: AnalyticsToday;
  hourly: AnalyticsHourRow[];
  products: AnalyticsProductRow[];
  /** Lowest-unit products from the full menu, including items with zero sales. */
  slowMovers: AnalyticsProductRow[];
  cancellations: AnalyticsReasonRow[];
  repeat: AnalyticsRepeat;
  delivery: AnalyticsDeliveryRow[];
  profitability: AnalyticsProfitability;
  comparison: AnalyticsComparisonRow[];
  comparisonLabel: string | null;
  ordersTruncated: boolean;
  notice?: string;
  truncated?: boolean;
};
export type Overview = {
  counts: Record<OrderStatus, number>;
  todaySales: number; todayOrders: number; completedToday: number; latestNewOrderId?: string | null;
  settlements: Settlement[];
  settlementSync: SettlementSync;
  settlementTotals: SettlementTotals;
  feedback: FeedbackSummary;
};
/** `available` is false for connected listings whose Marketplace does not publish feedback metrics. */
export type FeedbackSummary = {
  available: boolean;
  windowDays: number;
  averageRating: number | null;
  reviewCount: number;
  badOrders: number;
  pendingReplies: number;
};
/** A review row in the merchant inbox. For paired listings this is Marketplace-owned. */
export type Review = {
  orderCode: string;
  rating: number | null;
  review: string;
  feedbackAt: string | null;
  merchantResponse: string;
  merchantRespondedAt: string | null;
};
export type ReviewTheme = { key: string; label: string; count: number; averageRating: number | null };
export type ReviewInbox = { reviews: Review[]; summary: FeedbackSummary; themes: ReviewTheme[] };
export type DiscountType = "percent" | "flat";
/** Merchant view, including performance totals aggregated from redeemed orders. */
export type Offer = {
  id: string; businessId: string; code: string; title: string; description: string;
  discountType: DiscountType; value: number; minOrder: number; maxDiscount: number | null;
  startsAt: string | null; endsAt: string | null; usageLimit: number | null;
  active: boolean; archived: boolean; createdAt: string; updatedAt: string;
  redemptions: number; discountGiven: number; influencedGross: number;
};
export type OfferInput = {
  code: string; title: string; description: string; discountType: DiscountType;
  value: number; minOrder: number; maxDiscount: number | null;
  startsAt: string | null; endsAt: string | null; usageLimit: number | null; active: boolean;
};
/** Only non-sensitive promotion details are published on the public menu. */
export type PublicOffer = {
  code: string; title: string; description: string; discountType: DiscountType;
  value: number; minOrder: number; maxDiscount: number | null;
  startsAt: string | null; endsAt: string | null;
};

// Compliance Phase 3 DTOs. All amounts are paise and all timestamps are ISO strings.
export type ComplianceStatus = "not_submitted" | "submitted" | "expired" | "needs_attention" | "not_applicable";
export type TaxRegime = "unregistered" | "regular" | "composition";
export type ComplianceDocumentKind = "kyc_identity" | "kyc_address" | "fssai_license" | "gst_registration" | "pan_card" | "bank_proof";
export type ComplianceAdvisory = {
  key: string;
  label: string;
  detail: string;
  severity: "info" | "warning";
};
export type ComplianceAgreementView = {
  version: string;
  title: string;
  body: string;
  contentHash: string;
  effectiveAt: string;
  accepted: boolean;
  acceptedAt: string | null;
};
export type ComplianceSummary = {
  legalName: string;
  entityType: string;
  gstin: string;
  pan: string;
  taxRegime: TaxRegime;
  taxInclusive: boolean;
  defaultTaxRateBps: number;
  fssaiNumber: string;
  fssaiExpiresAt: string | null;
  kycStatus: ComplianceStatus;
  fssaiStatus: ComplianceStatus;
  taxStatus: ComplianceStatus;
  payoutStatus: string;
  payoutMethodLabel: string;
  payoutReference: string;
  payoutSyncedAt: string | null;
  paired: boolean;
  advisories: ComplianceAdvisory[];
  agreement: ComplianceAgreementView;
};
export type ComplianceDocumentDto = {
  id: string;
  kind: ComplianceDocumentKind;
  label: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  sha256: string;
  status: string;
  expiresAt: string | null;
  createdAt: string;
  uploadedBy: string | null;
};
export type ComplianceOverview = {
  compliance: ComplianceSummary;
  documents: ComplianceDocumentDto[];
  limits: { maxDocumentBytes: number; allowedContentTypes: string[] };
};
export type PayoutStatus = "not_configured" | "pending" | "configured" | "verified" | "action_required";
export type RemotePayout = {
  status: PayoutStatus;
  methodLabel: string;
  reference: string;
  updatedAt: string;
};
export type CompliancePayoutView = {
  available: boolean;
  authoritative: boolean;
  status: string;
  methodLabel: string;
  reference: string;
  syncedAt: string | null;
  message: string;
};
export type InvoiceSource = "marketplace" | "proforma";
export type InvoiceStatus = "issued" | "proforma" | "cancelled" | "void";
export type TaxInvoiceDto = {
  id: string;
  businessId: string;
  invoiceNumber: string;
  source: InvoiceSource;
  externalId: string;
  orderId: string;
  recipientName: string;
  recipientGstin: string;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalAmount: number;
  currency: string;
  status: InvoiceStatus;
  issuedAt: string;
  sourceUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
export type RemoteInvoice = {
  externalId: string;
  invoiceNumber: string;
  orderId: string;
  recipientName: string;
  recipientGstin: string;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalAmount: number;
  currency: string;
  status: InvoiceStatus;
  issuedAt: string;
  updatedAt: string;
};
export type ComplianceInput = {
  legalName?: string;
  entityType?: string;
  gstin?: string;
  pan?: string;
  taxRegime?: TaxRegime;
  taxInclusive?: boolean;
  defaultTaxRateBps?: number;
  fssaiNumber?: string;
  fssaiExpiresAt?: string | null;
};

const moneyWholeRupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const moneyPaiseRupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
export const money = (amount: number) => (amount % 100 ? moneyPaiseRupees : moneyWholeRupees).format(amount / 100);

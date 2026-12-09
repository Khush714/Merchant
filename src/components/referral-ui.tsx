"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Gift, RefreshCw, Sparkles, Ticket, Users, X } from "lucide-react";
import { isReferralCode, type ReferralRewardDto, type ReferralSummary } from "@/lib/referral";
import { money } from "@/lib/types";

const PAIRED_MESSAGE = "Invites aren’t available for paired kitchens. This outlet is managed by its marketplace partner.";
const STATUS_LABEL: Record<ReferralRewardDto["status"], string> = { active: "Ready to use", redeemed: "Used", expired: "Expired", void: "Unavailable" };

type ReferralResponse = { status: number; data?: ReferralSummary; error?: string };

function isUuidLike(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function referralStorageKey(businessId: string): string {
  return `savour-referral:${businessId}`;
}

export function inviteStorageKey(businessId: string): string {
  return `savour-referral-invite:${businessId}`;
}

/** Only a valid 64-hex code from this browser's own storage reaches checkout. */
export function readReferralCode(businessId?: string | null): string {
  if (!businessId || typeof window === "undefined") return "";
  try {
    const saved = localStorage.getItem(referralStorageKey(businessId));
    return isReferralCode(saved) ? saved : "";
  } catch { return ""; }
}

export function readSavedInviteCode(businessId?: string | null): string {
  if (!businessId || typeof window === "undefined") return "";
  try {
    const saved = localStorage.getItem(inviteStorageKey(businessId));
    return isReferralCode(saved) ? saved : "";
  } catch { return ""; }
}

export function saveInviteCode(businessId: string, code: string): void {
  if (typeof window === "undefined" || !isReferralCode(code)) return;
  try { localStorage.setItem(inviteStorageKey(businessId), code); } catch { /* Private browsing can block storage. */ }
}

function clearSavedInviteCode(businessId: string): void {
  try { localStorage.removeItem(inviteStorageKey(businessId)); } catch { /* Ignore blocked storage. */ }
}

export function isReferralRewardCode(code?: string | null): boolean {
  return typeof code === "string" && code.trim().toUpperCase().startsWith("REF-");
}

async function requestSummary(token: string, businessId: string, options: { method?: "GET" | "POST"; rotate?: boolean; code?: string } = {}): Promise<ReferralResponse> {
  const rotate = options.rotate === true;
  const savedCode = options.code && isReferralCode(options.code) ? options.code : "";
  try {
    const response = options.method === "POST"
      ? await fetch("/api/marketplace/referrals", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, businessId, ...(savedCode ? { code: savedCode } : {}), ...(rotate ? { rotate: true } : {}) }) })
      : await fetch(`/api/marketplace/referrals?token=${encodeURIComponent(token)}&businessId=${encodeURIComponent(businessId)}${savedCode ? `&code=${encodeURIComponent(savedCode)}` : ""}`, { cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { status: response.status, error: typeof data.error === "string" ? data.error : undefined };
    return { status: response.status, data: data as ReferralSummary };
  } catch (err) {
    return { status: 0, error: err instanceof Error ? err.message : "Could not reach the invite service." };
  }
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "soon";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function ReferralPanel({ open, businessId, businessName, token, onClose, onSelectReward }: {
  open: boolean;
  businessId?: string | null;
  businessName?: string | null;
  token: string;
  onClose: () => void;
  onSelectReward: (code: string) => void;
}) {
  const [summary, setSummary] = useState<ReferralSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  const applySummary = useCallback((result: ReferralResponse, fallback: string) => {
    if (result.status === 409) { setError(PAIRED_MESSAGE); return; }
    if (!result.data) { setError(result.error || fallback); return; }
    setSummary(result.data);
    // Only the browser keeps the raw code; the server stores its hash.
    if (businessId) {
      if (result.data.invite) saveInviteCode(businessId, result.data.invite.code);
      else clearSavedInviteCode(businessId);
    }
  }, [businessId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    /* eslint-disable react-hooks/set-state-in-effect */
    setSummary(null);
    setError("");
    setNotice("");
    setCopied(false);
    setConfirmRotate(false);
    /* eslint-enable react-hooks/set-state-in-effect */
    if (!businessId || !token) { setLoading(false); return; }
    setLoading(true);
    void requestSummary(token, businessId, { code: readSavedInviteCode(businessId) }).then((result) => {
      if (cancelled) return;
      setLoading(false);
      applySummary(result, "Could not load your invites.");
    });
    return () => { cancelled = true; };
  }, [open, businessId, token, applySummary]);

  useEffect(() => { if (open) closeRef.current?.focus(); }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const invite = summary?.invite;
  const rewards = summary?.rewards ?? [];

  function retry() {
    if (!businessId || !token) return;
    setError("");
    setLoading(true);
    void requestSummary(token, businessId, { code: readSavedInviteCode(businessId) }).then((result) => { setLoading(false); applySummary(result, "Could not load your invites."); });
  }

  async function copyLink() {
    if (!invite?.link) return;
    try {
      await navigator.clipboard.writeText(invite.link);
      setCopied(true);
      setNotice("Invite link copied.");
    } catch {
      setCopied(false);
      setNotice("Automatic copy isn’t available. Select the link and copy it manually.");
    }
  }

  async function createLink(rotate: boolean) {
    if (!businessId || !token || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setConfirmRotate(false);
    const result = await requestSummary(token, businessId, { method: "POST", rotate, code: readSavedInviteCode(businessId) });
    setBusy(false);
    applySummary(result, rotate ? "Could not create a new link." : "Could not create your invite link.");
    if (!result.data?.invite) return;
    setCopied(false);
    setNotice(rotate ? "New link ready. The old link no longer works." : "Your invite link is ready to share.");
  }

  function applyReward(reward: ReferralRewardDto) {
    if (reward.status !== "active") return;
    onSelectReward(reward.code.toUpperCase());
    onClose();
  }

  return <div className="referral-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="referral-panel" role="dialog" aria-modal="true" aria-labelledby="referral-heading">
      <div className="referral-panel-head">
        <div>
          <span className="eyebrow">SHARE THE GOOD STUFF</span>
          <h2 id="referral-heading">{businessName ? `Invite friends to ${businessName}` : "Invite your friends"}</h2>
        </div>
        <button ref={closeRef} className="icon-button" aria-label="Close invites" onClick={onClose}><X size={18} /></button>
      </div>
      <div className="referral-scroll">
        <div className="referral-hero">
          <span className="eyebrow">A LITTLE THANK YOU</span>
          <h3>Invite a friend. Get ₹100 off.</h3>
          <p>When their first order is completed, you get ₹100 off your next order (minimum ₹200, valid 30 days).</p>
          <span className="referral-hero-note">Your reward appears after their order is completed.</span>
          <span className="referral-orb" aria-hidden="true">
            <span className="referral-orb-ring" />
            <span className="referral-orb-core"><Gift size={32} /></span>
            <Sparkles className="referral-orb-spark referral-orb-spark--one" size={18} />
            <Sparkles className="referral-orb-spark referral-orb-spark--two" size={13} />
          </span>
        </div>
        <p className="referral-status" role="status" aria-live="polite">{notice}</p>
        {!businessId ? (
          <div className="referral-notice" role="status">Open a kitchen first, then come back to share its invite link.</div>
        ) : !token ? (
          <div className="referral-notice" role="status">Getting your browser’s invite ready…</div>
        ) : <>
          <div className="referral-section">
            <div className="referral-section-title"><span>YOUR INVITE LINK</span><small>One link for this kitchen</small></div>
            {loading && !invite ? <div className="referral-empty">Preparing your link…</div> : invite ? (
              <div className="referral-link-row">
                <div className="referral-link-value">
                  <span>Share this link</span>
                  <strong>{invite.link}</strong>
                  <small>Expires {formatDate(invite.expiresAt)}</small>
                </div>
                <button type="button" className="btn btn-outline referral-copy" aria-label="Copy invite link" onClick={() => void copyLink()}>{copied ? <Check size={16} /> : <Copy size={16} />} {copied ? "Copied" : "Copy"}</button>
              </div>
            ) : (
              <div className="referral-empty"><strong>Your invite link is ready to make.</strong><span>Create one link, then share it with a friend.</span></div>
            )}
            {error && <div className="referral-error" role="alert"><span>{error}</span><button type="button" onClick={retry}>Retry</button></div>}
            {invite && confirmRotate ? (
              <div className="referral-confirm" role="group" aria-label="Confirm new invite link">
                <div><strong>Create a new link?</strong><span>The old link will stop working straight away.</span></div>
                <div className="referral-confirm-actions">
                  <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setConfirmRotate(false)}>Keep old link</button>
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void createLink(true)}>{busy ? "Replacing…" : "Yes, replace link"}</button>
                </div>
              </div>
            ) : invite ? (
              <div className="referral-rotate-row">
                <span>Prefer a fresh link?</span>
                <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setConfirmRotate(true)}><RefreshCw size={15} /> New link</button>
              </div>
            ) : (
              <div className="referral-create-row">
                <button type="button" className="btn btn-primary referral-create" disabled={busy || !!error} onClick={() => void createLink(false)}><Gift size={16} /> {busy ? "Creating…" : "Create your invite link"}</button>
              </div>
            )}
          </div>
          <div className="referral-stats">
            <div className="referral-stat"><span>Pending</span><strong>{summary?.pending ?? 0}</strong><small>Waiting for an order to finish</small></div>
            <div className="referral-stat"><span>Rewards earned</span><strong>{summary?.earned ?? 0}</strong><small><Users size={12} /> Yours to use on a future order</small></div>
          </div>
          <div className="referral-section">
            <div className="referral-section-title"><span>YOUR REWARDS</span><small>Tap an active reward to use it</small></div>
            {loading && !summary ? <div className="referral-empty">Loading rewards…</div> : rewards.length ? (
              <div className="referral-ticket-list">
                {rewards.map((reward) => (
                  <button type="button" key={reward.code} className={`referral-ticket referral-ticket--${reward.status}`} disabled={reward.status !== "active"} aria-label={`${reward.status === "active" ? "Use" : "Unavailable"} reward ${reward.code}, ${money(reward.amountPaise)} off orders of ${money(reward.minOrderPaise)} or more`} onClick={() => applyReward(reward)}>
                    <span className="referral-ticket-stub"><Ticket size={18} /><small>REWARD</small></span>
                    <span className="referral-ticket-body">
                      <span className="referral-ticket-top">
                        <strong>{money(reward.amountPaise)} off {money(reward.minOrderPaise)}+</strong>
                        <span className={`referral-chip referral-chip--${reward.status}`}>{STATUS_LABEL[reward.status]}</span>
                      </span>
                      <code>{reward.code}</code>
                      <small>Valid until {formatDate(reward.expiresAt)}</small>
                      {reward.status === "redeemed" && reward.redeemedOrderId && <small>Used on an earlier order</small>}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="referral-empty referral-empty--ticket"><span><Ticket size={22} /></span><strong>No rewards yet</strong><p>When a friend completes their first order, your reward will appear here.</p></div>
            )}
          </div>
        </>}
        <p className="referral-footnote">Private to this browser. No account or contact details needed.</p>
      </div>
    </section>
  </div>;
}

export function ReferralLandingBanner() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      const code = url.searchParams.get("ref");
      const business = url.searchParams.get("business");
      if (!isReferralCode(code) || !isUuidLike(business)) return;
      const isOwnInvite = localStorage.getItem(inviteStorageKey(business)) === code;
      url.searchParams.delete("ref");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      // Never remember the visitor's own invite as an incoming referral.
      if (isOwnInvite) return;
      localStorage.setItem(referralStorageKey(business), code);
    } catch { return; }
    /* eslint-disable react-hooks/set-state-in-effect */
    setVisible(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);
  if (!visible) return null;
  return <div className="referral-landing-banner" role="status">
    <span className="referral-landing-spark" aria-hidden="true"><Sparkles size={20} /></span>
    <div><strong>A friend invited you to this kitchen</strong><span>We’ll remember their invite when you order here.</span></div>
    <button className="referral-landing-dismiss" aria-label="Dismiss invite note" onClick={() => setVisible(false)}><X size={16} /></button>
  </div>;
}

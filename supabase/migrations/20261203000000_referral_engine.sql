CREATE TABLE IF NOT EXISTS public.referral_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE cascade,
  code_hash text NOT NULL,
  inviter_inbox_hash text NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone NOT NULL,
  revoked_at timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS referral_invites_code_hash_idx ON public.referral_invites USING btree (code_hash);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS referral_invites_active_inviter_idx ON public.referral_invites USING btree (business_id, inviter_inbox_hash) WHERE revoked_at IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS referral_invites_business_created_idx ON public.referral_invites USING btree (business_id, created_at);--> statement-breakpoint
ALTER TABLE public.referral_invites ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON public.referral_invites FROM PUBLIC, anon, authenticated, service_role;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.referral_conversions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE cascade,
  invite_id uuid NOT NULL REFERENCES public.referral_invites(id) ON DELETE cascade,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE cascade,
  inviter_inbox_hash text NOT NULL,
  referred_inbox_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  resolved_at timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS referral_conversions_order_idx ON public.referral_conversions USING btree (order_id);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS referral_conversions_friend_active_idx ON public.referral_conversions USING btree (business_id, referred_inbox_hash) WHERE status <> 'void';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS referral_conversions_business_status_idx ON public.referral_conversions USING btree (business_id, status, created_at);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS referral_conversions_invite_idx ON public.referral_conversions USING btree (invite_id);--> statement-breakpoint
ALTER TABLE public.referral_conversions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON public.referral_conversions FROM PUBLIC, anon, authenticated, service_role;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.referral_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE cascade,
  conversion_id uuid NOT NULL REFERENCES public.referral_conversions(id) ON DELETE cascade,
  offer_id uuid NOT NULL REFERENCES public.offers(id) ON DELETE cascade,
  inviter_inbox_hash text NOT NULL,
  code text NOT NULL,
  amount_paise integer NOT NULL,
  min_order_paise integer NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  status text NOT NULL DEFAULT 'active',
  redeemed_order_id uuid REFERENCES public.orders(id) ON DELETE set null,
  redeemed_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS referral_rewards_conversion_idx ON public.referral_rewards USING btree (conversion_id);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS referral_rewards_offer_idx ON public.referral_rewards USING btree (offer_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS referral_rewards_inbox_created_idx ON public.referral_rewards USING btree (inviter_inbox_hash, created_at);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS referral_rewards_business_status_idx ON public.referral_rewards USING btree (business_id, status);--> statement-breakpoint
ALTER TABLE public.referral_rewards ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON public.referral_rewards FROM PUBLIC, anon, authenticated, service_role;--> statement-breakpoint
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS referral_invite_id uuid;--> statement-breakpoint
ALTER TABLE public.orders ADD CONSTRAINT orders_referral_invite_id_referral_invites_id_fk FOREIGN KEY (referral_invite_id) REFERENCES public.referral_invites(id) ON DELETE set null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS orders_business_referral_idx ON public.orders USING btree (business_id, referral_invite_id);--> statement-breakpoint
INSERT INTO public.schema_status (version) VALUES ('2026-12-03')
ON CONFLICT (version) DO NOTHING;

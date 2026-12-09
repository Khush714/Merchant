-- Loyalty program for the bundled first-party marketplace. Identical on both migration paths.
CREATE TABLE IF NOT EXISTS public.loyalty_programs (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  earn_paise_per_point integer NOT NULL DEFAULT 10000,
  redeem_paise_per_point integer NOT NULL DEFAULT 100,
  min_redeem_points integer NOT NULL DEFAULT 10,
  max_redeem_paise integer NOT NULL DEFAULT 20000,
  max_redeem_percent integer NOT NULL DEFAULT 50,
  max_earn_per_order integer NOT NULL DEFAULT 200,
  daily_earn_cap integer NOT NULL DEFAULT 1000,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.loyalty_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  member_hash text NOT NULL,
  balance integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS loyalty_accounts_member_idx ON public.loyalty_accounts (business_id, member_hash);
CREATE INDEX IF NOT EXISTS loyalty_accounts_business_idx ON public.loyalty_accounts (business_id);

CREATE TABLE IF NOT EXISTS public.loyalty_ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.loyalty_accounts(id) ON DELETE CASCADE,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  kind text NOT NULL,
  points integer NOT NULL,
  balance_after integer NOT NULL,
  dedupe_key text NOT NULL,
  detail text NOT NULL DEFAULT '',
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS loyalty_ledger_dedupe_idx ON public.loyalty_ledger_entries (business_id, dedupe_key);
CREATE INDEX IF NOT EXISTS loyalty_ledger_account_created_idx ON public.loyalty_ledger_entries (account_id, created_at);
CREATE INDEX IF NOT EXISTS loyalty_ledger_business_kind_idx ON public.loyalty_ledger_entries (business_id, kind, created_at);

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS loyalty_points_spent integer NOT NULL DEFAULT 0;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS loyalty_discount integer NOT NULL DEFAULT 0;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS loyalty_points_earned integer NOT NULL DEFAULT 0;

ALTER TABLE public.loyalty_programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_ledger_entries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.loyalty_programs FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON public.loyalty_accounts FROM anon, authenticated, service_role, PUBLIC;
REVOKE ALL ON public.loyalty_ledger_entries FROM anon, authenticated, service_role, PUBLIC;

INSERT INTO public.schema_status (version) VALUES ('2026-12-03') ON CONFLICT (version) DO NOTHING;

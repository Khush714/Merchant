-- Marketplace customer email OTP auth and order email notifications. Matches drizzle/0027_marketplace_customer_auth.sql.
CREATE TABLE IF NOT EXISTS public.marketplace_customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  CONSTRAINT marketplace_customers_email_unique UNIQUE(email),
  email_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.marketplace_customer_sessions (
  token_hash text PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES public.marketplace_customers(id) ON DELETE cascade,
  inbox_hash text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketplace_customer_sessions_customer_idx ON public.marketplace_customer_sessions (customer_id);
CREATE INDEX IF NOT EXISTS marketplace_customer_sessions_expires_idx ON public.marketplace_customer_sessions (expires_at);

CREATE TABLE IF NOT EXISTS public.marketplace_customer_otp_tokens (
  token_hash text PRIMARY KEY,
  email text NOT NULL,
  purpose text NOT NULL DEFAULT 'sign_in',
  attempts text NOT NULL DEFAULT '0',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX IF NOT EXISTS marketplace_customer_otp_email_purpose_idx ON public.marketplace_customer_otp_tokens (email, purpose);
CREATE INDEX IF NOT EXISTS marketplace_customer_otp_expires_idx ON public.marketplace_customer_otp_tokens (expires_at);

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS customer_email text;

ALTER TABLE public.marketplace_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_customer_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_customer_otp_tokens ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  client_role text;
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['marketplace_customers','marketplace_customer_sessions','marketplace_customer_otp_tokens'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', tbl);
    FOREACH client_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = client_role) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', tbl, client_role);
      END IF;
    END LOOP;
  END LOOP;
END
$$;

INSERT INTO public.schema_status (version) VALUES ('2026-12-04') ON CONFLICT (version) DO NOTHING;

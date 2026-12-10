-- Browser-scoped customer notification inbox. Matches drizzle/0022_customer_notifications.sql.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS customer_inbox_hash text;

CREATE TABLE IF NOT EXISTS public.customer_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE cascade,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE cascade,
  inbox_hash text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  dedupe_key text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS customer_notifications_dedupe_idx ON public.customer_notifications (inbox_hash, dedupe_key);
CREATE INDEX IF NOT EXISTS customer_notifications_inbox_created_idx ON public.customer_notifications (inbox_hash, created_at);

ALTER TABLE public.customer_notifications ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  client_role text;
BEGIN
  REVOKE ALL ON TABLE public.customer_notifications FROM PUBLIC;
  FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = client_role) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', 'customer_notifications', client_role);
    END IF;
  END LOOP;
END
$$;

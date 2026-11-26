-- Explicit, idempotent local delivery facts for unpaired outlets. Matches drizzle/0021_local_delivery_workflow.sql.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivery_state text NOT NULL DEFAULT 'NOT_STARTED';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivery_booking_reference text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivery_state_updated_at timestamptz;

CREATE TABLE IF NOT EXISTS public.delivery_events (
  id serial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE cascade,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE cascade,
  action text NOT NULL,
  from_state text,
  to_state text NOT NULL,
  from_status text NOT NULL,
  to_status text NOT NULL,
  reference text,
  actor_id uuid REFERENCES public.users(id) ON DELETE set null,
  source text NOT NULL,
  idempotency_key text NOT NULL,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS delivery_events_order_idempotency_idx ON public.delivery_events (order_id, idempotency_key);
CREATE INDEX IF NOT EXISTS delivery_events_business_created_idx ON public.delivery_events (business_id, created_at);
CREATE INDEX IF NOT EXISTS delivery_events_order_created_idx ON public.delivery_events (order_id, created_at);

ALTER TABLE public.delivery_events ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  client_role text;
BEGIN
  REVOKE ALL ON TABLE public.delivery_events FROM PUBLIC;
  FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = client_role) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', 'delivery_events', client_role);
    END IF;
  END LOOP;
END
$$;

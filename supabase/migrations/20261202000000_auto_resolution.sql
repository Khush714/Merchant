CREATE TABLE IF NOT EXISTS public.auto_resolution_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint text NOT NULL,
  event text NOT NULL,
  playbook text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  attempts integer NOT NULL DEFAULT 0,
  last_outcome text NOT NULL DEFAULT '',
  business_id uuid,
  order_id uuid,
  request_id text,
  occurred_at timestamp with time zone,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  next_attempt_at timestamp with time zone,
  resolved_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS auto_resolution_incidents_status_next_idx ON public.auto_resolution_incidents USING btree (status, next_attempt_at);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS auto_resolution_incidents_event_created_idx ON public.auto_resolution_incidents USING btree (event, created_at);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS auto_resolution_incidents_fingerprint_idx ON public.auto_resolution_incidents USING btree (fingerprint);--> statement-breakpoint
ALTER TABLE public.auto_resolution_incidents ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON public.auto_resolution_incidents FROM anon, authenticated, service_role, PUBLIC;--> statement-breakpoint
INSERT INTO public.schema_status (version) VALUES ('2026-12-02')
ON CONFLICT (version) DO NOTHING;

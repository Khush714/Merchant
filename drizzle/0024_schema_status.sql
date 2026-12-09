CREATE TABLE IF NOT EXISTS public.schema_status (
  version text PRIMARY KEY,
  applied_at timestamp with time zone NOT NULL DEFAULT now()
);

INSERT INTO public.schema_status (version) VALUES ('2026-12-01')
ON CONFLICT (version) DO NOTHING;

ALTER TABLE public.schema_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.schema_status FROM anon, authenticated, service_role, PUBLIC;

-- Delivery contact and map coordinates required by Savour Rider dispatch.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS customer_phone text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivery_latitude double precision;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivery_longitude double precision;

INSERT INTO public.schema_status (version) VALUES ('2026-12-04-rider') ON CONFLICT (version) DO NOTHING;

-- Delivery contact and map coordinates required by Savour Rider dispatch.
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "customer_phone" text;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_latitude" double precision;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_longitude" double precision;
--> statement-breakpoint
INSERT INTO public.schema_status (version) VALUES ('2026-12-04-rider') ON CONFLICT (version) DO NOTHING;

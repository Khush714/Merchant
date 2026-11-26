ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_state" text DEFAULT 'NOT_STARTED' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_booking_reference" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_state_updated_at" timestamp with time zone;--> statement-breakpoint
CREATE TABLE "delivery_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "business_id" uuid NOT NULL REFERENCES "businesses"("id") ON DELETE cascade,
  "order_id" uuid NOT NULL REFERENCES "orders"("id") ON DELETE cascade,
  "action" text NOT NULL,
  "from_state" text,
  "to_state" text NOT NULL,
  "from_status" text NOT NULL,
  "to_status" text NOT NULL,
  "reference" text,
  "actor_id" uuid REFERENCES "users"("id") ON DELETE set null,
  "source" text NOT NULL,
  "idempotency_key" text NOT NULL,
  "occurred_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "reason" text DEFAULT '' NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_events_order_idempotency_idx" ON "delivery_events" USING btree ("order_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "delivery_events_business_created_idx" ON "delivery_events" USING btree ("business_id","created_at");--> statement-breakpoint
CREATE INDEX "delivery_events_order_created_idx" ON "delivery_events" USING btree ("order_id","created_at");--> statement-breakpoint
ALTER TABLE "delivery_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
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

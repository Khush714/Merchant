ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "customer_inbox_hash" text;--> statement-breakpoint
CREATE TABLE "customer_notifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "business_id" uuid NOT NULL REFERENCES "businesses"("id") ON DELETE cascade,
  "order_id" uuid NOT NULL REFERENCES "orders"("id") ON DELETE cascade,
  "inbox_hash" text NOT NULL,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "dedupe_key" text NOT NULL,
  "read_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "customer_notifications_dedupe_idx" ON "customer_notifications" USING btree ("inbox_hash","dedupe_key");--> statement-breakpoint
CREATE INDEX "customer_notifications_inbox_created_idx" ON "customer_notifications" USING btree ("inbox_hash","created_at");--> statement-breakpoint
ALTER TABLE "customer_notifications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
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

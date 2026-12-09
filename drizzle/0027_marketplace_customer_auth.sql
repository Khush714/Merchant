-- Marketplace customer email OTP auth and order email notifications.
CREATE TABLE IF NOT EXISTS "marketplace_customers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "email" text NOT NULL,
  "email_verified_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "marketplace_customers_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "marketplace_customer_sessions" (
  "token_hash" text PRIMARY KEY NOT NULL,
  "customer_id" uuid NOT NULL REFERENCES "marketplace_customers"("id") ON DELETE cascade,
  "inbox_hash" text DEFAULT '' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "marketplace_customer_sessions_customer_idx" ON "marketplace_customer_sessions" USING btree ("customer_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "marketplace_customer_sessions_expires_idx" ON "marketplace_customer_sessions" USING btree ("expires_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "marketplace_customer_otp_tokens" (
  "token_hash" text PRIMARY KEY NOT NULL,
  "email" text NOT NULL,
  "purpose" text DEFAULT 'sign_in' NOT NULL,
  "attempts" text DEFAULT '0' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "marketplace_customer_otp_email_purpose_idx" ON "marketplace_customer_otp_tokens" USING btree ("email","purpose");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "marketplace_customer_otp_expires_idx" ON "marketplace_customer_otp_tokens" USING btree ("expires_at");
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "customer_email" text;
--> statement-breakpoint
ALTER TABLE "marketplace_customers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "marketplace_customer_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "marketplace_customer_otp_tokens" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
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
--> statement-breakpoint
INSERT INTO public.schema_status (version) VALUES ('2026-12-04') ON CONFLICT (version) DO NOTHING;

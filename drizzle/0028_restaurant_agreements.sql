-- Restaurant partner agreement execution records and append-only e-sign audit trail.
-- All PDF bytes are stored in PostgreSQL (bytea) — no paid private storage.
-- Actors/IPs/user-agents are hashed before persistence.

CREATE TABLE IF NOT EXISTS "restaurant_agreements" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "business_id" uuid NOT NULL UNIQUE REFERENCES "businesses"("id") ON DELETE cascade,
  "agreement_id" uuid NOT NULL REFERENCES "compliance_agreements"("id") ON DELETE restrict,
  "status" text NOT NULL DEFAULT 'unsigned',
  "owner_name" text NOT NULL DEFAULT '',
  "restaurant_name" text NOT NULL DEFAULT '',
  "trading_name" text NOT NULL DEFAULT '',
  "business_address" text NOT NULL DEFAULT '',
  "pan" text NOT NULL DEFAULT '',
  "gstin" text NOT NULL DEFAULT '',
  "fssai_number" text NOT NULL DEFAULT '',
  "email" text NOT NULL DEFAULT '',
  "mobile" text NOT NULL DEFAULT '',
  "bank_account_holder" text NOT NULL DEFAULT '',
  "bank_account_number" text NOT NULL DEFAULT '',
  "ifsc" text NOT NULL DEFAULT '',
  "commission_rate_bps" integer NOT NULL DEFAULT 0,
  "subscription_fee_paise" integer NOT NULL DEFAULT 0,
  "settlement_cycle" text NOT NULL DEFAULT '',
  "settlement_method" text NOT NULL DEFAULT '',
  "delivery_model" text NOT NULL DEFAULT '',
  "agreement_content_hash" text NOT NULL DEFAULT '',
  "signed_pdf" text,
  "signed_pdf_hash" text NOT NULL DEFAULT '',
  "esign_reference" text NOT NULL DEFAULT '',
  "signed_at" timestamp with time zone,
  "activated_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "restaurant_agreements_business_idx" ON "restaurant_agreements" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "restaurant_agreements_status_idx" ON "restaurant_agreements" USING btree ("status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agreement_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "restaurant_agreement_id" uuid NOT NULL REFERENCES "restaurant_agreements"("id") ON DELETE cascade,
  "event" text NOT NULL,
  "actor_user_id" uuid REFERENCES "users"("id") ON DELETE set null,
  "actor_email_hash" text,
  "ip_hash" text NOT NULL DEFAULT '',
  "user_agent_hash" text NOT NULL DEFAULT '',
  "reason" text NOT NULL DEFAULT '',
  "metadata" jsonb NOT NULL DEFAULT '{}',
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agreement_events_agreement_idx" ON "agreement_events" USING btree ("restaurant_agreement_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agreement_events_event_idx" ON "agreement_events" USING btree ("event","created_at");

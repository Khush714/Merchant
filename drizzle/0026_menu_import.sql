-- Merchant-side full menu import: stable item keys, a per-outlet revision guard
-- and a server-side ledger for previewed replacements. Additive only; existing
-- menu rows keep their identities and legacy keys are backfilled from their ids.
ALTER TABLE "businesses" ADD COLUMN IF NOT EXISTS "menu_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN IF NOT EXISTS "external_id" text;--> statement-breakpoint
ALTER TABLE "menu_modifier_groups" ADD COLUMN IF NOT EXISTS "external_id" text;--> statement-breakpoint
ALTER TABLE "menu_modifier_options" ADD COLUMN IF NOT EXISTS "external_id" text;--> statement-breakpoint
UPDATE "menu_items" SET "external_id" = "id"::text WHERE "external_id" IS NULL;--> statement-breakpoint
UPDATE "menu_modifier_groups" SET "external_id" = "id"::text WHERE "external_id" IS NULL;--> statement-breakpoint
UPDATE "menu_modifier_options" SET "external_id" = "id"::text WHERE "external_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "menu_items_business_external_id_idx" ON "menu_items" ("business_id", "external_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "menu_mod_groups_business_external_id_idx" ON "menu_modifier_groups" ("business_id", "external_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "menu_mod_options_group_external_id_idx" ON "menu_modifier_options" ("group_id", "external_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "menu_imports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "business_id" uuid NOT NULL REFERENCES "businesses"("id") ON DELETE cascade,
  "content_hash" text NOT NULL,
  "file_name" text DEFAULT '' NOT NULL,
  "source" text DEFAULT 'local' NOT NULL,
  "status" text DEFAULT 'previewed' NOT NULL,
  "expected_revision" integer DEFAULT 0 NOT NULL,
  "result_revision" integer,
  "payload" jsonb NOT NULL,
  "summary" jsonb NOT NULL,
  "warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "result" jsonb,
  "error" text,
  "created_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "expires_at" timestamp with time zone NOT NULL,
  "applied_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "menu_imports_business_created_idx" ON "menu_imports" ("business_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "menu_imports_business_status_idx" ON "menu_imports" ("business_id", "status", "expires_at");--> statement-breakpoint
ALTER TABLE "menu_imports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "menu_imports" FROM "anon", "authenticated";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "menu_imports" TO "service_role";

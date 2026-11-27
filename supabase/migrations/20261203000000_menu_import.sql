-- Supabase mirror of drizzle/0026_menu_import.sql.
-- Additive only: no menu row is deleted and no historical order is rewritten.
ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS "menu_revision" integer DEFAULT 0 NOT NULL;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "external_id" text;
ALTER TABLE public.menu_modifier_groups ADD COLUMN IF NOT EXISTS "external_id" text;
ALTER TABLE public.menu_modifier_options ADD COLUMN IF NOT EXISTS "external_id" text;
UPDATE public.menu_items SET "external_id" = "id"::text WHERE "external_id" IS NULL;
UPDATE public.menu_modifier_groups SET "external_id" = "id"::text WHERE "external_id" IS NULL;
UPDATE public.menu_modifier_options SET "external_id" = "id"::text WHERE "external_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "menu_items_business_external_id_idx" ON public.menu_items ("business_id", "external_id");
CREATE UNIQUE INDEX IF NOT EXISTS "menu_mod_groups_business_external_id_idx" ON public.menu_modifier_groups ("business_id", "external_id");
CREATE UNIQUE INDEX IF NOT EXISTS "menu_mod_options_group_external_id_idx" ON public.menu_modifier_options ("group_id", "external_id");
CREATE TABLE IF NOT EXISTS public.menu_imports (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "business_id" uuid NOT NULL REFERENCES public.businesses("id") ON DELETE cascade,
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
  "created_by" uuid REFERENCES public.users("id") ON DELETE set null,
  "expires_at" timestamp with time zone NOT NULL,
  "applied_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "menu_imports_business_created_idx" ON public.menu_imports ("business_id", "created_at");
CREATE INDEX IF NOT EXISTS "menu_imports_business_status_idx" ON public.menu_imports ("business_id", "status", "expires_at");
ALTER TABLE public.menu_imports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.menu_imports FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.menu_imports TO service_role;

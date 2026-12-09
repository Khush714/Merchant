CREATE TABLE IF NOT EXISTS "savour_rider_jobs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "dedupe_key" text NOT NULL,
  "order_id" text NOT NULL,
  "business_id" uuid NOT NULL,
  "action" text NOT NULL CHECK ("action" IN ('dispatch', 'ready')),
  "status" text NOT NULL DEFAULT 'pending'
    CHECK ("status" IN ('pending', 'processing', 'completed', 'failed')),
  "attempts" integer NOT NULL DEFAULT 0 CHECK ("attempts" >= 0),
  "max_attempts" integer NOT NULL DEFAULT 8 CHECK ("max_attempts" > 0),
  "payload" jsonb NOT NULL,
  "last_error" text,
  "marketplace_marker_status" text NOT NULL DEFAULT 'not_required'
    CHECK ("marketplace_marker_status" IN ('not_required', 'pending', 'processing', 'completed', 'failed')),
  "marketplace_marker_attempts" integer NOT NULL DEFAULT 0 CHECK ("marketplace_marker_attempts" >= 0),
  "marketplace_marker_max_attempts" integer NOT NULL DEFAULT 8 CHECK ("marketplace_marker_max_attempts" > 0),
  "marketplace_marker_next_attempt_at" timestamptz,
  "marketplace_marker_last_error" text,
  "marketplace_delivery_task_id" text,
  "marketplace_marker_locked_at" timestamptz,
  "marketplace_marker_locked_by" text,
  "marketplace_marker_completed_at" timestamptz,
  "next_attempt_at" timestamptz NOT NULL DEFAULT now(),
  "locked_at" timestamptz,
  "locked_by" text,
  "completed_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "savour_rider_jobs_dedupe_unique" UNIQUE ("dedupe_key")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "savour_rider_jobs_status_next_idx"
  ON "savour_rider_jobs" ("status", "next_attempt_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "savour_rider_jobs_order_created_idx"
  ON "savour_rider_jobs" ("order_id", "created_at");


--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "savour_rider_jobs_marker_retry_idx"
  ON "savour_rider_jobs" ("marketplace_marker_status", "marketplace_marker_next_attempt_at");

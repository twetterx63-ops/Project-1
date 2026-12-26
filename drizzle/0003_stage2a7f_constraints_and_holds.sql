-- =========================================================================
-- Stage 2A.7F Additive Correction Migration:
-- Constraint Parity (0001 -> 0002 -> 0003) & Atomic Customer Allowance Holds
-- VERSION: 20261225_0003_stage2a7f_constraints_and_holds
-- STATUS: PREPARED FOR HUMAN REVIEW — DO NOT APPLY AUTOMATICALLY
-- DO NOT run drizzle-kit push against the live database.
-- =========================================================================
-- Guarantees:
-- - Transactional (BEGIN ... COMMIT).
-- - Strictly additive: installs missing CHECK/UNIQUE/FK constraints via
--   idempotent pg_constraint checks so upgraded 0001 -> 0002 -> 0003 tables
--   match fresh installations exactly.
-- - Adds customer_allowance_holds (1:1 owned by refinement_requests.logical_request_id)
--   so hold creation, commit, release, and stale recovery are atomic inside PostgreSQL.
-- - Adds reported_input_source / reported_output_source provenance columns on
--   provider_call_reservations so trustworthy failed-attempt hints keep accurate provenance.
-- - Preserves all existing historical rows and counters (zero drops/truncates/resets).
-- - Stores zero prompt text, zero refined output, and zero credentials.
-- =========================================================================

BEGIN;

-- 1. Ensure token-provenance columns exist on provider_call_reservations (additive)
ALTER TABLE "provider_call_reservations"
  ADD COLUMN IF NOT EXISTS "reported_input_source" text DEFAULT 'none' NOT NULL,
  ADD COLUMN IF NOT EXISTS "reported_output_source" text DEFAULT 'none' NOT NULL;

-- 2. Atomic per-request customer allowance ownership table (1:1 with logical_request_id)
CREATE TABLE IF NOT EXISTS "customer_allowance_holds" (
  "id" serial PRIMARY KEY NOT NULL,
  "logical_request_id" text NOT NULL UNIQUE REFERENCES "refinement_requests"("logical_request_id") ON DELETE cascade,
  "workspace_id" integer NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "period_key" text NOT NULL,
  "day_key" text NOT NULL,
  "is_admin_dev" boolean DEFAULT false NOT NULL,
  "monthly_limit" integer NOT NULL,
  "daily_limit" integer NOT NULL,
  "status" text DEFAULT 'held' NOT NULL,
  "provider" text DEFAULT '' NOT NULL,
  "model" text DEFAULT '' NOT NULL,
  "input_tokens" integer,
  "output_tokens" integer,
  "expires_at" timestamp NOT NULL,
  "settled_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "customer_allowance_holds_status_chk" CHECK (
    "status" IN ('held', 'committed', 'released', 'expired_released')
  ),
  CONSTRAINT "customer_allowance_holds_nonneg_chk" CHECK (
    "monthly_limit" >= 0 AND
    "daily_limit" >= 0 AND
    ("input_tokens" IS NULL OR "input_tokens" >= 0) AND
    ("output_tokens" IS NULL OR "output_tokens" >= 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS "customer_allowance_holds_logical_id_idx"
  ON "customer_allowance_holds" USING btree ("logical_request_id");

CREATE INDEX IF NOT EXISTS "customer_allowance_holds_recovery_idx"
  ON "customer_allowance_holds" USING btree ("status", "expires_at");

CREATE INDEX IF NOT EXISTS "customer_allowance_holds_user_period_idx"
  ON "customer_allowance_holds" USING btree ("user_id", "period_key", "status");

-- 3. Idempotently install EVERY required CHECK constraint on existing 0001/0002/0003 tables
--    (Fixes Stage 2A.7E blocker: CREATE TABLE IF NOT EXISTS skips constraints on upgraded tables!)
DO $$
DECLARE
  v_schema_oid oid := (SELECT oid FROM pg_namespace WHERE nspname = current_schema());
BEGIN
  -- refinement_requests
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'refinement_requests_status_chk') THEN
    ALTER TABLE "refinement_requests" ADD CONSTRAINT "refinement_requests_status_chk" CHECK (
      "status" IN (
        'claimed', 'in_progress', 'completed_external', 'completed_local',
        'rejected_local', 'failed', 'cancelled', 'expired_reclaimed'
      )
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'refinement_requests_allowance_hold_chk') THEN
    ALTER TABLE "refinement_requests" ADD CONSTRAINT "refinement_requests_allowance_hold_chk" CHECK (
      "allowance_hold_status" IN ('none', 'held', 'committed', 'released', 'pending_recovery')
    );
  END IF;

  -- provider_quota_locks
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'provider_quota_locks_provider_chk') THEN
    ALTER TABLE "provider_quota_locks" ADD CONSTRAINT "provider_quota_locks_provider_chk" CHECK (
      "provider" IN ('cloudflare', 'groq', 'bivia')
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'provider_quota_locks_nonneg_chk') THEN
    ALTER TABLE "provider_quota_locks" ADD CONSTRAINT "provider_quota_locks_nonneg_chk" CHECK (
      "attempted_requests" >= 0 AND
      "reserved_requests" >= 0 AND
      "consumed_units" >= 0 AND
      "reserved_units" >= 0
    );
  END IF;

  -- provider_daily_usage
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'provider_daily_usage_provider_chk') THEN
    ALTER TABLE "provider_daily_usage" ADD CONSTRAINT "provider_daily_usage_provider_chk" CHECK (
      "provider" IN ('cloudflare', 'groq', 'bivia')
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'provider_daily_usage_nonneg_chk') THEN
    ALTER TABLE "provider_daily_usage" ADD CONSTRAINT "provider_daily_usage_nonneg_chk" CHECK (
      "attempted_requests" >= 0 AND
      "succeeded_requests" >= 0 AND
      "failed_requests" >= 0 AND
      "reserved_requests" >= 0 AND
      "billable_tokens_effective" >= 0 AND
      "abstention_count" >= 0 AND
      "low_confidence_count" >= 0 AND
      "confidence_count" >= 0 AND
      ("input_tokens_reported" IS NULL OR "input_tokens_reported" >= 0) AND
      ("output_tokens_reported" IS NULL OR "output_tokens_reported" >= 0) AND
      ("reasoning_tokens_reported" IS NULL OR "reasoning_tokens_reported" >= 0) AND
      ("billable_tokens_reported" IS NULL OR "billable_tokens_reported" >= 0) AND
      ("estimated_quota_units" IS NULL OR "estimated_quota_units" >= 0)
    );
  END IF;

  -- bivia_allocation_ledger
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'bivia_allocation_nonneg_chk') THEN
    ALTER TABLE "bivia_allocation_ledger" ADD CONSTRAINT "bivia_allocation_nonneg_chk" CHECK (
      "consumed_tokens_effective" >= 0 AND
      "reserved_tokens" >= 0 AND
      ("configured_total_tokens" IS NULL OR "configured_total_tokens" >= 0)
    );
  END IF;

  -- admin_dev_allowance_usage
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'admin_dev_allowance_nonneg_chk') THEN
    ALTER TABLE "admin_dev_allowance_usage" ADD CONSTRAINT "admin_dev_allowance_nonneg_chk" CHECK (
      "dev_refinements_used" >= 0 AND
      "dev_refinements_reserved" >= 0
    );
  END IF;

  -- refinement_efficiency_daily
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'refinement_efficiency_nonneg_chk') THEN
    ALTER TABLE "refinement_efficiency_daily" ADD CONSTRAINT "refinement_efficiency_nonneg_chk" CHECK (
      "already_clear_count" >= 0 AND
      "local_refinement_count" >= 0 AND
      "bivia_decision_count" >= 0 AND
      "generative_ai_count" >= 0 AND
      "clarification_required_count" >= 0 AND
      "rejected_ai_output_count" >= 0 AND
      "admin_diagnostic_count" >= 0
    );
  END IF;

  -- provider_call_reservations
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'provider_call_res_provider_chk') THEN
    ALTER TABLE "provider_call_reservations" ADD CONSTRAINT "provider_call_res_provider_chk" CHECK (
      "provider" IN ('cloudflare', 'groq', 'bivia')
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'provider_call_res_status_chk') THEN
    ALTER TABLE "provider_call_reservations" ADD CONSTRAINT "provider_call_res_status_chk" CHECK (
      "status" IN ('reserved', 'settled_success', 'settled_failed', 'released_before_send', 'expired_reclaimed')
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'provider_call_res_allowance_hold_chk') THEN
    ALTER TABLE "provider_call_reservations" ADD CONSTRAINT "provider_call_res_allowance_hold_chk" CHECK (
      "allowance_hold_status" IN ('none', 'held', 'committed', 'released', 'pending_recovery')
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'provider_call_res_nonneg_chk') THEN
    ALTER TABLE "provider_call_reservations" ADD CONSTRAINT "provider_call_res_nonneg_chk" CHECK (
      "reserved_units" >= 0 AND
      "reserved_input_tokens" >= 0 AND
      "settlement_retry_count" >= 0 AND
      ("settled_units" IS NULL OR "settled_units" >= 0) AND
      ("reported_input_tokens" IS NULL OR "reported_input_tokens" >= 0) AND
      ("reported_output_tokens" IS NULL OR "reported_output_tokens" >= 0) AND
      ("reported_reasoning_tokens" IS NULL OR "reported_reasoning_tokens" >= 0) AND
      ("reported_billable_tokens" IS NULL OR "reported_billable_tokens" >= 0) AND
      ("effective_billable_tokens" IS NULL OR "effective_billable_tokens" >= 0)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'provider_call_res_input_source_chk') THEN
    ALTER TABLE "provider_call_reservations" ADD CONSTRAINT "provider_call_res_input_source_chk" CHECK (
      "reported_input_source" IN ('provider_reported', 'estimated', 'none')
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'provider_call_res_output_source_chk') THEN
    ALTER TABLE "provider_call_reservations" ADD CONSTRAINT "provider_call_res_output_source_chk" CHECK (
      "reported_output_source" IN ('provider_reported', 'estimated', 'none')
    );
  END IF;

  -- customer_allowance_holds (in case pre-existing without constraint)
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'customer_allowance_holds_status_chk') THEN
    ALTER TABLE "customer_allowance_holds" ADD CONSTRAINT "customer_allowance_holds_status_chk" CHECK (
      "status" IN ('held', 'committed', 'released', 'expired_released')
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = 'customer_allowance_holds_nonneg_chk') THEN
    ALTER TABLE "customer_allowance_holds" ADD CONSTRAINT "customer_allowance_holds_nonneg_chk" CHECK (
      "monthly_limit" >= 0 AND
      "daily_limit" >= 0 AND
      ("input_tokens" IS NULL OR "input_tokens" >= 0) AND
      ("output_tokens" IS NULL OR "output_tokens" >= 0)
    );
  END IF;
END $$;

-- 4. Guarantee required indexes exist after sequential 0001 -> 0002 -> 0003 upgrade
CREATE UNIQUE INDEX IF NOT EXISTS "refinement_requests_ws_user_idem_idx"
  ON "refinement_requests" USING btree ("workspace_id", "user_id", "idempotency_key");
CREATE UNIQUE INDEX IF NOT EXISTS "refinement_requests_logical_id_idx"
  ON "refinement_requests" USING btree ("logical_request_id");
CREATE INDEX IF NOT EXISTS "refinement_requests_recovery_idx"
  ON "refinement_requests" USING btree ("status", "expires_at");
CREATE INDEX IF NOT EXISTS "refinement_requests_allowance_recovery_idx"
  ON "refinement_requests" USING btree ("allowance_hold_status", "expires_at");
CREATE UNIQUE INDEX IF NOT EXISTS "provider_quota_locks_day_provider_idx"
  ON "provider_quota_locks" USING btree ("day_key", "provider");
CREATE UNIQUE INDEX IF NOT EXISTS "provider_daily_usage_day_provider_model_idx"
  ON "provider_daily_usage" USING btree ("day_key", "provider", "model");
CREATE UNIQUE INDEX IF NOT EXISTS "admin_dev_allowance_user_period_idx"
  ON "admin_dev_allowance_usage" USING btree ("user_id", "period_key");
CREATE UNIQUE INDEX IF NOT EXISTS "provider_call_reservations_request_id_idx"
  ON "provider_call_reservations" USING btree ("request_id");
CREATE INDEX IF NOT EXISTS "provider_call_reservations_logical_req_idx"
  ON "provider_call_reservations" USING btree ("logical_request_id");
CREATE INDEX IF NOT EXISTS "provider_call_reservations_status_expires_idx"
  ON "provider_call_reservations" USING btree ("status", "expires_at");
CREATE INDEX IF NOT EXISTS "provider_call_reservations_day_provider_idx"
  ON "provider_call_reservations" USING btree ("day_key", "provider");
CREATE INDEX IF NOT EXISTS "provider_call_reservations_alloc_status_idx"
  ON "provider_call_reservations" USING btree ("allocation_key", "status");

-- 5. Record Stage 2A.7F version marker idempotently
INSERT INTO "accounting_schema_versions" ("version", "description")
VALUES (
  '20261225_0003_stage2a7f_constraints_and_holds',
  'Stage 2A.7F additive constraint parity repair, failed-attempt token provenance, and atomic 1:1 customer_allowance_holds'
)
ON CONFLICT ("version") DO NOTHING;

COMMIT;

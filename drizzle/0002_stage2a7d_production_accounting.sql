-- =========================================================================
-- Stage 2A.7D Additive Versioned Migration: Production Durable Accounting
-- VERSION: 20261225_0002_stage2a7d_production_accounting
-- STATUS: PREPARED FOR HUMAN REVIEW — DO NOT APPLY AUTOMATICALLY
-- DO NOT run drizzle-kit push against the live database.
-- =========================================================================
-- Guarantees:
-- - Transactional (BEGIN ... COMMIT).
-- - Strictly additive (safe on both fresh DBs and DBs with Stage 2A.7C applied).
-- - Zero drops, zero truncates, zero resets of historical customer or usage rows.
-- - Does NOT infer historical per-provider usage from ambiguous shared totals.
-- - Stores zero prompt text, zero refined output, and zero API credentials.
-- - Account deletion cascades logical request keys and sets user_id=NULL on
--   anonymous operational provider reservation counters.
-- =========================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS "accounting_schema_versions" (
  "version" text PRIMARY KEY NOT NULL,
  "description" text NOT NULL,
  "applied_at" timestamp DEFAULT now() NOT NULL
);

-- 1. Logical request idempotency table (scoped to workspace + user + idempotency key)
CREATE TABLE IF NOT EXISTS "refinement_requests" (
  "id" serial PRIMARY KEY NOT NULL,
  "logical_request_id" text NOT NULL UNIQUE,
  "workspace_id" integer NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "idempotency_key" text NOT NULL,
  "request_fingerprint" text NOT NULL,
  "day_key" text NOT NULL,
  "period_key" text NOT NULL,
  "status" text DEFAULT 'claimed' NOT NULL,
  "allowance_hold_status" text DEFAULT 'none' NOT NULL,
  "allowance_period_key" text,
  "allowance_day_key" text,
  "allowance_is_admin_dev" boolean DEFAULT false NOT NULL,
  "winning_attempt_id" text,
  "winning_provider" text,
  "error_category" text DEFAULT 'none' NOT NULL,
  "expires_at" timestamp NOT NULL,
  "completed_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "refinement_requests_status_chk" CHECK (
    "status" IN (
      'claimed',
      'in_progress',
      'completed_external',
      'completed_local',
      'rejected_local',
      'failed',
      'cancelled',
      'expired_reclaimed'
    )
  ),
  CONSTRAINT "refinement_requests_allowance_hold_chk" CHECK (
    "allowance_hold_status" IN ('none', 'held', 'committed', 'released', 'pending_recovery')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS "refinement_requests_ws_user_idem_idx"
  ON "refinement_requests" USING btree ("workspace_id", "user_id", "idempotency_key");

CREATE UNIQUE INDEX IF NOT EXISTS "refinement_requests_logical_id_idx"
  ON "refinement_requests" USING btree ("logical_request_id");

CREATE INDEX IF NOT EXISTS "refinement_requests_recovery_idx"
  ON "refinement_requests" USING btree ("status", "expires_at");

CREATE INDEX IF NOT EXISTS "refinement_requests_allowance_recovery_idx"
  ON "refinement_requests" USING btree ("allowance_hold_status", "expires_at");

-- 2. Provider-wide quota lock & enforcement table (shared across ALL models per provider/day)
CREATE TABLE IF NOT EXISTS "provider_quota_locks" (
  "id" serial PRIMARY KEY NOT NULL,
  "day_key" text NOT NULL,
  "provider" text NOT NULL,
  "attempted_requests" integer DEFAULT 0 NOT NULL,
  "reserved_requests" integer DEFAULT 0 NOT NULL,
  "consumed_units" double precision DEFAULT 0 NOT NULL,
  "reserved_units" double precision DEFAULT 0 NOT NULL,
  "upstream_daily_exhausted" boolean DEFAULT false NOT NULL,
  "upstream_exhausted_reason" text DEFAULT '' NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "provider_quota_locks_provider_chk" CHECK ("provider" IN ('cloudflare', 'groq', 'bivia')),
  CONSTRAINT "provider_quota_locks_nonneg_chk" CHECK (
    "attempted_requests" >= 0 AND
    "reserved_requests" >= 0 AND
    "consumed_units" >= 0 AND
    "reserved_units" >= 0
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS "provider_quota_locks_day_provider_idx"
  ON "provider_quota_locks" USING btree ("day_key", "provider");

-- 3. Model-level reporting table (nonnegative & provider checks)
CREATE TABLE IF NOT EXISTS "provider_daily_usage" (
  "id" serial PRIMARY KEY NOT NULL,
  "day_key" text NOT NULL,
  "provider" text NOT NULL,
  "model" text DEFAULT '' NOT NULL,
  "attempted_requests" integer DEFAULT 0 NOT NULL,
  "succeeded_requests" integer DEFAULT 0 NOT NULL,
  "failed_requests" integer DEFAULT 0 NOT NULL,
  "reserved_requests" integer DEFAULT 0 NOT NULL,
  "input_tokens_reported" integer,
  "output_tokens_reported" integer,
  "reasoning_tokens_reported" integer,
  "billable_tokens_reported" integer,
  "billable_tokens_effective" integer DEFAULT 0 NOT NULL,
  "estimated_quota_units" double precision,
  "abstention_count" integer DEFAULT 0 NOT NULL,
  "low_confidence_count" integer DEFAULT 0 NOT NULL,
  "confidence_sum" double precision DEFAULT 0 NOT NULL,
  "confidence_count" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "provider_daily_usage_provider_chk" CHECK ("provider" IN ('cloudflare', 'groq', 'bivia')),
  CONSTRAINT "provider_daily_usage_nonneg_chk" CHECK (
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
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS "provider_daily_usage_day_provider_model_idx"
  ON "provider_daily_usage" USING btree ("day_key", "provider", "model");

-- 4. BIVIA cumulative allocation ledger (keyed by explicit allocation identity)
CREATE TABLE IF NOT EXISTS "bivia_allocation_ledger" (
  "id" serial PRIMARY KEY NOT NULL,
  "allocation_key" text NOT NULL UNIQUE,
  "configured_total_tokens" integer,
  "consumed_tokens_effective" integer DEFAULT 0 NOT NULL,
  "reserved_tokens" integer DEFAULT 0 NOT NULL,
  "expires_at_iso" text,
  "source" text DEFAULT 'project1_server_config' NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "bivia_allocation_nonneg_chk" CHECK (
    "consumed_tokens_effective" >= 0 AND
    "reserved_tokens" >= 0 AND
    ("configured_total_tokens" IS NULL OR "configured_total_tokens" >= 0)
  )
);

-- 5. Verified administrator development allowance (strictly separate from customer quotas)
CREATE TABLE IF NOT EXISTS "admin_dev_allowance_usage" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "period_key" text NOT NULL,
  "dev_refinements_used" integer DEFAULT 0 NOT NULL,
  "dev_refinements_reserved" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "admin_dev_allowance_nonneg_chk" CHECK (
    "dev_refinements_used" >= 0 AND
    "dev_refinements_reserved" >= 0
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS "admin_dev_allowance_user_period_idx"
  ON "admin_dev_allowance_usage" USING btree ("user_id", "period_key");

-- 6. Daily 5-way refinement efficiency outcomes (additive Stage 2A.7D columns)
CREATE TABLE IF NOT EXISTS "refinement_efficiency_daily" (
  "id" serial PRIMARY KEY NOT NULL,
  "day_key" text NOT NULL UNIQUE,
  "already_clear_count" integer DEFAULT 0 NOT NULL,
  "local_refinement_count" integer DEFAULT 0 NOT NULL,
  "bivia_decision_count" integer DEFAULT 0 NOT NULL,
  "generative_ai_count" integer DEFAULT 0 NOT NULL,
  "clarification_required_count" integer DEFAULT 0 NOT NULL,
  "rejected_ai_output_count" integer DEFAULT 0 NOT NULL,
  "admin_diagnostic_count" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "refinement_efficiency_nonneg_chk" CHECK (
    "already_clear_count" >= 0 AND
    "local_refinement_count" >= 0 AND
    "bivia_decision_count" >= 0 AND
    "generative_ai_count" >= 0 AND
    "clarification_required_count" >= 0 AND
    "rejected_ai_output_count" >= 0 AND
    "admin_diagnostic_count" >= 0
  )
);

ALTER TABLE "refinement_efficiency_daily"
  ADD COLUMN IF NOT EXISTS "rejected_ai_output_count" integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "admin_diagnostic_count" integer DEFAULT 0 NOT NULL;

-- 7. Provider call reservations (attempt-level ledger with allocation identity & allowance state)
CREATE TABLE IF NOT EXISTS "provider_call_reservations" (
  "id" serial PRIMARY KEY NOT NULL,
  "request_id" text NOT NULL UNIQUE,
  "logical_request_id" text DEFAULT '' NOT NULL,
  "workspace_id" integer REFERENCES "workspaces"("id") ON DELETE set null,
  "day_key" text NOT NULL,
  "period_key" text DEFAULT '' NOT NULL,
  "provider" text NOT NULL,
  "model" text DEFAULT '' NOT NULL,
  "allocation_key" text DEFAULT '' NOT NULL,
  "user_id" integer REFERENCES "users"("id") ON DELETE set null,
  "is_admin_diagnostic" boolean DEFAULT false NOT NULL,
  "status" text DEFAULT 'reserved' NOT NULL,
  "reserved_units" double precision DEFAULT 0 NOT NULL,
  "settled_units" double precision,
  "reserved_input_tokens" integer DEFAULT 0 NOT NULL,
  "reported_input_tokens" integer,
  "reported_output_tokens" integer,
  "reported_reasoning_tokens" integer,
  "reported_billable_tokens" integer,
  "effective_billable_tokens" integer,
  "outcome_kind" text DEFAULT 'pending' NOT NULL,
  "failure_category" text DEFAULT 'none' NOT NULL,
  "validation_rejected" boolean DEFAULT false NOT NULL,
  "allowance_hold_status" text DEFAULT 'none' NOT NULL,
  "allowance_committed" boolean DEFAULT false NOT NULL,
  "settlement_retry_count" integer DEFAULT 0 NOT NULL,
  "expires_at" timestamp NOT NULL,
  "settled_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "provider_call_res_provider_chk" CHECK ("provider" IN ('cloudflare', 'groq', 'bivia')),
  CONSTRAINT "provider_call_res_status_chk" CHECK (
    "status" IN ('reserved', 'settled_success', 'settled_failed', 'released_before_send', 'expired_reclaimed')
  ),
  CONSTRAINT "provider_call_res_allowance_hold_chk" CHECK (
    "allowance_hold_status" IN ('none', 'held', 'committed', 'released', 'pending_recovery')
  ),
  CONSTRAINT "provider_call_res_nonneg_chk" CHECK (
    "reserved_units" >= 0 AND
    "reserved_input_tokens" >= 0 AND
    "settlement_retry_count" >= 0 AND
    ("settled_units" IS NULL OR "settled_units" >= 0) AND
    ("reported_input_tokens" IS NULL OR "reported_input_tokens" >= 0) AND
    ("reported_output_tokens" IS NULL OR "reported_output_tokens" >= 0) AND
    ("reported_reasoning_tokens" IS NULL OR "reported_reasoning_tokens" >= 0) AND
    ("reported_billable_tokens" IS NULL OR "reported_billable_tokens" >= 0) AND
    ("effective_billable_tokens" IS NULL OR "effective_billable_tokens" >= 0)
  )
);

-- Additive upgrades if Stage 2A.7C table already exists
ALTER TABLE "provider_call_reservations"
  ADD COLUMN IF NOT EXISTS "logical_request_id" text DEFAULT '' NOT NULL,
  ADD COLUMN IF NOT EXISTS "workspace_id" integer REFERENCES "workspaces"("id") ON DELETE set null,
  ADD COLUMN IF NOT EXISTS "period_key" text DEFAULT '' NOT NULL,
  ADD COLUMN IF NOT EXISTS "allocation_key" text DEFAULT '' NOT NULL,
  ADD COLUMN IF NOT EXISTS "is_admin_diagnostic" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "reported_reasoning_tokens" integer,
  ADD COLUMN IF NOT EXISTS "validation_rejected" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "allowance_hold_status" text DEFAULT 'none' NOT NULL,
  ADD COLUMN IF NOT EXISTS "settlement_retry_count" integer DEFAULT 0 NOT NULL;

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

-- Record migration version idempotently
INSERT INTO "accounting_schema_versions" ("version", "description")
VALUES ('20261225_0002_stage2a7d_production_accounting', 'Stage 2A.7D production durable accounting, provider-wide locks, logical request idempotency, and recovery indexes')
ON CONFLICT ("version") DO NOTHING;

COMMIT;

-- =========================================================================
-- Stage 2A.7C Additive Migration: Durable Provider Accounting & Reservations
-- STATUS: PREPARED FOR REVIEW — DO NOT APPLY AUTOMATICALLY
-- =========================================================================
-- Guarantees:
-- - Strictly additive (CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS).
-- - Zero changes, drops, or resets to existing historical tables or counters.
-- - Does NOT infer historical per-provider counts from ambiguous shared rows.
-- - Stores zero prompt text, zero refined output, and zero credentials.
-- =========================================================================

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
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "provider_daily_usage_day_provider_model_idx"
  ON "provider_daily_usage" USING btree ("day_key", "provider", "model");

CREATE TABLE IF NOT EXISTS "bivia_allocation_ledger" (
  "id" serial PRIMARY KEY NOT NULL,
  "allocation_key" text NOT NULL UNIQUE,
  "configured_total_tokens" integer,
  "consumed_tokens_effective" integer DEFAULT 0 NOT NULL,
  "reserved_tokens" integer DEFAULT 0 NOT NULL,
  "expires_at_iso" text,
  "source" text DEFAULT 'project1_server_config' NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "admin_dev_allowance_usage" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "period_key" text NOT NULL,
  "dev_refinements_used" integer DEFAULT 0 NOT NULL,
  "dev_refinements_reserved" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "admin_dev_allowance_user_period_idx"
  ON "admin_dev_allowance_usage" USING btree ("user_id", "period_key");

CREATE TABLE IF NOT EXISTS "refinement_efficiency_daily" (
  "id" serial PRIMARY KEY NOT NULL,
  "day_key" text NOT NULL UNIQUE,
  "already_clear_count" integer DEFAULT 0 NOT NULL,
  "local_refinement_count" integer DEFAULT 0 NOT NULL,
  "bivia_decision_count" integer DEFAULT 0 NOT NULL,
  "generative_ai_count" integer DEFAULT 0 NOT NULL,
  "clarification_required_count" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "provider_call_reservations" (
  "id" serial PRIMARY KEY NOT NULL,
  "request_id" text NOT NULL UNIQUE,
  "day_key" text NOT NULL,
  "provider" text NOT NULL,
  "model" text DEFAULT '' NOT NULL,
  "user_id" integer REFERENCES "users"("id") ON DELETE set null,
  "status" text DEFAULT 'reserved' NOT NULL,
  "reserved_units" double precision DEFAULT 0 NOT NULL,
  "settled_units" double precision,
  "reserved_input_tokens" integer DEFAULT 0 NOT NULL,
  "reported_input_tokens" integer,
  "reported_output_tokens" integer,
  "reported_billable_tokens" integer,
  "effective_billable_tokens" integer,
  "outcome_kind" text DEFAULT 'pending' NOT NULL,
  "failure_category" text DEFAULT 'none' NOT NULL,
  "allowance_committed" boolean DEFAULT false NOT NULL,
  "expires_at" timestamp NOT NULL,
  "settled_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "provider_call_reservations_request_id_idx"
  ON "provider_call_reservations" USING btree ("request_id");

CREATE INDEX IF NOT EXISTS "provider_call_reservations_status_expires_idx"
  ON "provider_call_reservations" USING btree ("status", "expires_at");

CREATE INDEX IF NOT EXISTS "provider_call_reservations_day_provider_idx"
  ON "provider_call_reservations" USING btree ("day_key", "provider");

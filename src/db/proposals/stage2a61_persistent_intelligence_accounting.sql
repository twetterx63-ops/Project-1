-- =============================================================================
-- PROPOSAL ONLY — DO NOT APPLY WITHOUT EXPLICIT APPROVAL (Stage 2A.6.1)
-- Project 1: Persistent Provider Usage Accounting & Privacy-Safe Intelligence
--
-- Purpose:
--   Replaces session-only in-memory counters with durable PostgreSQL tables
--   reusing the existing database instance and Drizzle schema conventions.
--
-- Safety invariants:
--   - Zero prompt text, refined prompts, emails, IP addresses, or credentials.
--   - Provider-reported usage is stored separately from conservative estimates.
--   - Unknown provider usage is stored as NULL (never coerced to 0).
--   - Client-reported engagement counters are isolated in their own table,
--     separate from server-authoritative API attempt & billing logs.
--   - Additive DDL only: does NOT alter, truncate, or drop any existing table.
-- =============================================================================

-- 1. Persistent per-provider daily quota & usage counters (supports atomic reservation)
CREATE TABLE IF NOT EXISTS provider_daily_usage (
  id                          SERIAL PRIMARY KEY,
  day_key                     TEXT NOT NULL,                   -- YYYY-MM-DD (UTC)
  provider                    TEXT NOT NULL,                   -- 'cloudflare' | 'groq'
  model                       TEXT NOT NULL DEFAULT '',
  requests_used               INTEGER NOT NULL DEFAULT 0,
  requests_reserved           INTEGER NOT NULL DEFAULT 0,
  requests_failed             INTEGER NOT NULL DEFAULT 0,
  input_tokens_reported       INTEGER,                         -- NULL if provider never reported
  output_tokens_reported      INTEGER,                         -- NULL if provider never reported
  reasoning_tokens_reported   INTEGER,                         -- NULL if provider never reported
  input_tokens_estimated      INTEGER,                         -- Conservative internal estimate
  output_tokens_estimated     INTEGER,                         -- Conservative internal estimate
  neurons_estimated           INTEGER,                         -- Cloudflare only; NULL otherwise
  unknown_usage_attempts      INTEGER NOT NULL DEFAULT 0,
  rate_limit_hits             INTEGER NOT NULL DEFAULT 0,
  daily_exhausted             BOOLEAN NOT NULL DEFAULT FALSE,
  daily_exhausted_reason      TEXT NOT NULL DEFAULT '',
  provider_limit_requests     INTEGER,
  provider_remaining_requests INTEGER,
  provider_limit_tokens       INTEGER,
  provider_remaining_tokens   INTEGER,
  provider_reset_requests     TEXT NOT NULL DEFAULT '',
  provider_reset_tokens       TEXT NOT NULL DEFAULT '',
  cooldown_until              TIMESTAMPTZ,
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT provider_daily_usage_day_provider_uniq UNIQUE (day_key, provider)
);

CREATE INDEX IF NOT EXISTS provider_daily_usage_provider_idx
  ON provider_daily_usage (provider, day_key DESC);

-- 2. Persistent per-provider monthly rollups
CREATE TABLE IF NOT EXISTS provider_monthly_usage (
  id                          SERIAL PRIMARY KEY,
  period_key                  TEXT NOT NULL,                   -- YYYY-MM (UTC)
  provider                    TEXT NOT NULL,                   -- 'cloudflare' | 'groq'
  requests_used               INTEGER NOT NULL DEFAULT 0,
  requests_failed             INTEGER NOT NULL DEFAULT 0,
  input_tokens_reported       INTEGER,
  output_tokens_reported      INTEGER,
  reasoning_tokens_reported   INTEGER,
  input_tokens_estimated      INTEGER,
  output_tokens_estimated     INTEGER,
  neurons_estimated           INTEGER,
  unknown_usage_attempts      INTEGER NOT NULL DEFAULT 0,
  estimated_cost_inr          DOUBLE PRECISION NOT NULL DEFAULT 0,
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT provider_monthly_usage_period_provider_uniq UNIQUE (period_key, provider)
);

-- 3. Server-authoritative deduplicated external provider attempt log (zero prompt content)
CREATE TABLE IF NOT EXISTS provider_attempt_logs (
  id                          BIGSERIAL PRIMARY KEY,
  request_id                  TEXT NOT NULL,                   -- Server-generated correlation ID
  idempotency_key             TEXT,                            -- Optional client dedupe key
  user_id                     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  day_key                     TEXT NOT NULL,
  period_key                  TEXT NOT NULL,
  provider                    TEXT NOT NULL,                   -- 'cloudflare' | 'groq'
  model                       TEXT NOT NULL,
  outcome                     TEXT NOT NULL,                   -- 'success' | 'failed' | 'skipped'
  error_kind                  TEXT NOT NULL DEFAULT 'none',
  error_code                  TEXT,
  http_status                 INTEGER,
  finish_reason               TEXT,
  duration_ms                 INTEGER,
  input_tokens_reported       INTEGER,                         -- NULL when unreported
  output_tokens_reported      INTEGER,                         -- NULL when unreported
  reasoning_tokens_reported   INTEGER,                         -- NULL when unreported
  input_tokens_estimated      INTEGER,                         -- Conservative estimate on failure/missing
  output_tokens_estimated     INTEGER,                         -- Conservative estimate on failure/missing
  token_usage_source          TEXT NOT NULL DEFAULT 'none',    -- 'provider_reported' | 'estimated' | 'none'
  neurons_estimated           INTEGER,
  quota_outcome               TEXT NOT NULL DEFAULT 'none',
  fallback_triggered          BOOLEAN NOT NULL DEFAULT FALSE,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT provider_attempt_logs_req_provider_uniq UNIQUE (request_id, provider)
);

CREATE INDEX IF NOT EXISTS provider_attempt_logs_day_idx
  ON provider_attempt_logs (day_key, provider);
CREATE INDEX IF NOT EXISTS provider_attempt_logs_user_period_idx
  ON provider_attempt_logs (user_id, period_key);

-- 4. Server-authoritative daily adaptive routing & quality aggregates
CREATE TABLE IF NOT EXISTS intelligence_routing_metrics (
  id                          SERIAL PRIMARY KEY,
  day_key                     TEXT NOT NULL,                   -- YYYY-MM-DD (UTC)
  routing_decision            TEXT NOT NULL,                   -- NO_CHANGE_REQUIRED | LOCAL_REFINEMENT | CLARIFICATION_REQUIRED | AI_REFINEMENT_REQUIRED
  execution_mode              TEXT NOT NULL,                   -- 'local' | 'external_ai'
  language                    TEXT NOT NULL,                   -- 'en' | 'ta' | 'mixed_ta_en' | 'other'
  total_submissions           INTEGER NOT NULL DEFAULT 0,
  successful_refinements      INTEGER NOT NULL DEFAULT 0,
  local_fallback_count        INTEGER NOT NULL DEFAULT 0,
  validation_failure_count    INTEGER NOT NULL DEFAULT 0,
  constraint_failure_count    INTEGER NOT NULL DEFAULT 0,
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT intel_routing_metrics_uniq UNIQUE (day_key, routing_decision, execution_mode, language)
);

-- 5. Client-reported privacy-safe engagement event counts (isolated from billing/API records)
CREATE TABLE IF NOT EXISTS engagement_event_counts (
  id                          SERIAL PRIMARY KEY,
  day_key                     TEXT NOT NULL,                   -- YYYY-MM-DD (UTC)
  event_name                  TEXT NOT NULL,                   -- 'refinement_completed' | 'copy' | 'edit' | 'compare' | 'return_visit'
  event_count                 INTEGER NOT NULL DEFAULT 0,
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT engagement_event_counts_day_event_uniq UNIQUE (day_key, event_name)
);

-- Rollback note (manual only, if ever required after future rollout):
--   DROP TABLE IF EXISTS engagement_event_counts;
--   DROP TABLE IF EXISTS intelligence_routing_metrics;
--   DROP TABLE IF EXISTS provider_attempt_logs;
--   DROP TABLE IF EXISTS provider_monthly_usage;
--   DROP TABLE IF EXISTS provider_daily_usage;

# Stage 2A.7D Migration Review Notes (`0002_stage2a7d_production_accounting.sql`)

**Status:** PREPARED FOR HUMAN REVIEW — NOT APPLIED TO LIVE DATABASE.  
**Supersedes (additively):** `drizzle/0001_stage2a7c_durable_accounting.sql` (safe on both fresh DBs and DBs where 2A.7C was already applied).

## Safety & Data-Preservation Guarantees
- Wrapped in `BEGIN; ... COMMIT;`.
- Strictly additive (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`).
- Zero `DROP TABLE`, `TRUNCATE`, `DELETE`, or resets of historical `users`, `workspaces`, `subscriptions`, `prompt_studio_history`, `managed_ai_monthly_usage`, or `managed_ai_daily_usage` rows.
- Does **NOT** infer historical per-provider counts from ambiguous shared tables.
- Stores **zero** prompt text, **zero** refined output, and **zero** API credentials.
- Stores only a SHA-256 `request_fingerprint` digest for idempotency conflict checks.
- **DO NOT** run `drizzle-kit push` against the live database.

## Key Stage 2A.7D Additions
1. **`accounting_schema_versions`** — explicit versioned migration marker checked by `verifyDurableAccountingReadiness()` at startup (never trusting env flags alone).
2. **`refinement_requests`** — logical request idempotency scoped to `(workspace_id, user_id, idempotency_key)` with SHA-256 fingerprint, original `day_key`/`period_key`, `allowance_hold_status`, and recovery indexes.
3. **`provider_quota_locks`** — provider-wide per-UTC-day lock & aggregate quota enforcement row so `SELECT ... FOR UPDATE` serializes capacity across **all** models sharing a provider allocation (Cloudflare, Groq, BIVIA), while `provider_daily_usage` stays strictly model-level reporting.
4. **`provider_call_reservations`** — adds `logical_request_id`, `workspace_id`, `period_key`, persisted `allocation_key`, `is_admin_diagnostic`, `reported_reasoning_tokens`, `validation_rejected`, `allowance_hold_status`, and `settlement_retry_count` with `CHECK` constraints and recovery indexes.
5. **`refinement_efficiency_daily`** — adds `rejected_ai_output_count` and `admin_diagnostic_count` with nonnegative `CHECK` constraints.
6. **Account Deletion & Retention**:
   - `refinement_requests`: `ON DELETE CASCADE` on `users` and `workspaces` (personal request keys removed immediately on deletion).
   - `admin_dev_allowance_usage`: `ON DELETE CASCADE` on `users`.
   - `provider_call_reservations`: `ON DELETE SET NULL` on `users` and `workspaces` so aggregate zero-budget operational counters stay accurate without retaining user PII.
   - Recommended retention policy: purge terminal `refinement_requests` rows older than 30 days and terminal `provider_call_reservations` rows older than 90 days (never purge active `reserved` or `pending_recovery` rows).

## Pre-Migration Checklist & Deployment Procedure
1. Take a full PostgreSQL snapshot / backup before applying.
2. Verify in a **disposable staging PostgreSQL database** first:
   ```bash
   psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f drizzle/0002_stage2a7d_production_accounting.sql
   ```
3. Verify schema readiness:
   ```sql
   SELECT version, applied_at FROM accounting_schema_versions ORDER BY applied_at DESC;
   SELECT table_name FROM information_schema.tables
   WHERE table_schema = 'public'
     AND table_name IN (
       'accounting_schema_versions',
       'refinement_requests',
       'provider_quota_locks',
       'provider_daily_usage',
       'bivia_allocation_ledger',
       'admin_dev_allowance_usage',
       'refinement_efficiency_daily',
       'provider_call_reservations'
     );
   ```
4. Apply against production **only after human approval** using `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f drizzle/0002_stage2a7d_production_accounting.sql`.
5. Restart the app while keeping:
   - `DURABLE_ACCOUNTING_ENABLED=false` (verify readiness probe first)
   - `BIVIA_ENABLED=false`
   - `ALLOW_INTERNAL_CAP_FALLBACK=false`
   - `MANAGED_AI_FREE_ONLY=true`
6. After confirming `verifyDurableAccountingReadiness()` reports `ready: true`, flip `DURABLE_ACCOUNTING_ENABLED=true` only when ready to enforce PostgreSQL reservations live.

## Rollback Plan
1. Immediately set `DURABLE_ACCOUNTING_ENABLED=false` and restart — external dispatch fails closed for durable mode while browser-local refinement continues uninterrupted, and all pre-existing tables remain untouched.
2. Because this migration is strictly additive, rollback does **not** require dropping tables. Only if a full schema cleanup is explicitly approved on a non-production database:
   ```sql
   BEGIN;
   DROP TABLE IF EXISTS "provider_call_reservations";
   DROP TABLE IF EXISTS "refinement_efficiency_daily";
   DROP TABLE IF EXISTS "admin_dev_allowance_usage";
   DROP TABLE IF EXISTS "bivia_allocation_ledger";
   DROP TABLE IF EXISTS "provider_daily_usage";
   DROP TABLE IF EXISTS "provider_quota_locks";
   DROP TABLE IF EXISTS "refinement_requests";
   DROP TABLE IF EXISTS "accounting_schema_versions";
   COMMIT;
   ```

---

# Stage 2A.7F Correction Migration Notes (`0003_stage2a7f_constraints_and_holds.sql`)

**Status:** PREPARED FOR HUMAN REVIEW — NOT APPLIED TO LIVE DATABASE.  
**Version Marker:** `20261225_0003_stage2a7f_constraints_and_holds`  
**Apply Order:** `0001_stage2a7c_durable_accounting.sql` → `0002_stage2a7d_production_accounting.sql` → `0003_stage2a7f_constraints_and_holds.sql` (strictly additive and idempotent on upgraded or fresh databases).

## What `0003` Fixes
1. **Schema-scoped Constraint Parity Repair**: Installs all 17 required `CHECK` constraints via `DO $$ ... IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = v_schema_oid AND conname = ...) $$`, fixing the Stage 2A.7E blocker where `CREATE TABLE IF NOT EXISTS` skipped constraints on previously created `0001`/`0002` tables and ensuring non-`public` schemas remain isolated.
2. **Atomic 1:1 `customer_allowance_holds`**: Creates `customer_allowance_holds` keyed 1:1 (`UNIQUE` + FK `ON DELETE CASCADE`) by `refinement_requests.logical_request_id`, recording the hold's original `period_key` and `day_key`, limits, `is_admin_dev`, status (`held` / `committed` / `released` / `expired_released`), and recovery/lookup indexes. Eliminates the split-write crash window between legacy allowance counters and durable request markers.
3. **Failed-Attempt Token Provenance**: Adds `reported_input_source` and `reported_output_source` (`'provider_reported' | 'estimated' | 'none'`) on `provider_call_reservations` with `CHECK` constraints.
4. **Full Index Guarantee**: Re-asserts all required unique and recovery indexes using `CREATE [UNIQUE] INDEX IF NOT EXISTS`.
5. **Version Marker**: Inserts `20261225_0003_stage2a7f_constraints_and_holds` into `accounting_schema_versions` with `ON CONFLICT DO NOTHING`.

## Readiness & Acceptance Test Procedure
- `PostgresDurableAccountingStore.checkReadiness()` fails immediately when `DURABLE_ACCOUNTING_ENABLED !== 'true'` (never serves cached `ready: true`) and verifies real PostgreSQL catalogs scoped to `current_schema()`: tables, columns, `pg_constraint` CHECK constraints, `pg_indexes`, `has_table_privilege(..., 'SELECT,INSERT,UPDATE')`, and the `20261225_0003_stage2a7f_constraints_and_holds` marker.
- Before approving production migration, execute the real PostgreSQL integration suite against an isolated disposable database (never `DATABASE_URL`):
  ```bash
  TEST_DATABASE_URL="postgres://user:pass@localhost:5432/disposable_test_db" \
    npx tsx --test tests/stage2a7f-postgres-integration.test.ts
  ```
- **Rollback**: Flip `DURABLE_ACCOUNTING_ENABLED=false` and restart — external dispatch fails closed immediately while local refinement remains active. Non-production full teardown adds `DROP TABLE IF EXISTS "customer_allowance_holds";` before `refinement_requests`.


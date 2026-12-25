# Stage 2A.7C Migration Review Notes

## Status
**Prepared for review only — NOT applied to any live database.**

## Migration File
- `drizzle/0001_stage2a7c_durable_accounting.sql`

## Tables Added (Strictly Additive)
1. `provider_daily_usage` — Independent per-UTC-day, per-provider, per-model counters (`cloudflare`, `groq`, `bivia`) with nullable reported token columns so unknown provider usage is never stored as fake zero.
2. `bivia_allocation_ledger` — Cumulative BIVIA allocation balance, outstanding reservations, expiry ISO timestamp, and source label (`project1_server_config`).
3. `admin_dev_allowance_usage` — Tracks verified-admin development allowance consumption separately from ordinary customer entitlements.
4. `refinement_efficiency_daily` — Daily 5-way outcome counts (`already_clear`, `local_refinement`, `bivia_decision`, `generative_ai`, `clarification_required`).
5. `provider_call_reservations` — Transactional reservation and idempotent settlement ledger keyed by unique `request_id`. Supports stale reservation recovery (`expires_at`) without holding DB locks across outbound HTTP calls.

## Data Preservation & Privacy Guarantees
- No existing table (`users`, `subscriptions`, `managed_ai_monthly_usage`, `managed_ai_daily_usage`, `prompt_studio_history`, etc.) is altered, dropped, or reset.
- No backfill or inference is performed from the legacy shared `managed_ai_daily_usage` table into per-provider rows.
- Zero prompt text, refined output, emails, or API secrets are stored in any new table.

## Deployment Steps (When Approved)
1. Take a PostgreSQL snapshot / backup before applying.
2. Run the additive SQL migration against staging first, verify `SELECT count(*) FROM provider_daily_usage;` succeeds.
3. Apply via Drizzle (`drizzle-kit push` or approved SQL runner) in production during low traffic.
4. Configure `DURABLE_ACCOUNTING_ENABLED=true` (and for BIVIA: `BIVIA_TOTAL_ALLOCATION_TOKENS`, `BIVIA_ALLOCATION_EXPIRES_AT`, `BIVIA_FREE_ALLOCATION_CONFIRMED=true` when ready for verified-admin testing).
5. Restart the server and confirm `/api/admin/api-management` reports PostgreSQL durable accounting active.
6. Monitor stale reservation sweeps (`reclaimStaleReservations`) and reconciliation deltas.

## Rollback Plan
- Disable `DURABLE_ACCOUNTING_ENABLED` (falls back to fail-closed mode blocking BIVIA and protecting zero-budget limits).
- Because all changes are additive, existing application paths remain intact; tables can remain dormant or be dropped only after explicit sign-off and backup.

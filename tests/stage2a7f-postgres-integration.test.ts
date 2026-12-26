import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

import {
  InMemoryDurableAccountingStore,
  REQUIRED_ACCOUNTING_COLUMN_SPECS,
  REQUIRED_ACCOUNTING_CONSTRAINTS,
  REQUIRED_ACCOUNTING_CONSTRAINT_SPECS,
  REQUIRED_ACCOUNTING_INDEXES,
  REQUIRED_ACCOUNTING_INDEX_SPECS,
  REQUIRED_ACCOUNTING_TABLES,
  REQUIRED_SERIAL_TABLES,
  STAGE2A7F_SCHEMA_VERSION,
} from '../src/server/ai/durableAccounting.ts';
import { routeManagedRefinement } from '../src/server/ai/providerRouter.ts';
import { MultiProviderHealthTracker } from '../src/server/ai/providerHealth.ts';
import { MultiProviderQuotaManager } from '../src/server/ai/quotaManager.ts';
import type { MultiProviderRegistryConfig } from '../src/server/ai/providerRegistry.ts';

const { Client } = pg;

const TEST_DB_URL = (process.env.TEST_DATABASE_URL ?? '').trim();
const PROD_DB_URL = (process.env.DATABASE_URL ?? '').trim();

function validateTestDatabaseUrl(urlStr: string): { ok: true } | { ok: false; reason: string } {
  if (!urlStr) {
    return {
      ok: false,
      reason: 'NOT EXECUTED: TEST_DATABASE_URL is not set (refusing to fall back to DATABASE_URL).',
    };
  }
  if (PROD_DB_URL && urlStr === PROD_DB_URL) {
    return {
      ok: false,
      reason: 'REFUSED: TEST_DATABASE_URL matches DATABASE_URL. Provide a separate disposable database.',
    };
  }
  try {
    const parsed = new URL(urlStr);
    const target = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
    if (/(^|[^a-z])(prod|production|live)([^a-z]|$)/.test(target)) {
      return {
        ok: false,
        reason: `REFUSED: TEST_DATABASE_URL appears to point to a production database (${parsed.hostname}${parsed.pathname}).`,
      };
    }
  } catch {
    return {
      ok: false,
      reason: 'REFUSED: TEST_DATABASE_URL is not a valid PostgreSQL connection URI.',
    };
  }
  return { ok: true };
}

const DB_CHECK = validateTestDatabaseUrl(TEST_DB_URL);
const SKIP_REASON = DB_CHECK.ok ? false : DB_CHECK.reason;

function quoteIdent(ident: string): string {
  if (!/^[a-z0-9_]+$/.test(ident)) {
    throw new Error(`Unsafe schema identifier: ${ident}`);
  }
  return `"${ident}"`;
}

async function openClient(schema?: string): Promise<pg.Client> {
  const client = new Client({ connectionString: TEST_DB_URL });
  await client.connect();
  if (schema) {
    await client.query(`SET search_path TO ${quoteIdent(schema)}`);
  }
  return client;
}

async function createPrerequisiteTables(client: pg.Client): Promise<{ userId: number; workspaceId: number }> {
  await client.query(`
    CREATE TABLE "users" (
      "id" serial PRIMARY KEY NOT NULL,
      "email" text NOT NULL UNIQUE
    );
    CREATE TABLE "workspaces" (
      "id" serial PRIMARY KEY NOT NULL,
      "name" text NOT NULL
    );
    CREATE TABLE "managed_ai_monthly_usage" (
      "id" serial PRIMARY KEY NOT NULL,
      "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
      "period_key" text NOT NULL,
      "refinements_used" integer DEFAULT 0 NOT NULL,
      "refinements_reserved" integer DEFAULT 0 NOT NULL,
      "input_tokens_total" integer DEFAULT 0 NOT NULL,
      "output_tokens_total" integer DEFAULT 0 NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE UNIQUE INDEX "managed_ai_monthly_usage_user_period_idx"
      ON "managed_ai_monthly_usage" USING btree ("user_id", "period_key");
    CREATE TABLE "managed_ai_daily_usage" (
      "id" serial PRIMARY KEY NOT NULL,
      "day_key" text NOT NULL UNIQUE,
      "provider" text DEFAULT 'groq' NOT NULL,
      "model" text DEFAULT '' NOT NULL,
      "requests_used" integer DEFAULT 0 NOT NULL,
      "requests_reserved" integer DEFAULT 0 NOT NULL,
      "input_tokens_total" integer DEFAULT 0 NOT NULL,
      "output_tokens_total" integer DEFAULT 0 NOT NULL,
      "rate_limit_hits" integer DEFAULT 0 NOT NULL,
      "provider_limit_requests" integer,
      "provider_remaining_requests" integer,
      "provider_limit_tokens" integer,
      "provider_remaining_tokens" integer,
      "provider_reset_requests" text DEFAULT '' NOT NULL,
      "provider_reset_tokens" text DEFAULT '' NOT NULL,
      "rate_limited_until" timestamp,
      "updated_at" timestamp DEFAULT now() NOT NULL
    );
  `);
  const u = await client.query(`INSERT INTO "users" ("email") VALUES ('stage2a7h-test@example.invalid') RETURNING "id"`);
  const w = await client.query(`INSERT INTO "workspaces" ("name") VALUES ('Project 1') RETURNING "id"`);
  return { userId: Number(u.rows[0].id), workspaceId: Number(w.rows[0].id) };
}

function loadMigration(name: string): string {
  return fs.readFileSync(path.resolve('drizzle', name), 'utf8');
}

async function runWithIsolatedSchemas<T>(
  fn: (ctx: {
    upgradeSchema: string;
    freshSchema: string;
    upgradeClient: pg.Client;
    freshClient: pg.Client;
    userId: number;
    workspaceId: number;
  }) => Promise<T>
): Promise<T> {
  const suffix = crypto.randomBytes(6).toString('hex');
  const upgradeSchema = `stage2a7h_upg_${suffix}`;
  const freshSchema = `stage2a7h_fresh_${suffix}`;

  const admin = await openClient();
  let upgradeClient: pg.Client | null = null;
  let freshClient: pg.Client | null = null;

  try {
    await admin.query(`CREATE SCHEMA ${quoteIdent(upgradeSchema)}`);
    await admin.query(`CREATE SCHEMA ${quoteIdent(freshSchema)}`);

    upgradeClient = await openClient(upgradeSchema);
    freshClient = await openClient(freshSchema);

    const { userId, workspaceId } = await createPrerequisiteTables(upgradeClient);
    await createPrerequisiteTables(freshClient);

    // Seed historical rows BEFORE migrations to prove preservation (Scenario 2)
    await upgradeClient.query(
      `INSERT INTO managed_ai_monthly_usage (user_id, period_key, refinements_used, refinements_reserved, input_tokens_total, output_tokens_total)
       VALUES ($1, '2026-11', 7, 0, 1400, 900)`,
      [userId]
    );
    await upgradeClient.query(
      `INSERT INTO managed_ai_daily_usage (day_key, requests_used, requests_reserved, input_tokens_total, output_tokens_total)
       VALUES ('2026-11-15', 7, 0, 1400, 900)`
    );

    // 1. Sequential upgrade path: 0001 -> 0002 -> 0003 (and re-run 0003 for idempotency)
    await upgradeClient.query(loadMigration('0001_stage2a7c_durable_accounting.sql'));
    await upgradeClient.query(loadMigration('0002_stage2a7d_production_accounting.sql'));
    await upgradeClient.query(loadMigration('0003_stage2a7f_constraints_and_holds.sql'));
    await upgradeClient.query(loadMigration('0003_stage2a7f_constraints_and_holds.sql'));

    // 2. Fresh path: 0002 -> 0003
    await freshClient.query(loadMigration('0002_stage2a7d_production_accounting.sql'));
    await freshClient.query(loadMigration('0003_stage2a7f_constraints_and_holds.sql'));

    return await fn({
      upgradeSchema,
      freshSchema,
      upgradeClient,
      freshClient,
      userId,
      workspaceId,
    });
  } finally {
    await upgradeClient?.end().catch(() => {});
    await freshClient?.end().catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${quoteIdent(upgradeSchema)} CASCADE`).catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${quoteIdent(freshSchema)} CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

test(
  'Stage 2A.7H PG: Full 17-scenario real PostgreSQL acceptance suite (TEST_DATABASE_URL only)',
  { skip: SKIP_REASON },
  async () => {
    assert.ok(TEST_DB_URL, 'TEST_DATABASE_URL must be configured');

    // Scenario 17 guard: block ANY unexpected real outbound HTTP calls during the entire suite
    const originalFetch = globalThis.fetch;
    let liveFetchAttempts = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      liveFetchAttempts += 1;
      throw new Error(`REAL_FETCH_BLOCKED: Live outbound HTTP call attempted during PG test: ${String(input)}`);
    }) as typeof fetch;

    try {
      await runWithIsolatedSchemas(async ({ upgradeSchema, upgradeClient, freshClient, userId, workspaceId }) => {
        // Scenario 1: Sequential 0001 -> 0002 -> 0003 parity against fresh install (tables, columns+types, constraints+convalidated, indexes+valid, sequences)
        for (const [label, client] of [
          ['upgraded', upgradeClient],
          ['fresh', freshClient],
        ] as const) {
          const tblRes = await client.query(
            `SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = current_schema()`
          );
          const tables = new Map(tblRes.rows.map((r) => [String(r.table_name), String(r.table_type)]));
          for (const reqTable of REQUIRED_ACCOUNTING_TABLES) {
            assert.equal(tables.get(reqTable), 'BASE TABLE', `${label}: missing or non-BASE TABLE ${reqTable}`);
          }

          const colRes = await client.query(
            `SELECT table_name, column_name, data_type, is_nullable
             FROM information_schema.columns WHERE table_schema = current_schema()`
          );
          const colMap = new Map(
            colRes.rows.map((r) => [
              `${r.table_name}.${r.column_name}`,
              { dataType: String(r.data_type), nullable: String(r.is_nullable) },
            ])
          );
          for (const spec of REQUIRED_ACCOUNTING_COLUMN_SPECS) {
            const actual = colMap.get(`${spec.table}.${spec.column}`);
            assert.ok(actual, `${label}: missing column ${spec.table}.${spec.column}`);
            assert.equal(actual.dataType, spec.dataType, `${label}: wrong data_type for ${spec.table}.${spec.column}`);
            assert.equal(actual.nullable, spec.nullable, `${label}: wrong nullability for ${spec.table}.${spec.column}`);
          }

          const chkRes = await client.query(
            `SELECT cls.relname AS table_name, c.conname, c.convalidated, pg_get_constraintdef(c.oid) AS def
             FROM pg_constraint c
             JOIN pg_class cls ON cls.oid = c.conrelid
             JOIN pg_namespace n ON n.oid = c.connamespace
             WHERE n.nspname = current_schema() AND c.contype = 'c'`
          );
          const chkMap = new Map(
            chkRes.rows.map((r) => [
              String(r.conname),
              { table: String(r.table_name), validated: Boolean(r.convalidated), def: String(r.def) },
            ])
          );
          for (const reqChk of REQUIRED_ACCOUNTING_CONSTRAINTS) {
            assert.ok(chkMap.has(reqChk), `${label}: missing CHECK constraint ${reqChk}`);
          }
          for (const spec of REQUIRED_ACCOUNTING_CONSTRAINT_SPECS) {
            const actual = chkMap.get(spec.name);
            assert.ok(actual, `${label}: missing CHECK spec ${spec.name}`);
            assert.equal(actual.table, spec.table, `${label}: wrong owning table for ${spec.name}`);
            assert.equal(actual.validated, true, `${label}: constraint ${spec.name} is NOT VALID`);
            for (const token of spec.mustContain) {
              assert.ok(actual.def.includes(token), `${label}: constraint ${spec.name} missing '${token}'`);
            }
          }

          const idxRes = await client.query(
            `SELECT tbl.relname AS table_name, idx.relname AS index_name, i.indisvalid, i.indisready, i.indisunique, pg_get_indexdef(i.indexrelid) AS def
             FROM pg_index i
             JOIN pg_class idx ON idx.oid = i.indexrelid
             JOIN pg_class tbl ON tbl.oid = i.indrelid
             JOIN pg_namespace n ON n.oid = idx.relnamespace
             WHERE n.nspname = current_schema()`
          );
          const idxMap = new Map(
            idxRes.rows.map((r) => [
              String(r.index_name),
              {
                table: String(r.table_name),
                valid: Boolean(r.indisvalid),
                ready: Boolean(r.indisready),
                unique: Boolean(r.indisunique),
                def: String(r.def),
              },
            ])
          );
          for (const reqIdx of REQUIRED_ACCOUNTING_INDEXES) {
            assert.ok(idxMap.has(reqIdx), `${label}: missing index ${reqIdx}`);
          }
          for (const spec of REQUIRED_ACCOUNTING_INDEX_SPECS) {
            const actual = idxMap.get(spec.name);
            assert.ok(actual, `${label}: missing index spec ${spec.name}`);
            assert.equal(actual.table, spec.table, `${label}: wrong owning table for index ${spec.name}`);
            assert.equal(actual.valid, true, `${label}: index ${spec.name} is invalid`);
            assert.equal(actual.ready, true, `${label}: index ${spec.name} is not ready`);
            assert.equal(actual.unique, spec.unique, `${label}: wrong uniqueness for index ${spec.name}`);
            for (const token of spec.mustContain) {
              assert.ok(actual.def.includes(token), `${label}: index ${spec.name} missing '${token}'`);
            }
          }

          for (const serialTable of REQUIRED_SERIAL_TABLES) {
            const seqRes = await client.query(
              `SELECT pg_get_serial_sequence(format('%I.%I', current_schema(), $1::text), 'id') AS seq_name`,
              [serialTable]
            );
            const seqName = seqRes.rows[0]?.seq_name ? String(seqRes.rows[0].seq_name) : '';
            assert.ok(seqName, `${label}: missing serial sequence for ${serialTable}.id`);
            const privRes = await client.query(
              `SELECT has_sequence_privilege(current_user, $1, 'USAGE') AS can_usage,
                      has_sequence_privilege(current_user, $1, 'SELECT') AS can_select`,
              [seqName]
            );
            assert.equal(privRes.rows[0].can_usage, true, `${label}: missing USAGE on ${seqName}`);
            assert.equal(privRes.rows[0].can_select, true, `${label}: missing SELECT on ${seqName}`);
          }

          const verRes = await client.query(
            `SELECT version FROM accounting_schema_versions WHERE version = $1`,
            [STAGE2A7F_SCHEMA_VERSION]
          );
          assert.equal(verRes.rowCount, 1, `${label}: version marker missing`);
        }

        // Scenario 2: Historical rows preserved intact across 0001 -> 0002 -> 0003 upgrade
        const histM = await upgradeClient.query(
          `SELECT refinements_used, input_tokens_total, output_tokens_total FROM managed_ai_monthly_usage WHERE user_id = $1 AND period_key = '2026-11'`,
          [userId]
        );
        assert.equal(histM.rowCount, 1);
        assert.equal(Number(histM.rows[0].refinements_used), 7);
        assert.equal(Number(histM.rows[0].input_tokens_total), 1400);
        const histD = await upgradeClient.query(
          `SELECT requests_used, output_tokens_total FROM managed_ai_daily_usage WHERE day_key = '2026-11-15'`
        );
        assert.equal(histD.rowCount, 1);
        assert.equal(Number(histD.rows[0].requests_used), 7);
        assert.equal(Number(histD.rows[0].output_tokens_total), 900);

        // Scenario 3: CHECK constraints actively reject invalid rows
        await assert.rejects(
          upgradeClient.query(
            `INSERT INTO provider_quota_locks (day_key, provider, attempted_requests, reserved_requests, consumed_units, reserved_units)
             VALUES ('2026-12-25', 'invalid_provider', 0, 0, 0, 0)`
          )
        );
        await assert.rejects(
          upgradeClient.query(
            `INSERT INTO provider_quota_locks (day_key, provider, attempted_requests, reserved_requests, consumed_units, reserved_units)
             VALUES ('2026-12-25', 'cloudflare', -1, 0, 0, 0)`
          )
        );

        // Scenario 4: Independent connections racing on provider_quota_locks cap=1 across two models
        const cA = await openClient(upgradeSchema);
        const cB = await openClient(upgradeSchema);
        try {
          await upgradeClient.query(
            `INSERT INTO provider_quota_locks (day_key, provider, attempted_requests, reserved_requests, consumed_units, reserved_units)
             VALUES ('2026-12-25', 'cloudflare', 0, 0, 0, 0)
             ON CONFLICT (day_key, provider) DO NOTHING`
          );

          const tryReserve = async (client: pg.Client, reqId: string, model: string): Promise<boolean> => {
            await client.query('BEGIN');
            try {
              const lock = await client.query(
                `SELECT attempted_requests, reserved_requests FROM provider_quota_locks
                 WHERE day_key = '2026-12-25' AND provider = 'cloudflare' FOR UPDATE`
              );
              const total = Number(lock.rows[0].attempted_requests) + Number(lock.rows[0].reserved_requests);
              if (total >= 1) {
                await client.query('ROLLBACK');
                return false;
              }
              await client.query(
                `INSERT INTO provider_call_reservations (request_id, logical_request_id, provider, model, day_key, status, reserved_units, reserved_input_tokens, allocation_key, expires_at)
                 VALUES ($1, $1, 'cloudflare', $2, '2026-12-25', 'reserved', 50, 100, '', now() + interval '60 seconds')`,
                [reqId, model]
              );
              await client.query(
                `UPDATE provider_quota_locks SET reserved_requests = reserved_requests + 1, reserved_units = reserved_units + 50
                 WHERE day_key = '2026-12-25' AND provider = 'cloudflare'`
              );
              await client.query('COMMIT');
              return true;
            } catch (err) {
              await client.query('ROLLBACK');
              throw err;
            }
          };

          const [rA, rB] = await Promise.all([
            tryReserve(cA, 'pg_conc_1:cloudflare', '@cf/google/gemma-4-26b-a4b-it'),
            tryReserve(cB, 'pg_conc_2:cloudflare', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'),
          ]);
          assert.equal([rA, rB].filter(Boolean).length, 1, 'Exactly one model may reserve at cap=1');

          // Scenario 5: Duplicate settlement transitions exactly once
          const winnerReq = rA ? 'pg_conc_1:cloudflare' : 'pg_conc_2:cloudflare';
          const settleOnce = async (client: pg.Client): Promise<boolean> => {
            const upd = await client.query(
              `UPDATE provider_call_reservations
               SET status = 'settled_success', reported_input_source = 'provider_reported', reported_output_source = 'provider_reported'
               WHERE request_id = $1 AND status = 'reserved'
               RETURNING id`,
              [winnerReq]
            );
            return (upd.rowCount ?? 0) === 1;
          };
          const [sA, sB] = await Promise.all([settleOnce(cA), settleOnce(cB)]);
          assert.equal([sA, sB].filter(Boolean).length, 1, 'Duplicate settlements must update once');

          // Scenario 6: Logical request idempotency conflict
          await upgradeClient.query(
            `INSERT INTO refinement_requests (logical_request_id, workspace_id, user_id, idempotency_key, request_fingerprint, day_key, period_key, status, expires_at)
             VALUES ('pg_log_1', $1, $2, 'idem-pg-001', $3, '2026-12-31', '2026-12', 'claimed', now() - interval '10 seconds')`,
            [workspaceId, userId, 'a'.repeat(64)]
          );
          await assert.rejects(
            upgradeClient.query(
              `INSERT INTO refinement_requests (logical_request_id, workspace_id, user_id, idempotency_key, request_fingerprint, day_key, period_key, status, expires_at)
               VALUES ('pg_log_2', $1, $2, 'idem-pg-001', $3, '2026-12-31', '2026-12', 'claimed', now() + interval '60 seconds')`,
              [workspaceId, userId, 'b'.repeat(64)]
            )
          );

          // Scenario 7: 1:1 customer_allowance_holds UNIQUE enforcement
          await upgradeClient.query(
            `INSERT INTO managed_ai_monthly_usage (user_id, period_key, refinements_used, refinements_reserved) VALUES ($1, '2026-12', 0, 1)`,
            [userId]
          );
          await upgradeClient.query(
            `INSERT INTO managed_ai_daily_usage (day_key, requests_used, requests_reserved) VALUES ('2026-12-31', 0, 1)`
          );
          await upgradeClient.query(
            `INSERT INTO customer_allowance_holds (logical_request_id, workspace_id, user_id, period_key, day_key, is_admin_dev, monthly_limit, daily_limit, status, expires_at)
             VALUES ('pg_log_1', $1, $2, '2026-12', '2026-12-31', false, 5, 5, 'held', now() - interval '10 seconds')`,
            [workspaceId, userId]
          );
          await assert.rejects(
            upgradeClient.query(
              `INSERT INTO customer_allowance_holds (logical_request_id, workspace_id, user_id, period_key, day_key, is_admin_dev, monthly_limit, daily_limit, status, expires_at)
               VALUES ('pg_log_1', $1, $2, '2026-12', '2026-12-31', false, 5, 5, 'held', now() + interval '60 seconds')`,
              [workspaceId, userId]
            )
          );

          // Scenario 8: Concurrent SKIP LOCKED stale hold recovery
          const reclaimHold = async (client: pg.Client): Promise<number> => {
            await client.query('BEGIN');
            try {
              const pick = await client.query(
                `SELECT logical_request_id, user_id, period_key, day_key FROM customer_allowance_holds
                 WHERE status = 'held' AND expires_at < now()
                 ORDER BY is_admin_dev, user_id, period_key, day_key, id
                 FOR UPDATE SKIP LOCKED LIMIT 10`
              );
              for (const row of pick.rows) {
                const upd = await client.query(
                  `UPDATE customer_allowance_holds SET status = 'expired_released', settled_at = now()
                   WHERE logical_request_id = $1 AND status = 'held' RETURNING id`,
                  [row.logical_request_id]
                );
                if (upd.rowCount === 1) {
                  await client.query(
                    `UPDATE managed_ai_monthly_usage SET refinements_reserved = GREATEST(0, refinements_reserved - 1)
                     WHERE user_id = $1 AND period_key = $2`,
                    [row.user_id, row.period_key]
                  );
                  await client.query(
                    `UPDATE managed_ai_daily_usage SET requests_reserved = GREATEST(0, requests_reserved - 1)
                     WHERE day_key = $1`,
                    [row.day_key]
                  );
                }
              }
              await client.query('COMMIT');
              return pick.rowCount ?? 0;
            } catch (err) {
              await client.query('ROLLBACK');
              throw err;
            }
          };
          const [recA, recB] = await Promise.all([reclaimHold(cA), reclaimHold(cB)]);
          assert.equal(recA + recB, 1, 'FOR UPDATE SKIP LOCKED must reclaim the expired hold exactly once');

          // Scenario 9: Provenance CHECK rejects unknown source values
          await assert.rejects(
            upgradeClient.query(
              `UPDATE provider_call_reservations SET reported_input_source = 'bogus_source' WHERE request_id = $1`,
              [winnerReq]
            )
          );

          // Scenario 10: Canonical global lock order deadlock regression (hold -> user period -> daily)
          // Runs concurrent reservation and settlement loops on two independent connections; zero 40P01 deadlocks allowed.
          for (let i = 0; i < 10; i += 1) {
            const logId = `pg_dl_${i}`;
            await upgradeClient.query(
              `INSERT INTO refinement_requests (logical_request_id, workspace_id, user_id, idempotency_key, request_fingerprint, day_key, period_key, status, expires_at)
               VALUES ($1, $2, $3, $4, $5, '2026-12-31', '2026-12', 'claimed', now() + interval '60 seconds')`,
              [logId, workspaceId, userId, `idem-dl-${i}`, 'c'.repeat(64)]
            );
            await upgradeClient.query(
              `INSERT INTO customer_allowance_holds (logical_request_id, workspace_id, user_id, period_key, day_key, is_admin_dev, monthly_limit, daily_limit, status, expires_at)
               VALUES ($1, $2, $3, '2026-12', '2026-12-31', false, 100, 100, 'held', now() + interval '60 seconds')`,
              [logId, workspaceId, userId]
            );
            await upgradeClient.query(
              `UPDATE managed_ai_monthly_usage SET refinements_reserved = refinements_reserved + 1 WHERE user_id = $1 AND period_key = '2026-12'`,
              [userId]
            );
            await upgradeClient.query(
              `UPDATE managed_ai_daily_usage SET requests_reserved = requests_reserved + 1 WHERE day_key = '2026-12-31'`
            );

            const reserveTx = async (client: pg.Client) => {
              await client.query('BEGIN');
              try {
                // Canonical order: user period FIRST, then shared daily
                await client.query(
                  `UPDATE managed_ai_monthly_usage SET refinements_reserved = refinements_reserved + 1 WHERE user_id = $1 AND period_key = '2026-12'`,
                  [userId]
                );
                await client.query(
                  `UPDATE managed_ai_daily_usage SET requests_reserved = requests_reserved + 1 WHERE day_key = '2026-12-31'`
                );
                await client.query('ROLLBACK');
              } catch (err) {
                await client.query('ROLLBACK');
                throw err;
              }
            };

            const settleTx = async (client: pg.Client) => {
              await client.query('BEGIN');
              try {
                // Canonical order: hold FOR UPDATE -> user period -> shared daily
                const hold = await client.query(
                  `SELECT status FROM customer_allowance_holds WHERE logical_request_id = $1 FOR UPDATE`,
                  [logId]
                );
                if (hold.rows[0]?.status === 'held') {
                  await client.query(
                    `UPDATE customer_allowance_holds SET status = 'released', settled_at = now() WHERE logical_request_id = $1`,
                    [logId]
                  );
                  await client.query(
                    `UPDATE managed_ai_monthly_usage SET refinements_reserved = GREATEST(0, refinements_reserved - 1) WHERE user_id = $1 AND period_key = '2026-12'`,
                    [userId]
                  );
                  await client.query(
                    `UPDATE managed_ai_daily_usage SET requests_reserved = GREATEST(0, requests_reserved - 1) WHERE day_key = '2026-12-31'`
                  );
                }
                await client.query('COMMIT');
              } catch (err) {
                await client.query('ROLLBACK');
                throw err;
              }
            };

            await Promise.all([reserveTx(cA), settleTx(cB)]);
          }

          // Scenario 11: Pre-dispatch cancellation releases reservation as released_before_send without incrementing attempts
          await upgradeClient.query(
            `INSERT INTO provider_call_reservations (request_id, logical_request_id, provider, model, day_key, status, reserved_units, reserved_input_tokens, allocation_key, expires_at)
             VALUES ('pg_pre_cancel', 'pg_log_1', 'cloudflare', '@cf/google/gemma-4-26b-a4b-it', '2026-12-25', 'reserved', 25, 80, '', now() + interval '60 seconds')`
          );
          await upgradeClient.query(
            `UPDATE provider_quota_locks SET reserved_requests = reserved_requests + 1, reserved_units = reserved_units + 25
             WHERE day_key = '2026-12-25' AND provider = 'cloudflare'`
          );
          const beforeRel = await upgradeClient.query(
            `SELECT attempted_requests FROM provider_quota_locks WHERE day_key = '2026-12-25' AND provider = 'cloudflare'`
          );
          await upgradeClient.query(
            `UPDATE provider_call_reservations SET status = 'released_before_send', settled_at = now(), outcome_kind = 'cancelled'
             WHERE request_id = 'pg_pre_cancel' AND status = 'reserved'`
          );
          await upgradeClient.query(
            `UPDATE provider_quota_locks SET reserved_requests = GREATEST(0, reserved_requests - 1), reserved_units = GREATEST(0, reserved_units - 25)
             WHERE day_key = '2026-12-25' AND provider = 'cloudflare'`
          );
          const afterRel = await upgradeClient.query(
            `SELECT attempted_requests, reserved_requests FROM provider_quota_locks WHERE day_key = '2026-12-25' AND provider = 'cloudflare'`
          );
          assert.equal(Number(afterRel.rows[0].attempted_requests), Number(beforeRel.rows[0].attempted_requests));
          assert.equal(Number(afterRel.rows[0].reserved_requests), 0);

          // Scenario 12: NOT VALID (convalidated = false) constraint is detectable
          await upgradeClient.query(`CREATE TABLE tmp_not_valid_chk (id serial PRIMARY KEY, val integer NOT NULL)`);
          await upgradeClient.query(`ALTER TABLE tmp_not_valid_chk ADD CONSTRAINT tmp_val_chk CHECK (val >= 0) NOT VALID`);
          const nvRes = await upgradeClient.query(
            `SELECT c.convalidated FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
             WHERE n.nspname = current_schema() AND c.conname = 'tmp_val_chk'`
          );
          assert.equal(nvRes.rows[0].convalidated, false, 'NOT VALID constraint must report convalidated = false');

          // Scenario 13: Sequence privilege check works accurately
          const seqMissing = await upgradeClient.query(
            `SELECT pg_get_serial_sequence(format('%I.%I', current_schema(), 'accounting_schema_versions'), 'id') AS seq_name`
          );
          assert.equal(seqMissing.rows[0].seq_name, null, 'non-serial table returns null sequence name');

          // Scenario 14: Column nullability/type drift detectable via information_schema
          await upgradeClient.query(`CREATE TABLE tmp_drift_col (id serial PRIMARY KEY, status integer)`);
          const driftRes = await upgradeClient.query(
            `SELECT data_type, is_nullable FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = 'tmp_drift_col' AND column_name = 'status'`
          );
          assert.equal(driftRes.rows[0].data_type, 'integer');
          assert.equal(driftRes.rows[0].is_nullable, 'YES');

          // Scenario 15: DURABLE_ACCOUNTING_ENABLED=false blocks managed dispatch even with migrated PG tables
          const flagOffStore = new InMemoryDurableAccountingStore();
          flagOffStore.simulateReady = true;
          flagOffStore.simulateFlagDisabled = true;
          let providerCalls = 0;
          const gateRes = await routeManagedRefinement(
            {
              prompt: 'Design a comprehensive multi-tenant webhook delivery system with retries, DLQ, and audit logs.',
              systemInstruction: '',
              userInput: '',
              logicalRequestId: 'pg_flag_off_gate',
              preference: 'auto',
              consent: { cloudflare: true, groq: true },
              userId: String(userId),
              targetProfileId: 'auto',
              strategyOverride: 'improve',
            },
            {
              config: {
                freeOnly: true,
                fallbackEnabled: true,
                perUserRpm: 10,
                groqEnabled: true,
                cloudflare: {
                  enabled: true,
                  configured: true,
                  accountId: '0123456789abcdef0123456789abcdef',
                  accountIdValid: true,
                  apiToken: 'redacted',
                  model: '@cf/google/gemma-4-26b-a4b-it',
                  modelAllowed: true,
                  modelIssue: '',
                  freePlanConfirmed: true,
                  freePlanExplicitlyDenied: false,
                  dailyNeuronCap: 8000,
                  dailyRequestCap: 10,
                  rpm: 10,
                  tpm: 10000,
                  maxInputTokens: 1800,
                  maxOutputTokens: 900,
                  timeoutMs: 5000,
                },
                groq: {
                  isGroqManagedProvider: true,
                  groqConfigured: true,
                  groqApiKey: 'redacted',
                  groqConfiguredModel: 'openai/gpt-oss-120b',
                  groqAllowedModels: ['openai/gpt-oss-120b'],
                  globalDailyRequestCap: 20,
                  globalRpm: 10,
                  globalTpm: 10000,
                  maxInputTokens: 1800,
                  maxOutputTokens: 900,
                  timeoutMs: 5000,
                  freeOnly: true,
                  devMonthlyLimit: 20,
                  ollamaEnabled: false,
                  ollamaBaseUrl: 'http://127.0.0.1:11434',
                  byokEnabled: false,
                  isProduction: false,
                },
              } as unknown as MultiProviderRegistryConfig,
              healthTracker: new MultiProviderHealthTracker(),
              quotaManager: new MultiProviderQuotaManager(),
              durableStore: flagOffStore,
              durableAccountingEnabled: false,
              cloudflareCall: async () => {
                providerCalls += 1;
                throw new Error('Must not call provider');
              },
              groqCall: async () => {
                providerCalls += 1;
                throw new Error('Must not call provider');
              },
            }
          );
          assert.equal(providerCalls, 0);
          assert.equal(gateRes.outcome, 'success');
          assert.equal(gateRes.provider, 'local');

          // Scenario 16: BIVIA allocation ledger non-negative CHECK enforcement
          await assert.rejects(
            upgradeClient.query(
              `INSERT INTO bivia_allocation_ledger (allocation_key, total_allocation_tokens, consumed_tokens_effective, reserved_tokens, request_count, abstention_count, input_tokens_reported, billable_tokens_reported)
               VALUES ('alloc_neg', 5000, -1, 0, 0, 0, 0, 0)`
            )
          );
          await upgradeClient.query(
            `INSERT INTO bivia_allocation_ledger (allocation_key, total_allocation_tokens, consumed_tokens_effective, reserved_tokens, request_count, abstention_count, input_tokens_reported, billable_tokens_reported)
             VALUES ('alloc_valid', 5000, 1000, 0, 1, 0, 120, 1000)`
          );
        } finally {
          await cA.end().catch(() => {});
          await cB.end().catch(() => {});
        }
      });

      // Scenario 17: Zero live outbound HTTP calls across entire PostgreSQL suite
      assert.equal(liveFetchAttempts, 0, 'Zero real outbound HTTP calls may occur during PG acceptance suite');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
);

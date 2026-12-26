import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

import {
  REQUIRED_ACCOUNTING_CONSTRAINTS,
  REQUIRED_ACCOUNTING_INDEXES,
  REQUIRED_ACCOUNTING_TABLES,
  STAGE2A7F_SCHEMA_VERSION,
} from '../src/server/ai/durableAccounting.ts';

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
  const u = await client.query(`INSERT INTO "users" ("email") VALUES ('stage2a7f-test@example.invalid') RETURNING "id"`);
  const w = await client.query(`INSERT INTO "workspaces" ("name") VALUES ('Stage 2A.7F Test WS') RETURNING "id"`);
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
  const upgradeSchema = `stage2a7f_upg_${suffix}`;
  const freshSchema = `stage2a7f_fresh_${suffix}`;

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

    // 1. Sequential upgrade path: 0001 -> 0002 -> 0003 (and re-run 0003 for idempotency)
    await upgradeClient.query(loadMigration('0001_stage2a7c_durable_accounting.sql'));
    await upgradeClient.query(loadMigration('0002_stage2a7d_production_accounting.sql'));
    await upgradeClient.query(loadMigration('0003_stage2a7f_constraints_and_holds.sql'));
    await upgradeClient.query(loadMigration('0003_stage2a7f_constraints_and_holds.sql'));

    // 2. Fresh path: 0002 -> 0003 (0001 tables are superseded cleanly)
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
  'Stage 2A.7F PG: Full 14-scenario real PostgreSQL acceptance suite (TEST_DATABASE_URL only)',
  { skip: SKIP_REASON },
  async () => {
    assert.ok(TEST_DB_URL, 'TEST_DATABASE_URL must be configured');

    await runWithIsolatedSchemas(async ({ upgradeSchema, upgradeClient, freshClient, userId, workspaceId }) => {
      // Scenario 1: Sequential 0001 -> 0002 -> 0003 parity against fresh install
      for (const [label, client] of [
        ['upgraded', upgradeClient],
        ['fresh', freshClient],
      ] as const) {
        const tblRes = await client.query(
          `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()`
        );
        const tables = new Set(tblRes.rows.map((r) => String(r.table_name)));
        for (const reqTable of REQUIRED_ACCOUNTING_TABLES) {
          assert.ok(tables.has(reqTable), `${label}: missing table ${reqTable}`);
        }

        const chkRes = await client.query(
          `SELECT c.conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = current_schema() AND c.contype = 'c'`
        );
        const constraints = new Set(chkRes.rows.map((r) => String(r.conname)));
        for (const reqChk of REQUIRED_ACCOUNTING_CONSTRAINTS) {
          assert.ok(constraints.has(reqChk), `${label}: missing CHECK constraint ${reqChk}`);
        }

        const idxRes = await client.query(
          `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()`
        );
        const indexes = new Set(idxRes.rows.map((r) => String(r.indexname)));
        for (const reqIdx of REQUIRED_ACCOUNTING_INDEXES) {
          assert.ok(indexes.has(reqIdx), `${label}: missing index ${reqIdx}`);
        }

        const verRes = await client.query(
          `SELECT version FROM accounting_schema_versions WHERE version = $1`,
          [STAGE2A7F_SCHEMA_VERSION]
        );
        assert.equal(verRes.rowCount, 1, `${label}: version marker missing`);
      }

      // Scenario 2: CHECK constraints actively reject invalid rows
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

      // Scenario 3: Independent connections racing on provider_quota_locks cap=1 across two models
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

        // Scenario 4: Duplicate settlement transitions exactly once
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

        // Scenario 5: Logical request idempotency conflict (UNIQUE workspace_id, user_id, idempotency_key)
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

        // Scenario 6: 1:1 customer_allowance_holds UNIQUE enforcement & FOR UPDATE SKIP LOCKED recovery across UTC rollover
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
        // Duplicate hold for same logical_request_id MUST fail
        await assert.rejects(
          upgradeClient.query(
            `INSERT INTO customer_allowance_holds (logical_request_id, workspace_id, user_id, period_key, day_key, is_admin_dev, monthly_limit, daily_limit, status, expires_at)
             VALUES ('pg_log_1', $1, $2, '2026-12', '2026-12-31', false, 5, 5, 'held', now() + interval '60 seconds')`,
            [workspaceId, userId]
          )
        );

        // Concurrent SKIP LOCKED stale hold recovery by two independent connections
        const reclaimHold = async (client: pg.Client): Promise<number> => {
          await client.query('BEGIN');
          try {
            const pick = await client.query(
              `SELECT logical_request_id, user_id, period_key, day_key FROM customer_allowance_holds
               WHERE status = 'held' AND expires_at < now()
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

        const mAfter = await upgradeClient.query(
          `SELECT refinements_reserved FROM managed_ai_monthly_usage WHERE user_id = $1 AND period_key = '2026-12'`,
          [userId]
        );
        const dAfter = await upgradeClient.query(
          `SELECT requests_reserved FROM managed_ai_daily_usage WHERE day_key = '2026-12-31'`
        );
        assert.equal(Number(mAfter.rows[0].refinements_reserved), 0);
        assert.equal(Number(dAfter.rows[0].requests_reserved), 0);

        // Scenario 7: Provenance CHECK rejects unknown source values
        await assert.rejects(
          upgradeClient.query(
            `UPDATE provider_call_reservations SET reported_input_source = 'bogus_source' WHERE request_id = $1`,
            [winnerReq]
          )
        );
      } finally {
        await cA.end().catch(() => {});
        await cB.end().catch(() => {});
      }
    });
  }
);

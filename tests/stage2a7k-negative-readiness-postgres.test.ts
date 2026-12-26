import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type pg from 'pg';
import { TEST_DB_URL, SKIP_REASON, runWithIsolatedSchemas } from './disposablePostgres.ts';
import { stripProductionProviderSecrets } from './outboundNetworkGuard.ts';

function runNegativeReadinessWorker(schema: string, expectHint?: string, role?: string): void {
  const workerPath = path.resolve('tests/fixtures/stage2a7k-readiness-worker.ts');
  const env: NodeJS.ProcessEnv = { ...process.env };
  stripProductionProviderSecrets(env);
  Object.assign(env, {
    TEST_DATABASE_URL: TEST_DB_URL,
    STAGE2A7K_WORKER_SCHEMA: schema,
    STAGE2A7K_EXPECT_HINT: expectHint ?? '',
    STAGE2A7K_WORKER_ROLE: role ?? '',
    DURABLE_ACCOUNTING_ENABLED: 'true',
  });
  execFileSync(process.execPath, ['--import', 'tsx', workerPath, 'negative-readiness'], {
    cwd: process.cwd(),
    env,
    stdio: 'pipe',
  });
}

test(
  'Stage 2A.7K Negative Readiness: Every incompatible PostgreSQL schema blocks external dispatch',
  { skip: SKIP_REASON },
  async (t) => {
    const mutations: Array<{
      name: string;
      mutate: (client: pg.Client) => Promise<void>;
      expectHint?: string;
    }> = [
      {
        name: '1. missing table (customer_allowance_holds)',
        mutate: async (c) => {
          await c.query(`DROP TABLE customer_allowance_holds`);
        },
        expectHint: 'customer_allowance_holds',
      },
      {
        name: '2. missing column (validation_rejected)',
        mutate: async (c) => {
          await c.query(`ALTER TABLE provider_call_reservations DROP COLUMN validation_rejected`);
        },
        expectHint: 'validation_rejected',
      },
      {
        name: '3. incorrect column type (reported_reasoning_tokens -> text)',
        mutate: async (c) => {
          await c.query(`ALTER TABLE provider_call_reservations DROP CONSTRAINT provider_call_res_nonneg_chk`);
          await c.query(`ALTER TABLE provider_call_reservations ALTER COLUMN reported_reasoning_tokens TYPE text`);
          await c.query(`
            ALTER TABLE provider_call_reservations ADD CONSTRAINT provider_call_res_nonneg_chk CHECK (
              "reserved_units" >= 0 AND
              "reserved_input_tokens" >= 0 AND
              "settlement_retry_count" >= 0 AND
              ("settled_units" IS NULL OR "settled_units" >= 0) AND
              ("reported_input_tokens" IS NULL OR "reported_input_tokens" >= 0) AND
              ("reported_output_tokens" IS NULL OR "reported_output_tokens" >= 0) AND
              ("reported_billable_tokens" IS NULL OR "reported_billable_tokens" >= 0) AND
              ("effective_billable_tokens" IS NULL OR "effective_billable_tokens" >= 0)
            )
          `);
        },
        expectHint: 'reported_reasoning_tokens',
      },
      {
        name: '4. incorrect column nullability (validation_rejected -> nullable)',
        mutate: async (c) => {
          await c.query(`ALTER TABLE provider_call_reservations ALTER COLUMN validation_rejected DROP NOT NULL`);
        },
        expectHint: 'validation_rejected',
      },
      {
        name: '5. invalid constraint definition (provider_quota_locks_provider_chk)',
        mutate: async (c) => {
          await c.query(`ALTER TABLE provider_quota_locks DROP CONSTRAINT provider_quota_locks_provider_chk`);
          await c.query(
            `ALTER TABLE provider_quota_locks ADD CONSTRAINT provider_quota_locks_provider_chk CHECK (provider IN ('cloudflare'))`
          );
        },
        expectHint: 'provider_quota_locks_provider_chk',
      },
      {
        name: '6. unvalidated constraint (convalidated = false)',
        mutate: async (c) => {
          await c.query(`ALTER TABLE provider_quota_locks DROP CONSTRAINT provider_quota_locks_provider_chk`);
          await c.query(
            `ALTER TABLE provider_quota_locks ADD CONSTRAINT provider_quota_locks_provider_chk CHECK (provider IN ('cloudflare', 'groq', 'bivia')) NOT VALID`
          );
        },
        expectHint: 'provider_quota_locks_provider_chk',
      },
      {
        name: '7. missing required unique index (provider_quota_locks_day_provider_idx)',
        mutate: async (c) => {
          await c.query(`DROP INDEX provider_quota_locks_day_provider_idx`);
        },
        expectHint: 'provider_quota_locks_day_provider_idx',
      },
      {
        name: '8. non-unique replacement for required unique index',
        mutate: async (c) => {
          await c.query(`DROP INDEX provider_quota_locks_day_provider_idx`);
          await c.query(
            `CREATE INDEX provider_quota_locks_day_provider_idx ON provider_quota_locks (day_key, provider)`
          );
        },
        expectHint: 'provider_quota_locks_day_provider_idx',
      },
      {
        name: '9. missing serial sequence default / linkage (provider_call_reservations.id)',
        mutate: async (c) => {
          await c.query(`ALTER TABLE provider_call_reservations ALTER COLUMN id DROP DEFAULT`);
          const seqRes = await c.query(
            `SELECT pg_get_serial_sequence(format('%I.%I', current_schema(), 'provider_call_reservations'), 'id') AS s`
          );
          if (seqRes.rows[0]?.s) {
            await c.query(`ALTER SEQUENCE ${seqRes.rows[0].s} OWNED BY NONE`);
          }
        },
        expectHint: 'provider_call_reservations',
      },
      {
        name: '10. incorrect schema version marker',
        mutate: async (c) => {
          await c.query(`DELETE FROM accounting_schema_versions`);
          await c.query(
            `INSERT INTO accounting_schema_versions (version, description) VALUES ($1, $2)`,
            ['wrong_legacy_version', 'Synthetic incompatible schema version marker for negative readiness test']
          );
        },
        expectHint: '20261225_0003_stage2a7f_constraints_and_holds',
      },
    ];

    for (const m of mutations) {
      await t.test(m.name, async () => {
        await runWithIsolatedSchemas(async ({ upgradeSchema, upgradeClient }) => {
          await m.mutate(upgradeClient);
          runNegativeReadinessWorker(upgradeSchema, m.expectHint);
        });
      });
    }

    await t.test('11. missing table and sequence permissions (restricted role)', async (subT) => {
      await runWithIsolatedSchemas(async ({ upgradeSchema, upgradeClient }) => {
        const roleName = `p1_ro_${Math.random().toString(36).slice(2, 8)}`;
        try {
          await upgradeClient.query(`CREATE ROLE ${roleName} NOLOGIN`);
        } catch {
          subT.skip('Current disposable DB user does not have CREATEROLE privilege.');
          return;
        }
        try {
          await upgradeClient.query(`GRANT USAGE ON SCHEMA ${upgradeSchema} TO ${roleName}`);
          await upgradeClient.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${upgradeSchema} TO ${roleName}`);
          // Intentionally omit INSERT/UPDATE on tables and USAGE/SELECT on sequences.
          const checkRes = await upgradeClient.query(
            `SELECT has_table_privilege($1, format('%I.provider_quota_locks', current_schema()), 'INSERT') AS can_ins,
                    has_table_privilege($1, format('%I.provider_quota_locks', current_schema()), 'UPDATE') AS can_upd,
                    has_sequence_privilege($1, pg_get_serial_sequence(format('%I.provider_quota_locks', current_schema()), 'id'), 'USAGE') AS can_seq`,
            [roleName]
          );
          assert.equal(checkRes.rows[0].can_ins, false);
          assert.equal(checkRes.rows[0].can_upd, false);
          assert.equal(checkRes.rows[0].can_seq, false);

          // Run checkReadiness inside a fresh process bound to role=${roleName}
          runNegativeReadinessWorker(upgradeSchema, '', roleName);
        } finally {
          await upgradeClient
            .query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA ${upgradeSchema} FROM ${roleName}`)
            .catch(() => {});
          await upgradeClient.query(`REVOKE USAGE ON SCHEMA ${upgradeSchema} FROM ${roleName}`).catch(() => {});
          await upgradeClient.query(`DROP ROLE IF EXISTS ${roleName}`).catch(() => {});
        }
      });
    });
  }
);

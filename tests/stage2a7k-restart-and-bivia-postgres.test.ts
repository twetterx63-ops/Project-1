import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { TEST_DB_URL, SKIP_REASON, runWithIsolatedSchemas } from './disposablePostgres.ts';
import { runWithFullAppSchema } from './fixtures/stage2a7k-app-schema.ts';
import { startIsolatedServer } from './fixtures/stage2a7k-server-harness.ts';
import { installOutboundNetworkGuard } from './outboundNetworkGuard.ts';
import type { BiviaConfig } from '../src/server/ai/biviaConfig.ts';

const COMPLEX_PROMPT =
  'Design a multi-tenant SaaS webhook delivery architecture without data leaks, with idempotent retries, exponential backoff, dead-letter queue replay, rate-limit handling and audit logging. Present trade-offs in a concise markdown table.';

function makeBiviaConfig(overrides: Partial<BiviaConfig> = {}): BiviaConfig {
  return {
    enabled: true,
    adminTestOnly: true,
    freeAllocationConfirmed: true,
    apiKey: 'synthetic-bivia-key-never-live',
    apiKeyConfigured: true,
    a8ApiKeyConfigured: true,
    biviaTokensConfigured: false,
    activeSecretSource: 'A8_API_KEY',
    baseUrl: 'https://api.articul8.ai/bivia',
    baseUrlValid: true,
    timeoutMs: 5000,
    maxRequestsPerDay: 5,
    maxBillableTokensPerDay: 2_000,
    totalAllocationTokens: 3_000,
    allocationExpiresAtIso: '2035-12-31T00:00:00.000Z',
    allocationExpiresAtValid: true,
    allowedScope: 'admin_test',
    minConfidence: 0.7,
    allocationSource: 'project1_server_config',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// PART A: Process Start -> Stop -> Restart verification on disposable PG
// ---------------------------------------------------------------------------
test(
  'Stage 2A.7K Restart: Process restart preserves accounting, quota exhaustion, recovery, and prevents duplicate dispatch',
  { skip: SKIP_REASON },
  async (t) => {
    await runWithFullAppSchema(async ({ schema, client }) => {
      const sharedTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage2a7k-restart-'));
      const sharedSynthSecret = crypto.randomBytes(24).toString('hex');
      const now = new Date();
      const dayKey = now.toISOString().slice(0, 10);
      const periodKey = now.toISOString().slice(0, 7);
      const nextDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
      const nextDayKey = nextDay.toISOString().slice(0, 10);
      const exhaustionReason = 'cloudflare_free_daily_quota_3036';
      const staleReservedUnits = 25;

      let srv1: Awaited<ReturnType<typeof startIsolatedServer>> | null = null;
      let srv2: Awaited<ReturnType<typeof startIsolatedServer>> | null = null;
      try {
        // 1. Boot isolated server process #1 and complete original authenticated request
        srv1 = await startIsolatedServer({
          testDbUrl: TEST_DB_URL,
          schema,
          sharedTempDir,
          sharedSynthSecret,
        });
        const token = srv1.mintToken('uid_restart_user', 'restart@example.invalid');

        const firstRes = await fetch(`${srv1.baseUrl}/api/prompt-studio/refine`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({
            mode: 'managed',
            preference: 'ai_only',
            prompt: COMPLEX_PROMPT,
            refinementProvider: 'cloudflare',
            refinementModel: '@cf/google/gemma-4-26b-a4b-it',
            targetMode: 'profile',
            targetProvider: 'generic',
            targetModel: 'auto',
            action: 'improve',
            style: 'structured',
            aiConsent: true,
            consentProviders: { cloudflare: true, groq: true },
            idempotencyKey: 'restart-idem-001',
          }),
        });
        if (firstRes.status !== 200) {
          const errBody = (await firstRes.clone().json().catch(() => ({}))) as Record<string, unknown>;
          assert.fail(
            `restart first request: expected HTTP 200, got ${firstRes.status} (${JSON.stringify({
              code: typeof errBody.code === 'string' ? errBody.code : undefined,
              error: typeof errBody.error === 'string' ? errBody.error.slice(0, 240) : undefined,
            })})`
          );
        }
        const beforeStopCalls = srv1.readMockLog().filter((e) => e.type === 'mock_provider_call').length;
        assert.equal(beforeStopCalls, 1);

        const uRes = await client.query(`SELECT id FROM users WHERE uid = 'uid_restart_user'`);
        const userId = Number(uRes.rows[0].id);
        const wRes = await client.query(`SELECT id FROM workspaces WHERE owner_user_id = $1`, [userId]);
        const workspaceId = Number(wRes.rows[0].id);

        // 2. Stop process #1 cleanly BEFORE seeding stale records (no competing recovery loop)
        await srv1.stop();
        srv1 = null;

        // 3. Seed expired logical request, hold, provider reservation, and confirmed exhaustion
        const { execFileSync } = await import('node:child_process');
        const { stripProductionProviderSecrets } = await import('./outboundNetworkGuard.ts');
        const workerPath = path.resolve('tests/fixtures/stage2a7k-readiness-worker.ts');
        const seedEnv: NodeJS.ProcessEnv = { ...process.env };
        stripProductionProviderSecrets(seedEnv);
        Object.assign(seedEnv, {
          TEST_DATABASE_URL: TEST_DB_URL,
          STAGE2A7K_WORKER_SCHEMA: schema,
          STAGE2A7K_DAY_KEY: dayKey,
          STAGE2A7K_PERIOD_KEY: periodKey,
          STAGE2A7K_USER_ID: String(userId),
          STAGE2A7K_WORKSPACE_ID: String(workspaceId),
          STAGE2A7K_EXHAUSTION_REASON: exhaustionReason,
          STAGE2A7K_STALE_RESERVED_UNITS: String(staleReservedUnits),
          DURABLE_ACCOUNTING_ENABLED: 'true',
        });
        execFileSync(process.execPath, ['--import', 'tsx', workerPath, 'restart-seed'], {
          cwd: process.cwd(),
          env: seedEnv,
          stdio: 'pipe',
        });

        // 4. Verify exact pre-recovery snapshot while application is stopped
        let consumedUnitsBefore = 0;
        await t.test('pre-recovery database state matches seeded lifecycle before restart', async () => {
          const lockBefore = await client.query(
            `SELECT attempted_requests, reserved_requests, consumed_units, reserved_units,
                    upstream_daily_exhausted, upstream_exhausted_reason
             FROM provider_quota_locks WHERE day_key = $1 AND provider = 'cloudflare'`,
            [dayKey]
          );
          assert.equal(lockBefore.rowCount, 1);
          // 1 completed (restart-idem-001) + 1 settled_failed probe (exhaustion_probe_req)
          assert.equal(Number(lockBefore.rows[0].attempted_requests), 2);
          // 1 outstanding stale reservation (stale_restart_req:cloudflare)
          assert.equal(Number(lockBefore.rows[0].reserved_requests), 1);
          assert.equal(Number(lockBefore.rows[0].reserved_units), staleReservedUnits);
          consumedUnitsBefore = Number(lockBefore.rows[0].consumed_units);
          assert.ok(Number.isFinite(consumedUnitsBefore) && consumedUnitsBefore >= 0);
          assert.equal(lockBefore.rows[0].upstream_daily_exhausted, true);
          assert.equal(lockBefore.rows[0].upstream_exhausted_reason, exhaustionReason);

          const monthlyBefore = await client.query(
            `SELECT refinements_used, refinements_reserved
             FROM managed_ai_monthly_usage WHERE user_id = $1 AND period_key = $2`,
            [userId, periodKey]
          );
          assert.equal(Number(monthlyBefore.rows[0].refinements_used), 1);
          assert.equal(Number(monthlyBefore.rows[0].refinements_reserved), 1);

          const dailyBefore = await client.query(
            `SELECT requests_reserved FROM managed_ai_daily_usage WHERE day_key = $1`,
            [dayKey]
          );
          assert.equal(Number(dailyBefore.rows[0].requests_reserved), 1);

          const staleAttemptBefore = await client.query(
            `SELECT status, reserved_units FROM provider_call_reservations
             WHERE request_id = 'stale_restart_req:cloudflare'`
          );
          assert.equal(staleAttemptBefore.rowCount, 1);
          assert.equal(staleAttemptBefore.rows[0].status, 'reserved');
          assert.equal(Number(staleAttemptBefore.rows[0].reserved_units), staleReservedUnits);

          const staleHoldBefore = await client.query(
            `SELECT status FROM customer_allowance_holds WHERE logical_request_id = 'stale_restart_req'`
          );
          assert.equal(staleHoldBefore.rowCount, 1);
          assert.equal(staleHoldBefore.rows[0].status, 'held');

          const staleReqBefore = await client.query(
            `SELECT status, allowance_hold_status FROM refinement_requests
             WHERE logical_request_id = 'stale_restart_req'`
          );
          assert.equal(staleReqBefore.rowCount, 1);
          assert.equal(staleReqBefore.rows[0].status, 'claimed');
          assert.equal(staleReqBefore.rows[0].allowance_hold_status, 'held');
        });

        // 5. Boot brand-new isolated server process #2 against the SAME disposable PostgreSQL schema
        srv2 = await startIsolatedServer({
          testDbUrl: TEST_DB_URL,
          schema,
          sharedTempDir,
          sharedSynthSecret,
        });
        const token2 = srv2.mintToken('uid_restart_user', 'restart@example.invalid');

        // 6 & 7. Wait deterministically (bounded polling) for automatic startup recovery and verify full state
        await t.test('automatic startup recovery reclaims stale reservation and hold conservatively', async () => {
          const deadline = Date.now() + 10_000;
          let lastState: Record<string, string | null> = {};
          let recovered = false;

          while (Date.now() < deadline) {
            const state = await client.query(
              `SELECT
                 (SELECT status FROM provider_call_reservations WHERE request_id = 'stale_restart_req:cloudflare') AS attempt_status,
                 (SELECT status FROM customer_allowance_holds WHERE logical_request_id = 'stale_restart_req') AS hold_status,
                 (SELECT status FROM refinement_requests WHERE logical_request_id = 'stale_restart_req') AS req_status,
                 (SELECT allowance_hold_status FROM refinement_requests WHERE logical_request_id = 'stale_restart_req') AS req_hold_status`
            );
            const row = state.rows[0] ?? {};
            lastState = {
              attempt_status: row.attempt_status ?? null,
              hold_status: row.hold_status ?? null,
              req_status: row.req_status ?? null,
              req_hold_status: row.req_hold_status ?? null,
            };
            if (
              row.attempt_status === 'expired_reclaimed' &&
              row.hold_status === 'expired_released' &&
              row.req_status === 'expired_reclaimed' &&
              row.req_hold_status === 'released'
            ) {
              recovered = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 50));
          }

          assert.equal(
            recovered,
            true,
            `Automatic startup recovery did not complete within 10s; last state: ${JSON.stringify(lastState)}`
          );

          const lockAfter = await client.query(
            `SELECT attempted_requests, reserved_requests, consumed_units, reserved_units,
                    upstream_daily_exhausted, upstream_exhausted_reason
             FROM provider_quota_locks WHERE day_key = $1 AND provider = 'cloudflare'`,
            [dayKey]
          );
          assert.equal(lockAfter.rowCount, 1);
          assert.equal(Number(lockAfter.rows[0].attempted_requests), 3);
          assert.equal(Number(lockAfter.rows[0].reserved_requests), 0);
          assert.equal(Number(lockAfter.rows[0].reserved_units), 0);
          const consumedUnitsAfter = Number(lockAfter.rows[0].consumed_units);
          assert.ok(
            Math.abs(consumedUnitsAfter - (consumedUnitsBefore + staleReservedUnits)) < 1e-6,
            `Expected consumed_units to increase by exactly ${staleReservedUnits} (${consumedUnitsBefore} -> ${consumedUnitsBefore + staleReservedUnits}), got ${consumedUnitsAfter}`
          );
          assert.equal(lockAfter.rows[0].upstream_daily_exhausted, true);
          assert.equal(lockAfter.rows[0].upstream_exhausted_reason, exhaustionReason);

          const monthlyAfter = await client.query(
            `SELECT refinements_used, refinements_reserved
             FROM managed_ai_monthly_usage WHERE user_id = $1 AND period_key = $2`,
            [userId, periodKey]
          );
          assert.equal(Number(monthlyAfter.rows[0].refinements_used), 1);
          assert.equal(Number(monthlyAfter.rows[0].refinements_reserved), 0);

          const dailyAfter = await client.query(
            `SELECT requests_reserved FROM managed_ai_daily_usage WHERE day_key = $1`,
            [dayKey]
          );
          assert.equal(Number(dailyAfter.rows[0].requests_reserved), 0);
        });

        // 8 & 10. Second recovery pass proves idempotency (0/0), same-day stays blocked, next UTC day succeeds
        await t.test('subsequent recovery is idempotent, same UTC day stays exhausted, and next UTC day allows reservation', async () => {
          const reclaimEnv: NodeJS.ProcessEnv = { ...process.env };
          stripProductionProviderSecrets(reclaimEnv);
          Object.assign(reclaimEnv, {
            TEST_DATABASE_URL: TEST_DB_URL,
            STAGE2A7K_WORKER_SCHEMA: schema,
            STAGE2A7K_DAY_KEY: dayKey,
            STAGE2A7K_NEXT_DAY_KEY: nextDayKey,
            STAGE2A7K_NEXT_DAY_ISO: nextDay.toISOString(),
            STAGE2A7K_EXPECT_RECLAIMED_ATTEMPTS: '0',
            STAGE2A7K_EXPECT_RECLAIMED_HOLDS: '0',
            DURABLE_ACCOUNTING_ENABLED: 'true',
          });
          execFileSync(process.execPath, ['--import', 'tsx', workerPath, 'restart-reclaim'], {
            cwd: process.cwd(),
            env: reclaimEnv,
            stdio: 'pipe',
          });

          const sameDayLock = await client.query(
            `SELECT attempted_requests, reserved_requests, consumed_units, reserved_units,
                    upstream_daily_exhausted, upstream_exhausted_reason
             FROM provider_quota_locks WHERE day_key = $1 AND provider = 'cloudflare'`,
            [dayKey]
          );
          assert.equal(Number(sameDayLock.rows[0].attempted_requests), 3);
          assert.equal(Number(sameDayLock.rows[0].reserved_requests), 0);
          assert.equal(Number(sameDayLock.rows[0].reserved_units), 0);
          assert.ok(
            Math.abs(Number(sameDayLock.rows[0].consumed_units) - (consumedUnitsBefore + staleReservedUnits)) < 1e-6,
            'Idempotent recovery pass must not double-count consumed_units'
          );
          assert.equal(sameDayLock.rows[0].upstream_daily_exhausted, true);
          assert.equal(sameDayLock.rows[0].upstream_exhausted_reason, exhaustionReason);

          const monthlyCheck = await client.query(
            `SELECT refinements_used, refinements_reserved
             FROM managed_ai_monthly_usage WHERE user_id = $1 AND period_key = $2`,
            [userId, periodKey]
          );
          assert.equal(Number(monthlyCheck.rows[0].refinements_used), 1);
          assert.equal(Number(monthlyCheck.rows[0].refinements_reserved), 0);

          const dailyCheck = await client.query(
            `SELECT requests_reserved FROM managed_ai_daily_usage WHERE day_key = $1`,
            [dayKey]
          );
          assert.equal(Number(dailyCheck.rows[0].requests_reserved), 0);

          // Next UTC quota window must NOT inherit stale exhaustion
          const nextDayLock = await client.query(
            `SELECT attempted_requests, reserved_requests, upstream_daily_exhausted, upstream_exhausted_reason
             FROM provider_quota_locks WHERE day_key = $1 AND provider = 'cloudflare'`,
            [nextDayKey]
          );
          assert.equal(nextDayLock.rowCount, 1);
          assert.equal(Number(nextDayLock.rows[0].attempted_requests), 0);
          assert.equal(Number(nextDayLock.rows[0].reserved_requests), 1);
          assert.equal(nextDayLock.rows[0].upstream_daily_exhausted, false);
          assert.equal(nextDayLock.rows[0].upstream_exhausted_reason, '');
        });

        // 9. Completed request replay cannot trigger another provider dispatch after restart
        await t.test('completed request cannot dispatch again after restart', async () => {
          const replayRes = await fetch(`${srv2!.baseUrl}/api/prompt-studio/refine`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${token2}` },
            body: JSON.stringify({
              mode: 'managed',
              preference: 'ai_only',
              prompt: COMPLEX_PROMPT,
              refinementProvider: 'cloudflare',
              refinementModel: '@cf/google/gemma-4-26b-a4b-it',
              targetMode: 'profile',
              targetProvider: 'generic',
              targetModel: 'auto',
              action: 'improve',
              style: 'structured',
              aiConsent: true,
              consentProviders: { cloudflare: true, groq: true },
              idempotencyKey: 'restart-idem-001',
            }),
          });
          // Either 200 idempotentReplay (if stored) or 409 completed_result_unavailable (if privacy-disabled)
          assert.ok([200, 409].includes(replayRes.status));
          const callsAfter = srv2!.readMockLog().filter((e) => e.type === 'mock_provider_call').length;
          assert.equal(callsAfter, 1, 'Restarted server must NOT re-dispatch previously completed request');
        });

        // 11. Verify zero unexpected external network calls
        const blocked = srv2.readMockLog().filter((e) => e.type === 'blocked_outbound_attempt');
        assert.equal(blocked.length, 0, `Unexpected live outbound attempts: ${JSON.stringify(blocked)}`);
      } finally {
        await srv1?.stop();
        await srv2?.stop();
        fs.rmSync(sharedTempDir, { recursive: true, force: true });
      }
    });
  }
);

// ---------------------------------------------------------------------------
// PART B: BIVIA Adapter + Production PostgreSQL Accounting Store (mocked HTTP)
// ---------------------------------------------------------------------------
test(
  'Stage 2A.7K BIVIA: Adapter + PostgreSQL accounting enforces auth, consent, caps, min 1000 tokens, expiry, cancel & isolation',
  { skip: SKIP_REASON },
  async (t) => {
    await runWithIsolatedSchemas(async ({ upgradeSchema, upgradeClient }) => {
      const pool = new pg.Pool({
        connectionString: TEST_DB_URL,
        options: `-c search_path=${upgradeSchema} -c statement_timeout=8000`,
        max: 4,
      });
      const prevPool = (globalThis as Record<string, unknown>)._postgresPool;
      (globalThis as Record<string, unknown>)._postgresPool = pool;
      const origFlag = process.env.DURABLE_ACCOUNTING_ENABLED;
      process.env.DURABLE_ACCOUNTING_ENABLED = 'true';

      let nextBiviaMode: 'ok_small' | 'throw_network' = 'ok_small';
      const guard = installOutboundNetworkGuard({
        mockHandlers: [
          {
            name: 'mock_bivia',
            match: (url) => url.hostname === 'api.articul8.ai',
            respond: async () => {
              if (nextBiviaMode === 'throw_network') {
                throw new Error('Mock BIVIA socket hangup after send');
              }
              return Response.json({
                type: 'boolean',
                status: 'answered',
                value: true,
                probability: 0.92,
                model: 'bivia-decision-v1',
                usage: { input_tokens: 120, billable_tokens: 120, output_tokens: 0 },
              });
            },
          },
        ],
      });

      try {
        const { PostgresDurableAccountingStore, getUtcDayKey } = await import('../src/server/ai/durableAccounting.ts');
        const { BiviaAdapter } = await import('../src/server/ai/biviaAdapter.ts');
        const { BiviaMetricsCollector } = await import('../src/server/ai/biviaMetrics.ts');

        const store = new PostgresDurableAccountingStore();
        assert.equal((await store.checkReadiness({ force: true })).ready, true);

        const makeAdapter = (cfgOverrides: Partial<BiviaConfig> = {}, enabled = true) =>
          new BiviaAdapter({
            durableStore: store,
            durableAccountingEnabled: enabled,
            metrics: new BiviaMetricsCollector(),
            config: makeBiviaConfig(cfgOverrides),
            fetchImpl: globalThis.fetch,
          });

        const baseNow = new Date('2032-05-01T12:00:00.000Z');
        const dayKey = getUtcDayKey(baseNow);

        await t.test('blocks non-admin, customer traffic, missing consent, and unconfirmed allocation with 0 HTTP calls', async () => {
          guard.resetRecords();
          const a = makeAdapter();
          const rNonAdmin = await a.decideBoolean(
            { state: 'test', question: 'q?' },
            { isAdmin: false, explicitBiviaConsent: true, isCustomerTraffic: false, attemptId: 'biv_nonadmin', now: baseNow }
          );
          assert.equal(rNonAdmin.ok, false);

          const rCustomer = await a.decideBoolean(
            { state: 'test', question: 'q?' },
            { isAdmin: true, explicitBiviaConsent: true, isCustomerTraffic: true, attemptId: 'biv_cust', now: baseNow }
          );
          assert.equal(rCustomer.ok, false);

          const rNoConsent = await a.decideBoolean(
            { state: 'test', question: 'q?' },
            { isAdmin: true, explicitBiviaConsent: false, isCustomerTraffic: false, attemptId: 'biv_nocons', now: baseNow }
          );
          assert.equal(rNoConsent.ok, false);

          const aUnconfirmed = makeAdapter({ freeAllocationConfirmed: false });
          const rUnconf = await aUnconfirmed.decideBoolean(
            { state: 'test', question: 'q?' },
            { isAdmin: true, explicitBiviaConsent: true, isCustomerTraffic: false, attemptId: 'biv_unconf', now: baseNow }
          );
          assert.equal(rUnconf.ok, false);
          assert.equal(guard.getMockedCalls().length, 0);
        });

        await t.test('enforces min 1,000 billable tokens and keeps BIVIA separate from Cloudflare/Groq', async () => {
          guard.resetRecords();
          nextBiviaMode = 'ok_small';
          const a = makeAdapter({ totalAllocationTokens: 3_000, maxBillableTokensPerDay: 2_000, maxRequestsPerDay: 5 });
          const res = await a.decideBoolean(
            { state: 'complex', question: 'Needs AI?' },
            { isAdmin: true, explicitBiviaConsent: true, isCustomerTraffic: false, attemptId: 'biv_min1k', now: baseNow }
          );
          assert.equal(res.ok, true);
          assert.equal(res.billableTokensEffective, 1000, 'Must enforce minimum 1,000 billable tokens per call');
          assert.equal(guard.getMockedCalls().length, 1);

          const cfCount = await upgradeClient.query(
            `SELECT count(*)::int AS cnt FROM provider_quota_locks WHERE provider IN ('cloudflare', 'groq')`
          );
          assert.equal(cfCount.rows[0].cnt, 0, 'BIVIA must never touch Cloudflare/Groq quota locks');
        });

        await t.test('cancels before dispatch as released_before_send with 0 HTTP calls and 0 billable tokens', async () => {
          guard.resetRecords();
          let revoked = false;
          const a = makeAdapter();
          const res = await a.decideBoolean(
            { state: 'cancel', question: 'q?' },
            {
              isAdmin: true,
              explicitBiviaConsent: true,
              isCustomerTraffic: false,
              attemptId: 'biv_cancel_pre',
              now: baseNow,
              isCancelled: async () => {
                if (!revoked) {
                  revoked = true;
                  return true;
                }
                return true;
              },
            }
          );
          assert.equal(res.ok, false);
          assert.equal(res.billableTokensEffective, 0);
          assert.equal(guard.getMockedCalls().length, 0);
          const row = await upgradeClient.query(
            `SELECT status FROM provider_call_reservations WHERE request_id = 'biv_cancel_pre'`
          );
          assert.equal(row.rows[0].status, 'released_before_send');
        });

        await t.test('uncertain dispatch (network error after send) settles as settled_failed', async () => {
          guard.resetRecords();
          nextBiviaMode = 'throw_network';
          const a = makeAdapter({ totalAllocationTokens: 3_000, maxBillableTokensPerDay: 2_000, maxRequestsPerDay: 5 });
          const res = await a.decideBoolean(
            { state: 'neterr', question: 'q?' },
            { isAdmin: true, explicitBiviaConsent: true, isCustomerTraffic: false, attemptId: 'biv_neterr', now: baseNow }
          );
          assert.equal(res.ok, false);
          assert.equal(guard.getMockedCalls().length, 1);
          const row = await upgradeClient.query(
            `SELECT status FROM provider_call_reservations WHERE request_id = 'biv_neterr'`
          );
          assert.equal(row.rows[0].status, 'settled_failed');
          nextBiviaMode = 'ok_small';
        });

        await t.test('enforces daily billable token limit, daily request limit, cumulative limit, and allocation expiry', async () => {
          // Day cap = 2,000 (already consumed 1,000 in ok_small + settled_failed attempt), next call should block on daily or total
          guard.resetRecords();
          const aExpired = makeAdapter({ allocationExpiresAtIso: '2020-01-01T00:00:00.000Z' });
          const rExp = await aExpired.decideBoolean(
            { state: 'exp', question: 'q?' },
            { isAdmin: true, explicitBiviaConsent: true, isCustomerTraffic: false, attemptId: 'biv_exp', now: baseNow }
          );
          assert.equal(rExp.ok, false);

          const aDayCap = makeAdapter({ maxRequestsPerDay: 1, maxBillableTokensPerDay: 10_000, totalAllocationTokens: 50_000 });
          const rDayReq = await aDayCap.decideBoolean(
            { state: 'dayreq', question: 'q?' },
            { isAdmin: true, explicitBiviaConsent: true, isCustomerTraffic: false, attemptId: 'biv_dayreq', now: baseNow }
          );
          assert.equal(rDayReq.ok, false);

          const aCum = makeAdapter({ maxRequestsPerDay: 100, maxBillableTokensPerDay: 100_000, totalAllocationTokens: 1_000 });
          const rCum = await aCum.decideBoolean(
            { state: 'cum', question: 'q?' },
            { isAdmin: true, explicitBiviaConsent: true, isCustomerTraffic: false, attemptId: 'biv_cum', now: new Date('2032-05-02T12:00:00.000Z') }
          );
          assert.equal(rCum.ok, false);
          assert.equal(guard.getMockedCalls().length, 0);

          const dUsage = await store.getProviderDayUsage(dayKey, 'bivia');
          assert.ok((dUsage?.attemptedRequests ?? 0) >= 1);
        });

        await t.test('disabled durable accounting produces zero outbound BIVIA calls', async () => {
          guard.resetRecords();
          process.env.DURABLE_ACCOUNTING_ENABLED = 'false';
          try {
            const a = makeAdapter({}, false);
            const res = await a.decideBoolean(
              { state: 'off', question: 'q?' },
              { isAdmin: true, explicitBiviaConsent: true, isCustomerTraffic: false, attemptId: 'biv_disabled', now: baseNow }
            );
            assert.equal(res.ok, false);
            assert.equal(guard.getMockedCalls().length, 0);
          } finally {
            process.env.DURABLE_ACCOUNTING_ENABLED = 'true';
          }
        });

        assert.equal(guard.getBlockedAttempts().length, 0, 'Zero live outbound calls must occur');
      } finally {
        guard.uninstall();
        if (origFlag === undefined) delete process.env.DURABLE_ACCOUNTING_ENABLED;
        else process.env.DURABLE_ACCOUNTING_ENABLED = origFlag;
        (globalThis as Record<string, unknown>)._postgresPool = prevPool;
        await pool.end();
      }
    });
  }
);

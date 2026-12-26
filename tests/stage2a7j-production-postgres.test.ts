import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { TEST_DB_URL, SKIP_REASON, runWithIsolatedSchemas } from './disposablePostgres.ts';
import type { ReserveCallInput } from '../src/server/ai/durableAccounting.ts';
import type { RouterRefinementInput } from '../src/server/ai/providerTypes.ts';

const CF_MODEL = '@cf/google/gemma-4-26b-a4b-it';
const PROMPT = 'Design a multi-tenant webhook delivery architecture without data leaks, with idempotent retries, rate-limit handling and audit logging. Present trade-offs in a concise markdown table.';

test('Stage 2A.7J production accounting and managed router on PostgreSQL', { skip: SKIP_REASON }, async (t) => {
  await runWithIsolatedSchemas(async ({ upgradeSchema, upgradeClient, userId, workspaceId }) => {
    const pool = new pg.Pool({
      connectionString: TEST_DB_URL,
      options: `-c search_path=${upgradeSchema} -c statement_timeout=8000`,
      max: 6,
    });
    assert.equal(globalThis._postgresPool, undefined, 'Set the disposable pool before loading application modules');
    globalThis._postgresPool = pool;
    const originalFlag = process.env.DURABLE_ACCOUNTING_ENABLED;
    process.env.DURABLE_ACCOUNTING_ENABLED = 'true';
    try {
      const { PostgresDurableAccountingStore, getUtcDayKey, getUtcPeriodKey } =
        await import('../src/server/ai/durableAccounting.ts');
      const { routeManagedRefinement } = await import('../src/server/ai/providerRouter.ts');
      const { MultiProviderQuotaManager } = await import('../src/server/ai/quotaManager.ts');
      const { MultiProviderHealthTracker } = await import('../src/server/ai/providerHealth.ts');
      const { getMultiProviderConfig } = await import('../src/server/ai/providerRegistry.ts');
      const store = new PostgresDurableAccountingStore();
      const readiness = await store.checkReadiness({ force: true });
      assert.equal(readiness.ready, true, JSON.stringify(readiness));
      const config = getMultiProviderConfig({
        CLOUDFLARE_ENABLED: 'true', CLOUDFLARE_FREE_PLAN_CONFIRMED: 'true',
        CLOUDFLARE_API_TOKEN: 'synthetic-cloudflare-token',
        CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
        GROQ_ENABLED: 'true', GROQ_API_KEY: 'gsk_synthetic_token',
        GROQ_MODEL: 'openai/gpt-oss-120b', MANAGED_AI_PROVIDER: 'groq',
        ENABLE_MANAGED_PROVIDER_FALLBACK: 'true', MANAGED_AI_FREE_ONLY: 'true',
        ALLOW_INTERNAL_CAP_FALLBACK: 'false',
      });
      const fixture = (id: string, month: number) => {
        const now = new Date(Date.UTC(2031, month - 1, 1));
        return { logicalRequestId: id, workspaceId, userId, now, dayKey: getUtcDayKey(now), periodKey: getUtcPeriodKey(now) };
      };
      const claim = (f: ReturnType<typeof fixture>, fingerprint = 'a'.repeat(64)) =>
        store.claimLogicalRequest({ ...f, idempotencyKey: f.logicalRequestId, requestFingerprint: fingerprint });
      const reserve = (f: ReturnType<typeof fixture>, options: Partial<ReserveCallInput> = {}) =>
        store.reserveCall({ ...f, requestId: `${f.logicalRequestId}:cloudflare`, provider: 'cloudflare',
          model: CF_MODEL, estimatedInputTokens: 50, reservedUnits: 25, dailyRequestCap: 10, dailyUnitCap: 500, ...options });
      const hold = (f: ReturnType<typeof fixture>, staleTtlMs?: number) =>
        store.reserveCustomerAllowanceHold({ ...f, isAdminDev: false, monthlyLimit: 5, dailyLimit: 10, staleTtlMs });
      const counters = async (day: string, provider = 'cloudflare') =>
        (await upgradeClient.query(
          'SELECT reserved_requests, reserved_units, attempted_requests, consumed_units FROM provider_quota_locks WHERE day_key=$1 AND provider=$2',
          [day, provider],
        )).rows[0];
      const customer = async (f: ReturnType<typeof fixture>) =>
        (await upgradeClient.query(
          'SELECT h.status, h.user_id, h.workspace_id, m.refinements_used, m.refinements_reserved FROM customer_allowance_holds h JOIN managed_ai_monthly_usage m USING (user_id, period_key) WHERE h.logical_request_id=$1',
          [f.logicalRequestId],
        )).rows[0];
      const attempt = async (id: string) =>
        (await upgradeClient.query('SELECT * FROM provider_call_reservations WHERE request_id=$1', [id])).rows[0];
      const route = (f: ReturnType<typeof fixture>, fetchImpl: typeof fetch, overrides: Partial<RouterRefinementInput> = {}) =>
        routeManagedRefinement({
          prompt: PROMPT, systemInstruction: 'Only refine the prompt.', userInput: PROMPT,
          preference: 'ai_only', consent: { cloudflare: true, groq: true }, workspaceId,
          logicalRequestId: f.logicalRequestId, userId: String(userId), now: f.now, fetchImpl,
          checkAndReserveUserAllowance: async () => {
            const res = await hold(f);
            assert.equal(res.ok, true, JSON.stringify(res));
            return { ok: true, reserveHandle: f.logicalRequestId };
          },
          commitUserAllowance: async (_, provider, model, inputTokens, outputTokens) => {
            const res = await store.settleCustomerAllowanceHold({ ...f, action: 'commit', provider, model, inputTokens, outputTokens });
            assert.equal(res.ok, true, JSON.stringify(res));
          },
          releaseUserAllowance: async () => {
            const res = await store.settleCustomerAllowanceHold({ ...f, action: 'release' });
            assert.equal(res.ok, true, JSON.stringify(res));
          },
          ...overrides,
        }, {
          config, durableStore: store, quotaManager: new MultiProviderQuotaManager(),
          healthTracker: new MultiProviderHealthTracker(),
        });
      const successfulResponse = (improvedPrompt = PROMPT) => Response.json({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
          improvedPrompt, explanation: 'Structured the request.', keyChanges: ['Clarified format'], targetedAspects: ['Format'],
        }) } }],
        usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
      });

      await t.test('provider-wide cap across models, duplicate claim and exactly-once settlement', async () => {
        const f = fixture('contention', 1);
        const claims = await Promise.all([claim(f), claim(f)]);
        assert.equal(claims.filter(r => r.ok).length, 1);
        assert.ok(claims.some(r => !r.ok && r.reason === 'duplicate_in_progress'), JSON.stringify(claims));
        const conflict = await claim(f, 'b'.repeat(64));
        assert.ok(!conflict.ok && conflict.reason === 'idempotency_conflict', JSON.stringify(conflict));
        const requests = ['contention:cloudflare', 'other:cloudflare'];
        const reservations = await Promise.all(requests.map((requestId, index) =>
          reserve(f, { requestId, dailyRequestCap: 1, model: index ? '@cf/meta/llama-3.3-70b-instruct-fp8-fast' : CF_MODEL })));
        assert.equal(reservations.filter(r => r.ok).length, 1, JSON.stringify(reservations));
        const winner = reservations.find(r => r.ok)!;
        const settlements = await Promise.all([1, 2].map(() => store.settleCall({
          requestId: winner.requestId, outcome: 'settled_success', settledUnits: 20, now: f.now,
        })));
        assert.equal(settlements.filter(r => r.ok && !r.alreadySettled).length, 1, JSON.stringify(settlements));
        assert.equal(settlements.filter(r => r.ok && r.alreadySettled).length, 1, JSON.stringify(settlements));
        assert.deepEqual(await counters(f.dayKey), { reserved_requests: 0, reserved_units: 0, attempted_requests: 1, consumed_units: 20 });
        assert.equal((await hold(f)).ok, true);
        const charges = await Promise.all([1, 2].map(() => store.settleCustomerAllowanceHold({ ...f, action: 'commit' })));
        assert.equal(charges.filter(r => r.ok && !r.alreadySettled).length, 1, JSON.stringify(charges));
        assert.equal(charges.filter(r => r.ok && r.alreadySettled).length, 1, JSON.stringify(charges));
        assert.deepEqual(await customer(f), { status: 'committed', user_id: userId, workspace_id: workspaceId, refinements_used: 1, refinements_reserved: 0 });
      });

      for (const [index, mode] of ['cancelled', 'consent_revoked'].entries()) {
        await t.test(`${mode} after a real reservation releases only that attempt`, async () => {
          const f = fixture(mode, index + 2);
          assert.equal((await claim(f)).ok, true);
          assert.equal((await reserve(f, { requestId: `unrelated-${mode}` })).ok, true);
          let transportCalls = 0;
          const controller = new AbortController();
          const result = await route(f, async () => {
            transportCalls++;
            throw new Error('Unexpected provider call');
          }, {
            signal: controller.signal,
            isCancelled: async () => {
              assert.equal((await attempt(`${mode}:cloudflare`)).status, 'reserved');
              if (mode === 'cancelled') controller.abort();
              return controller.signal.aborted;
            },
            recheckConsent: async () => mode !== 'consent_revoked',
          });
          assert.equal(transportCalls, 0);
          assert.equal(result.outcome, 'blocked');
          assert.equal(result.statusCode, mode === 'cancelled' ? 499 : 403);
          assert.equal((await attempt(`${mode}:cloudflare`)).status, 'released_before_send');
          assert.equal((await attempt(`unrelated-${mode}`)).status, 'reserved');
          assert.deepEqual(await counters(f.dayKey), { reserved_requests: 1, reserved_units: 25, attempted_requests: 0, consumed_units: 0 });
          assert.deepEqual(await customer(f), { status: 'released', user_id: userId, workspace_id: workspaceId, refinements_used: 0, refinements_reserved: 0 });
        });
      }

      await t.test('rejected result records measured usage and releases allowance', async () => {
        const f = fixture('rejected', 4);
        assert.equal((await claim(f)).ok, true);
        let calls = 0;
        const result = await route(f, async () => {
          calls++;
          return successfulResponse('Sure! Here is the solution: step 1 install packages...');
        });
        assert.equal(calls, 1);
        assert.equal(result.outcome, 'error');
        assert.equal(result.errorKind, 'invalid_output');
        assert.equal((await customer(f)).refinements_used, 0);
        assert.equal((await customer(f)).refinements_reserved, 0);
        const row = await attempt('rejected:cloudflare');
        assert.equal(row.status, 'settled_success');
        assert.equal(row.validation_rejected, true);
        assert.equal(row.outcome_kind, 'validation_rejected');
        assert.equal(row.reported_input_tokens, 80);
        assert.equal(row.reported_output_tokens, 20);
        assert.ok((await counters(f.dayKey)).consumed_units > 0);
      });

      await t.test('only confirmed upstream quota exhaustion triggers Groq', async () => {
        for (const [index, errorCode] of [3036, 9999].entries()) {
          const f = fixture(`quota-${errorCode}`, index + 5);
          assert.equal((await claim(f)).ok, true);
          const calls: string[] = [];
          await route(f, async (input) => {
            const host = new URL(String(input)).hostname;
            calls.push(host);
            if (host === 'api.cloudflare.com') {
              return Response.json({ success: false, errors: [{ code: errorCode, message: 'Free daily quota exceeded.' }] }, { status: 429 });
            }
            assert.equal(host, 'api.groq.com');
            return successfulResponse();
          });
          assert.deepEqual(calls, errorCode === 3036 ? ['api.cloudflare.com', 'api.groq.com'] : ['api.cloudflare.com']);
          assert.equal((await attempt(`${f.logicalRequestId}:cloudflare`)).status, 'settled_failed');
          assert.equal((await counters(f.dayKey)).attempted_requests, 1);
          if (errorCode !== 3036) {
            assert.ok((await counters(f.dayKey)).consumed_units > 0);
            assert.equal((await customer(f)).status, 'released');
          }
        }
      });

      await t.test('recovery racing settlement, restart and UTC rollover', async () => {
        const f = fixture('race', 7);
        const expired = { ...f, now: new Date(`${f.dayKey}T23:59:55.000Z`) };
        assert.equal((await claim(expired)).ok, true);
        assert.equal((await hold(expired, 1_000)).ok, true);
        assert.equal((await reserve(expired, { staleTtlMs: 1_000 })).ok, true);
        const restarted = new PostgresDurableAccountingStore();
        const next = new Date(`${f.dayKey}T23:59:59.000Z`);
        next.setUTCSeconds(next.getUTCSeconds() + 2);
        await Promise.all([
          restarted.reclaimStaleWithAllowance(next),
          store.settleCall({ requestId: 'race:cloudflare', outcome: 'settled_success', settledUnits: 25, now: next }),
        ]);
        const count = await counters(f.dayKey);
        assert.deepEqual(count, { reserved_requests: 0, reserved_units: 0, attempted_requests: 1, consumed_units: 25 });
        assert.equal((await customer(f)).refinements_used, 0);
        assert.equal((await customer(f)).refinements_reserved, 0);
        assert.equal((await restarted.reserveCall({ ...f, now: next, requestId: 'next-day:cloudflare', dayKey: getUtcDayKey(next), provider: 'cloudflare', model: CF_MODEL,
          estimatedInputTokens: 25, reservedUnits: 25, dailyRequestCap: 1, dailyUnitCap: 25 })).ok, true);
      });

      await t.test('BIVIA daily and cumulative caps across UTC windows', async () => {
        const f = fixture('bivia', 8);
        const bivia = { provider: 'bivia' as const, allocationKey: 'test-alloc', allocationTotalTokens: 1_000, dailyUnitCap: 1_000,
          allocationExpiresAtIso: '2031-09-01T00:00:00.000Z', dailyRequestCap: 1 };
        assert.equal((await reserve(f, { ...bivia, requestId: 'bivia:first' })).ok, true);
        const dayBlocked = await reserve(f, { ...bivia, requestId: 'bivia:day-blocked' });
        assert.ok(!dayBlocked.ok && dayBlocked.reason === 'internal_safety_cap_exhausted', JSON.stringify(dayBlocked));
        const next = new Date('2031-08-02T00:00:00.000Z');
        const totalBlocked = await reserve({ ...f, now: next, dayKey: getUtcDayKey(next) }, { ...bivia, requestId: 'bivia:total-blocked' });
        assert.ok(!totalBlocked.ok && totalBlocked.reason === 'allocation_exhausted', JSON.stringify(totalBlocked));
        const ledger = (await upgradeClient.query('SELECT reserved_tokens, consumed_tokens_effective FROM bivia_allocation_ledger WHERE allocation_key=$1', ['test-alloc'])).rows[0];
        assert.deepEqual(ledger, { reserved_tokens: 1_000, consumed_tokens_effective: 0 });
      });

      await t.test('provider reservation racing settlement preserves all counters', async () => {
        const f = fixture('reserve-settle', 10);
        assert.equal((await reserve(f)).ok, true);
        const [settled, reserved] = await Promise.all([
          store.settleCall({ requestId: 'reserve-settle:cloudflare', outcome: 'settled_success', settledUnits: 20, now: f.now }),
          reserve(f, { requestId: 'reserve-settle:second', dailyRequestCap: 2 }),
        ]);
        assert.ok(settled.ok && !settled.alreadySettled, JSON.stringify(settled));
        assert.ok(reserved.ok, JSON.stringify(reserved));
        assert.deepEqual(await counters(f.dayKey), { reserved_requests: 1, reserved_units: 25, attempted_requests: 1, consumed_units: 20 });
      });

      await t.test('consent revoked while an independent connection blocks reservation', async () => {
        const f = fixture('waiting-consent', 11);
        const blocker = await pool.connect();
        let authorized = true;
        let calls = 0;
        let pending: ReturnType<typeof route> | undefined;
        let caughtWaiting = false;
        try {
          assert.equal((await claim(f)).ok, true);
          await upgradeClient.query('INSERT INTO provider_quota_locks (day_key, provider) VALUES ($1, $2)', [f.dayKey, 'cloudflare']);
          const { rows: [{ pid: blockerPid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
          await blocker.query('BEGIN');
          await blocker.query('SELECT 1 FROM provider_quota_locks WHERE day_key=$1 FOR UPDATE', [f.dayKey]);
          pending = route(f, async () => {
            calls++;
            throw new Error('Unexpected provider call');
          }, { recheckConsent: () => Promise.resolve(authorized) });
          // Wait for the real row lock, rather than assuming a sleep establishes the race.
          for (let attemptNo = 0; attemptNo < 40; attemptNo++) {
            const { rows } = await upgradeClient.query(
              `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                  WHERE $1 = ANY(pg_blocking_pids(pid)) AND query ILIKE '%provider_quota_locks%') AS waiting`,
              [blockerPid],
            );
            if (rows[0].waiting) {
              caughtWaiting = true;
              break;
            }
            await new Promise(resolve => setTimeout(resolve, 25));
          }
        } finally {
          authorized = false;
          await blocker.query('ROLLBACK');
          blocker.release();
        }
        const result = await pending;
        assert.ok(caughtWaiting, 'Expected the production reservation to wait for the independent row lock');
        assert.equal(result?.outcome, 'blocked');
        assert.equal(calls, 0);
        assert.equal((await attempt('waiting-consent:cloudflare')).status, 'released_before_send');
        assert.equal((await customer(f)).status, 'released');
        assert.deepEqual(await counters(f.dayKey), { reserved_requests: 0, reserved_units: 0, attempted_requests: 0, consumed_units: 0 });
      });

      await t.test('disabled accounting with migrated tables does not reach transport', async () => {
        process.env.DURABLE_ACCOUNTING_ENABLED = 'false';
        try {
          let calls = 0;
          const f = fixture('disabled', 9);
          const result = await route(f, async () => {
            calls++;
            throw new Error('Unexpected provider call');
          }, { preference: 'auto' });
          assert.equal(calls, 0);
          assert.equal(result.outcome, 'success');
          assert.equal(result.provider, 'local');
          assert.equal(await attempt('disabled:cloudflare'), undefined);
        } finally {
          process.env.DURABLE_ACCOUNTING_ENABLED = 'true';
        }
      });
    } finally {
      if (originalFlag === undefined) delete process.env.DURABLE_ACCOUNTING_ENABLED;
      else process.env.DURABLE_ACCOUNTING_ENABLED = originalFlag;
      await pool.end();
      globalThis._postgresPool = undefined;
    }
  });
});

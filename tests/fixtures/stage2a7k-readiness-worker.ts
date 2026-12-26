// Stage 2A.7K: Fresh-process worker for negative readiness & restart reclaim checks.
// Runs in a clean Node/tsx module graph so src/db/index.ts binds drizzle(pool)
// strictly to the target isolated schema/role without cached singleton bleed.

import assert from 'node:assert/strict';
import pg from 'pg';
import {
  assertDisposableTestDatabaseUrl,
  installOutboundNetworkGuard,
} from '../outboundNetworkGuard.ts';

const mode = process.argv[2] ?? '';
const schema = (process.env.STAGE2A7K_WORKER_SCHEMA ?? '').trim();
const role = (process.env.STAGE2A7K_WORKER_ROLE ?? '').trim();
const expectHint = (process.env.STAGE2A7K_EXPECT_HINT ?? '').trim();
const testDbUrl = (process.env.TEST_DATABASE_URL ?? '').trim();

assertDisposableTestDatabaseUrl(testDbUrl);
if (!/^stage2a7[a-z0-9_]+$/.test(schema)) {
  throw new Error(`Invalid worker schema: ${schema}`);
}
if (role && !/^p1_ro_[a-z0-9]+$/.test(role)) {
  throw new Error(`Invalid worker role: ${role}`);
}

const poolOptions = role
  ? `-c search_path=${schema} -c role=${role} -c statement_timeout=8000`
  : `-c search_path=${schema} -c statement_timeout=8000`;

const pool = new pg.Pool({
  connectionString: testDbUrl,
  options: poolOptions,
  max: 3,
});
(globalThis as Record<string, unknown>)._postgresPool = pool;

const guard = installOutboundNetworkGuard();
try {
  const { PostgresDurableAccountingStore } = await import('../../src/server/ai/durableAccounting.ts');
  const store = new PostgresDurableAccountingStore();

  if (mode === 'negative-readiness') {
    process.env.DURABLE_ACCOUNTING_ENABLED = 'true';
    const readiness = await store.checkReadiness({ force: true });
    assert.equal(readiness.ready, false, `Expected readiness.ready=false, got ${JSON.stringify(readiness)}`);
    if (expectHint) {
      assert.ok(
        JSON.stringify(readiness).toLowerCase().includes(expectHint.toLowerCase()),
        `Expected readiness payload to mention '${expectHint}', got ${JSON.stringify(readiness)}`
      );
    }

    if (!role) {
      const { routeManagedRefinement } = await import('../../src/server/ai/providerRouter.ts');
      const { MultiProviderQuotaManager } = await import('../../src/server/ai/quotaManager.ts');
      const { MultiProviderHealthTracker } = await import('../../src/server/ai/providerHealth.ts');
      const { getMultiProviderConfig } = await import('../../src/server/ai/providerRegistry.ts');

      let providerCalls = 0;
      const cfg = getMultiProviderConfig({
        CLOUDFLARE_ENABLED: 'true',
        CLOUDFLARE_FREE_PLAN_CONFIRMED: 'true',
        CLOUDFLARE_API_TOKEN: 'synthetic-token',
        CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
        GROQ_ENABLED: 'true',
        GROQ_API_KEY: 'gsk_synthetic_token',
        GROQ_MODEL: 'openai/gpt-oss-120b',
        MANAGED_AI_PROVIDER: 'groq',
        ENABLE_MANAGED_PROVIDER_FALLBACK: 'true',
        MANAGED_AI_FREE_ONLY: 'true',
        ALLOW_INTERNAL_CAP_FALLBACK: 'false',
      });
      const res = await routeManagedRefinement(
        {
          prompt:
            'Design a multi-tenant SaaS webhook delivery architecture without data leaks, with idempotent retries, rate-limit handling and audit logging. Present trade-offs in a concise markdown table.',
          systemInstruction: 'Only refine the prompt.',
          userInput: 'Refine architecture prompt.',
          preference: 'ai_only',
          consent: { cloudflare: true, groq: true },
          userId: 'neg-readiness-user',
          logicalRequestId: `neg_${Date.now()}`,
          fetchImpl: async () => {
            providerCalls += 1;
            throw new Error('Incompatible schema MUST block external dispatch');
          },
        },
        {
          config: cfg,
          durableStore: store,
          durableAccountingEnabled: true,
          quotaManager: new MultiProviderQuotaManager(),
          healthTracker: new MultiProviderHealthTracker(),
        }
      );
      assert.equal(providerCalls, 0, 'Incompatible schema must produce 0 outbound provider calls');
      assert.equal(res.outcome, 'error', 'ai_only mode must fail closed on incompatible schema');
    }
  } else if (mode === 'restart-seed') {
    const dayKey = (process.env.STAGE2A7K_DAY_KEY ?? '').trim();
    const periodKey = (process.env.STAGE2A7K_PERIOD_KEY ?? '').trim();
    const userId = Number(process.env.STAGE2A7K_USER_ID ?? '0');
    const workspaceId = Number(process.env.STAGE2A7K_WORKSPACE_ID ?? '0');
    const exhaustionReason = (process.env.STAGE2A7K_EXHAUSTION_REASON ?? 'cloudflare_free_daily_quota_3036').trim();
    assert.ok(dayKey && periodKey && userId > 0 && workspaceId > 0, 'Missing restart-seed env params');
    process.env.DURABLE_ACCOUNTING_ENABLED = 'true';

    // Seed expired claim + allowance hold + provider reservation via production accounting methods
    const staleNow = new Date(Date.now() - 60_000);
    const claimRes = await store.claimLogicalRequest({
      logicalRequestId: 'stale_restart_req',
      workspaceId,
      userId,
      idempotencyKey: 'stale-restart-idem',
      requestFingerprint: 'd'.repeat(64),
      dayKey,
      periodKey,
      staleTtlMs: 1_000,
      now: staleNow,
    });
    assert.equal(claimRes.ok, true, `stale claim failed: ${JSON.stringify(claimRes)}`);

    const holdRes = await store.reserveCustomerAllowanceHold({
      logicalRequestId: 'stale_restart_req',
      workspaceId,
      userId,
      periodKey,
      dayKey,
      isAdminDev: false,
      monthlyLimit: 20,
      dailyLimit: 20,
      provider: 'cloudflare',
      model: '@cf/google/gemma-4-26b-a4b-it',
      staleTtlMs: 1_000,
      now: staleNow,
    });
    assert.equal(holdRes.ok, true, `stale allowance hold failed: ${JSON.stringify(holdRes)}`);

    const staleReservedUnits = Number(process.env.STAGE2A7K_STALE_RESERVED_UNITS ?? '25');
    assert.ok(Number.isFinite(staleReservedUnits) && staleReservedUnits > 0, 'Invalid STAGE2A7K_STALE_RESERVED_UNITS');

    const staleCallRes = await store.reserveCall({
      requestId: 'stale_restart_req:cloudflare',
      logicalRequestId: 'stale_restart_req',
      workspaceId,
      userId,
      provider: 'cloudflare',
      model: '@cf/google/gemma-4-26b-a4b-it',
      dayKey,
      periodKey,
      estimatedInputTokens: 60,
      reservedUnits: staleReservedUnits,
      dailyRequestCap: 20,
      dailyUnitCap: 10_000,
      staleTtlMs: 1_000,
      now: staleNow,
    });
    assert.equal(staleCallRes.ok, true, `stale reserveCall failed: ${JSON.stringify(staleCallRes)}`);

    // Record confirmed upstream daily exhaustion on the same UTC day_key via production settleCall
    const probeRes = await store.reserveCall({
      requestId: 'exhaustion_probe_req:cloudflare',
      logicalRequestId: 'exhaustion_probe_req',
      workspaceId,
      userId,
      provider: 'cloudflare',
      model: '@cf/google/gemma-4-26b-a4b-it',
      dayKey,
      periodKey,
      estimatedInputTokens: 60,
      reservedUnits: 25,
      dailyRequestCap: 20,
      dailyUnitCap: 10_000,
      now: new Date(),
    });
    assert.equal(probeRes.ok, true, `exhaustion probe reserveCall failed: ${JSON.stringify(probeRes)}`);

    const settleRes = await store.settleCall({
      requestId: 'exhaustion_probe_req:cloudflare',
      outcome: 'settled_failed',
      outcomeKind: 'upstream_daily_quota_exhausted',
      failureCategory: 'upstream_quota_exhausted',
      markUpstreamDailyExhausted: true,
      upstreamExhaustedReason: exhaustionReason,
      now: new Date(),
    });
    assert.equal(settleRes.ok, true, `exhaustion probe settleCall failed: ${JSON.stringify(settleRes)}`);
  } else if (mode === 'restart-reclaim') {
    const dayKey = (process.env.STAGE2A7K_DAY_KEY ?? '').trim();
    const nextDayKey = (process.env.STAGE2A7K_NEXT_DAY_KEY ?? '').trim();
    const nextDayIso = (process.env.STAGE2A7K_NEXT_DAY_ISO ?? '').trim();
    const expectedReclaimedAttempts = Number(process.env.STAGE2A7K_EXPECT_RECLAIMED_ATTEMPTS ?? '0');
    const expectedReclaimedHolds = Number(process.env.STAGE2A7K_EXPECT_RECLAIMED_HOLDS ?? '0');
    assert.ok(
      Number.isInteger(expectedReclaimedAttempts) && expectedReclaimedAttempts >= 0,
      'Invalid STAGE2A7K_EXPECT_RECLAIMED_ATTEMPTS'
    );
    assert.ok(
      Number.isInteger(expectedReclaimedHolds) && expectedReclaimedHolds >= 0,
      'Invalid STAGE2A7K_EXPECT_RECLAIMED_HOLDS'
    );
    process.env.DURABLE_ACCOUNTING_ENABLED = 'true';
    const reclaimRes = await store.reclaimStaleWithAllowance(new Date());
    assert.equal(reclaimRes.errors, 0, `reclaimStaleWithAllowance had errors: ${JSON.stringify(reclaimRes)}`);
    assert.equal(
      reclaimRes.reclaimedAttempts,
      expectedReclaimedAttempts,
      `Expected ${expectedReclaimedAttempts} reclaimed attempt(s), got ${JSON.stringify(reclaimRes)}`
    );
    assert.equal(
      reclaimRes.reclaimedAllowanceHolds,
      expectedReclaimedHolds,
      `Expected ${expectedReclaimedHolds} reclaimed allowance hold(s), got ${JSON.stringify(reclaimRes)}`
    );

    // Same UTC quota window must remain blocked by confirmed upstream daily exhaustion
    if (dayKey) {
      const sameDayBlocked = await store.reserveCall({
        requestId: 'same_day_after_reclaim:cloudflare',
        logicalRequestId: 'same_day_after_reclaim',
        provider: 'cloudflare',
        model: '@cf/google/gemma-4-26b-a4b-it',
        dayKey,
        estimatedInputTokens: 60,
        reservedUnits: 25,
        dailyRequestCap: 20,
        dailyUnitCap: 10_000,
        now: new Date(),
      });
      assert.equal(sameDayBlocked.ok, false, 'Same UTC day must remain blocked while upstream_daily_exhausted=true');
      assert.equal(sameDayBlocked.reason, 'upstream_daily_exhausted');
    }

    // Next UTC quota window must NOT inherit stale upstream_daily_exhausted
    const rollRes = await store.reserveCall({
      requestId: 'utc_rollover_next_day:cloudflare',
      logicalRequestId: 'utc_rollover_next_day',
      provider: 'cloudflare',
      model: '@cf/google/gemma-4-26b-a4b-it',
      dayKey: nextDayKey,
      estimatedInputTokens: 60,
      reservedUnits: 25,
      dailyRequestCap: 1,
      dailyUnitCap: 100,
      now: new Date(nextDayIso),
    });
    assert.equal(rollRes.ok, true, `UTC rollover reservation failed: ${JSON.stringify(rollRes)}`);
  } else {
    throw new Error(`Unknown worker mode: ${mode}`);
  }

  assert.equal(guard.getBlockedAttempts().length, 0, 'Zero live outbound calls must occur in worker');
} finally {
  guard.uninstall();
  await pool.end();
}

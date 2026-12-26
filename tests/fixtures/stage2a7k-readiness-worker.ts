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
  } else if (mode === 'restart-reclaim') {
    const nextDayKey = (process.env.STAGE2A7K_NEXT_DAY_KEY ?? '').trim();
    const nextDayIso = (process.env.STAGE2A7K_NEXT_DAY_ISO ?? '').trim();
    process.env.DURABLE_ACCOUNTING_ENABLED = 'true';
    await store.reclaimStaleWithAllowance(new Date());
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

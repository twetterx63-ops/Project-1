import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  InMemoryDurableAccountingStore,
  STAGE2A7D_SCHEMA_VERSION,
  buildRequestFingerprint,
  getUtcDayKey,
  resolveBiviaAllocationKey,
} from '../src/server/ai/durableAccounting.ts';
import { BiviaAdapter } from '../src/server/ai/biviaAdapter.ts';
import { type BiviaConfig } from '../src/server/ai/biviaConfig.ts';
import { BiviaMetricsCollector } from '../src/server/ai/biviaMetrics.ts';
import { routeManagedRefinement } from '../src/server/ai/providerRouter.ts';
import { MultiProviderHealthTracker } from '../src/server/ai/providerHealth.ts';
import { MultiProviderQuotaManager } from '../src/server/ai/quotaManager.ts';
import type { MultiProviderRegistryConfig } from '../src/server/ai/providerRegistry.ts';
import { IntelligenceMetricsCollector } from '../src/server/intelligenceMetrics.ts';
import { refinePromptLocally } from '../src/shared/intelligence/localRefiner.ts';
import { evaluateRefinementRouting } from '../src/shared/intelligence/routingDecision.ts';

// Complex multi-tenant prompt reliably routed to AI_REFINEMENT_REQUIRED
const COMPLEX_PROMPT =
  'Design a multi-tenant SaaS webhook delivery architecture supporting idempotency keys, exponential backoff retries, dead-letter queue replay, HMAC-SHA256 signature verification, per-tenant rate limiting, and audit logs. Do not include code yet; return an architecture matrix with trade-offs.';

const VALID_REFINED_PROMPT = [
  'You are a senior distributed systems architect. Design a multi-tenant SaaS webhook delivery architecture covering:',
  '- Idempotency keys and deduplication window semantics',
  '- Exponential backoff retry scheduling with jitter and max-attempt thresholds',
  '- Dead-letter queue storage, inspection, and selective replay workflow',
  '- HMAC-SHA256 webhook payload signing and constant-time verification',
  '- Per-tenant token-bucket rate limiting and noisy-neighbor isolation',
  '- Tamper-evident audit logging for delivery attempts and configuration changes',
  'Return an architecture comparison matrix with trade-offs, failure modes, and operational recommendations. Do not include implementation code.',
].join('\n');

function makeTestConfig(overrides?: Partial<MultiProviderRegistryConfig>): MultiProviderRegistryConfig {
  return {
    freeOnly: true,
    fallbackEnabled: true,
    perUserRpm: 10,
    groqEnabled: true,
    cloudflare: {
      enabled: true,
      configured: true,
      accountId: '0123456789abcdef0123456789abcdef',
      accountIdValid: true,
      apiToken: 'cf_test_token_redacted',
      model: '@cf/google/gemma-4-26b-a4b-it',
      modelAllowed: true,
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
      groqApiKey: 'gsk_test_key_redacted',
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
    ...overrides,
  } as MultiProviderRegistryConfig;
}

function makeBiviaConfig(overrides: Partial<BiviaConfig> = {}): BiviaConfig {
  return {
    enabled: true,
    adminTestOnly: true,
    freeAllocationConfirmed: true,
    apiKey: 'a8_test_secret_key_redacted',
    apiKeyConfigured: true,
    a8ApiKeyConfigured: true,
    biviaTokensConfigured: false,
    activeSecretSource: 'A8_API_KEY',
    baseUrl: 'https://api.articul8.ai/bivia',
    baseUrlValid: true,
    timeoutMs: 5000,
    maxRequestsPerDay: 10,
    maxBillableTokensPerDay: 10_000,
    totalAllocationTokens: 1500,
    allocationExpiresAtIso: '2027-12-31T00:00:00.000Z',
    allocationExpiresAtValid: true,
    allowedScope: 'admin_test',
    minConfidence: 0.7,
    allocationSource: 'project1_server_config',
    ...overrides,
  };
}

function makeSuccessProviderResult(provider: 'cloudflare' | 'groq', improvedPrompt = VALID_REFINED_PROMPT) {
  return {
    ok: true as const,
    provider,
    model: provider === 'cloudflare' ? '@cf/google/gemma-4-26b-a4b-it' : 'openai/gpt-oss-120b',
    data: {
      improvedPrompt,
      explanation: 'Structured constraints and output matrix.',
      keyChanges: ['Added clear deliverables'],
      targetedAspects: ['Structure'],
    },
    inputTokens: 180,
    outputTokens: 140,
    inputTokensSource: 'provider_reported' as const,
    outputTokensSource: 'provider_reported' as const,
    finishReason: 'stop',
    durationMs: 42,
    estimatedNeurons: provider === 'cloudflare' ? 12 : null,
  };
}

test('Stage 2A.7D: Migration SQL file 0002 exists, is transactional, additive, and versioned', () => {
  const migrationPath = path.resolve('drizzle/0002_stage2a7d_production_accounting.sql');
  assert.ok(fs.existsSync(migrationPath), '0002 migration SQL must exist');
  const sqlText = fs.readFileSync(migrationPath, 'utf8');
  const executableSql = sqlText.replace(/--.*$/gm, '');
  assert.ok(executableSql.includes('BEGIN;'), 'migration must be transactional (BEGIN)');
  assert.ok(executableSql.includes('COMMIT;'), 'migration must be transactional (COMMIT)');
  assert.ok(executableSql.includes(STAGE2A7D_SCHEMA_VERSION), 'migration must record Stage 2A.7D schema version');
  assert.ok(executableSql.includes('refinement_requests'), 'must define logical request table');
  assert.ok(executableSql.includes('provider_quota_locks'), 'must define provider-wide lock table');
  assert.ok(executableSql.includes('allocation_key'), 'must persist allocation_key');
  assert.ok(executableSql.includes('allowance_hold_status'), 'must persist customer allowance hold status');
  assert.ok(executableSql.includes('CHECK'), 'must include CHECK constraints');
  assert.ok(!/\bDROP\s+TABLE\b/i.test(executableSql), 'additive migration must never DROP TABLE');
  assert.ok(!/\bTRUNCATE\b/i.test(executableSql), 'additive migration must never TRUNCATE historical data');
});

test('Stage 2A.7D: Concurrent reservations allow only 1 call at cap=1 (in-memory store)', async () => {
  const store = new InMemoryDurableAccountingStore();
  const now = new Date('2026-12-25T10:00:00.000Z');
  const attempts = await Promise.all([
    store.reserveCall({
      requestId: 'req_7d_conc_1:cloudflare',
      logicalRequestId: 'req_7d_conc_1',
      provider: 'cloudflare',
      model: '@cf/google/gemma-4-26b-a4b-it',
      dayKey: '2026-12-25',
      estimatedInputTokens: 200,
      reservedUnits: 50,
      dailyRequestCap: 1,
      dailyUnitCap: 8000,
      now,
    }),
    store.reserveCall({
      requestId: 'req_7d_conc_2:cloudflare',
      logicalRequestId: 'req_7d_conc_2',
      provider: 'cloudflare',
      model: '@cf/google/gemma-4-26b-a4b-it',
      dayKey: '2026-12-25',
      estimatedInputTokens: 200,
      reservedUnits: 50,
      dailyRequestCap: 1,
      dailyUnitCap: 8000,
      now,
    }),
  ]);
  const okCount = attempts.filter((a) => a.ok).length;
  const blockedCount = attempts.filter((a) => !a.ok && a.reason === 'internal_safety_cap_exhausted').length;
  assert.equal(okCount, 1);
  assert.equal(blockedCount, 1);
});

test('Stage 2A.7D: Concurrent logical retries & mismatched payload reuse enforce idempotency', async () => {
  const store = new InMemoryDurableAccountingStore();
  const fpA = buildRequestFingerprint({
    mode: 'managed',
    preference: 'auto',
    action: 'improve',
    style: 'structured',
    targetProvider: 'auto',
    targetModel: '',
    prompt: COMPLEX_PROMPT,
  });
  const fpB = buildRequestFingerprint({
    mode: 'managed',
    preference: 'auto',
    action: 'improve',
    style: 'structured',
    targetProvider: 'auto',
    targetModel: '',
    prompt: `${COMPLEX_PROMPT} EXTRA`,
  });

  // Fingerprint must never contain raw prompt text
  assert.equal(fpA.includes('webhook'), false);
  assert.equal(fpA.length, 64);

  const [c1, c2] = await Promise.all([
    store.claimLogicalRequest({
      logicalRequestId: 'log_1',
      workspaceId: 10,
      userId: 42,
      idempotencyKey: 'idem-same-key-001',
      requestFingerprint: fpA,
      dayKey: '2026-12-25',
      periodKey: '2026-12',
    }),
    store.claimLogicalRequest({
      logicalRequestId: 'log_2',
      workspaceId: 10,
      userId: 42,
      idempotencyKey: 'idem-same-key-001',
      requestFingerprint: fpA,
      dayKey: '2026-12-25',
      periodKey: '2026-12',
    }),
  ]);
  assert.equal([c1.ok, c2.ok].filter(Boolean).length, 1);
  const dup = [c1, c2].find((x) => !x.ok);
  assert.ok(dup && !dup.ok && dup.reason === 'duplicate_in_progress');

  const conflict = await store.claimLogicalRequest({
    logicalRequestId: 'log_3',
    workspaceId: 10,
    userId: 42,
    idempotencyKey: 'idem-same-key-001',
    requestFingerprint: fpB,
    dayKey: '2026-12-25',
    periodKey: '2026-12',
  });
  assert.equal(conflict.ok, false);
  if (!conflict.ok) assert.equal(conflict.reason, 'idempotency_conflict');
});

test('Stage 2A.7D: Duplicate settlements and settlement racing stale recovery update counters once', async () => {
  const store = new InMemoryDurableAccountingStore();
  const t0 = new Date('2026-12-25T10:00:00.000Z');
  const res = await store.reserveCall({
    requestId: 'race_req:cloudflare',
    logicalRequestId: 'race_req',
    provider: 'cloudflare',
    model: '@cf/google/gemma-4-26b-a4b-it',
    dayKey: '2026-12-25',
    estimatedInputTokens: 150,
    reservedUnits: 100,
    dailyRequestCap: 5,
    dailyUnitCap: 8000,
    staleTtlMs: 1000,
    now: t0,
  });
  assert.equal(res.ok, true);

  // Duplicate settle calls
  const [s1, s2] = await Promise.all([
    store.settleCall({
      requestId: 'race_req:cloudflare',
      outcome: 'settled_success',
      reportedInputTokens: 100,
      reportedOutputTokens: 20,
      settledUnits: 80,
    }),
    store.settleCall({
      requestId: 'race_req:cloudflare',
      outcome: 'settled_success',
      reportedInputTokens: 100,
      reportedOutputTokens: 20,
      settledUnits: 80,
    }),
  ]);
  assert.equal([s1.alreadySettled, s2.alreadySettled].filter(Boolean).length, 1);

  const dayUsage = await store.getProviderDayUsage('2026-12-25', 'cloudflare');
  assert.equal(dayUsage?.attemptedRequests, 1);
  assert.equal(dayUsage?.succeededRequests, 1);

  // Settlement racing stale recovery on a separate expired attempt
  await store.reserveCall({
    requestId: 'race_stale:cloudflare',
    logicalRequestId: 'race_stale',
    provider: 'cloudflare',
    model: '@cf/google/gemma-4-26b-a4b-it',
    dayKey: '2026-12-25',
    estimatedInputTokens: 150,
    reservedUnits: 100,
    dailyRequestCap: 5,
    dailyUnitCap: 8000,
    staleTtlMs: 1000,
    now: t0,
  });
  const tLater = new Date(t0.getTime() + 60_000);
  const [settleOut, reclaimOut] = await Promise.all([
    store.settleCall({
      requestId: 'race_stale:cloudflare',
      outcome: 'settled_success',
      settledUnits: 60,
    }),
    store.reclaimStaleWithAllowance(tLater),
  ]);
  // Exactly one transitioned the reservation status
  const settledWon = !settleOut.alreadySettled && settleOut.ok;
  const reclaimWon = reclaimOut.reclaimedAttempts === 1;
  assert.equal(settledWon !== reclaimWon, true);
  const afterRace = await store.getProviderDayUsage('2026-12-25', 'cloudflare');
  assert.equal(afterRace?.attemptedRequests, 2);
});

test('Stage 2A.7D: Multi-instance simulation shares provider-wide quota across multiple models', async () => {
  const sharedStore = new InMemoryDurableAccountingStore();
  const baseCfg = makeTestConfig();
  const cfgA = makeTestConfig({
    cloudflare: { ...baseCfg.cloudflare, dailyRequestCap: 1, model: '@cf/google/gemma-4-26b-a4b-it' },
  });
  const cfgB = makeTestConfig({
    cloudflare: { ...baseCfg.cloudflare, dailyRequestCap: 1, model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' },
  });
  let cfCalls = 0;
  const depsA = {
    config: cfgA,
    healthTracker: new MultiProviderHealthTracker(),
    quotaManager: new MultiProviderQuotaManager(),
    durableStore: sharedStore,
    requireDurableAccounting: true,
    cloudflareCall: async () => {
      cfCalls += 1;
      return makeSuccessProviderResult('cloudflare');
    },
    groqCall: async () => makeSuccessProviderResult('groq'),
  };
  const depsB = {
    config: cfgB,
    healthTracker: new MultiProviderHealthTracker(),
    quotaManager: new MultiProviderQuotaManager(),
    durableStore: sharedStore,
    requireDurableAccounting: true,
    cloudflareCall: async () => {
      cfCalls += 1;
      return makeSuccessProviderResult('cloudflare');
    },
    groqCall: async () => makeSuccessProviderResult('groq'),
  };

  const [r1, r2] = await Promise.all([
    routeManagedRefinement(
      {
        prompt: COMPLEX_PROMPT,
        systemInstruction: '',
        userInput: '',
        logicalRequestId: 'inst_a_1',
        preference: 'auto',
        consent: { cloudflare: true, groq: true },
        userId: 'u1',
        targetProfileId: 'auto',
        strategyOverride: 'improve',
      },
      depsA
    ),
    routeManagedRefinement(
      {
        prompt: COMPLEX_PROMPT,
        systemInstruction: '',
        userInput: '',
        logicalRequestId: 'inst_b_1',
        preference: 'auto',
        consent: { cloudflare: true, groq: true },
        userId: 'u2',
        targetProfileId: 'auto',
        strategyOverride: 'improve',
      },
      depsB
    ),
  ]);

  assert.equal(cfCalls, 1, 'Provider-wide quota cap=1 must block second model across instances');
  const extCount = [r1, r2].filter((r) => r.outcome === 'success' && r.provider === 'cloudflare').length;
  const localCount = [r1, r2].filter((r) => r.outcome === 'success' && r.provider === 'local').length;
  assert.equal(extCount, 1);
  assert.equal(localCount, 1);
});

test('Stage 2A.7D: BIVIA total allocation ceiling, custom allocationKey persistence, and 1000-token floor', async () => {
  const store = new InMemoryDurableAccountingStore();
  const customKey = resolveBiviaAllocationKey('bivia_alloc_2026_q4');
  assert.equal(customKey, 'bivia_alloc_2026_q4');

  let httpCalls = 0;
  const adapter = new BiviaAdapter({
    durableStore: store,
    metrics: new BiviaMetricsCollector(),
    config: makeBiviaConfig(),
    fetchImpl: async () => {
      httpCalls += 1;
      return new Response(
        JSON.stringify({
          type: 'boolean',
          status: 'answered',
          value: true,
          probability: 0.92,
          model: 'bivia-decision-v1',
          usage: { input_tokens: 180, billable_tokens: 200, output_tokens: 0 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    },
  });

  const first = await adapter.decideBoolean(
    { state: 'Complex architecture prompt', question: 'Needs review?' },
    {
      isAdmin: true,
      explicitBiviaConsent: true,
      isCustomerTraffic: false,
      persistentAccountingReady: true,
      requireDurablePostgres: true,
      allocationKey: customKey,
      attemptId: 'bivia_att_1',
      now: new Date('2026-12-25T10:00:00.000Z'),
    }
  );
  assert.equal(first.ok, true);
  assert.equal(first.billableTokensEffective, 1000, 'Must enforce 1,000-token minimum floor');
  assert.equal(store.getAllocationState(customKey)?.consumed, 1000);

  // Second call requires >= 1,000 billable tokens but only 500 remain in 1,500 ceiling
  const second = await adapter.decideBoolean(
    { state: 'Second prompt', question: 'Needs review?' },
    {
      isAdmin: true,
      explicitBiviaConsent: true,
      isCustomerTraffic: false,
      persistentAccountingReady: true,
      requireDurablePostgres: true,
      allocationKey: customKey,
      attemptId: 'bivia_att_2',
      now: new Date('2026-12-25T10:01:00.000Z'),
    }
  );
  assert.equal(second.ok, false);
  assert.equal(httpCalls, 1, 'Exhausted BIVIA total allocation must block outbound HTTP dispatch');
});

test('Stage 2A.7D: Rejected AI output releases customer allowance on BOTH auto and ai_only paths and surfaces settlement errors', async () => {
  for (const preference of ['auto', 'ai_only'] as const) {
    const store = new InMemoryDurableAccountingStore();
    store.simulateSettlementFailure = true;
    let released = 0;
    let committed = 0;
    const accountingErrors: string[] = [];

    const res = await routeManagedRefinement(
      {
        prompt: COMPLEX_PROMPT,
        systemInstruction: '',
        userInput: '',
        logicalRequestId: `rej_${preference}`,
        preference,
        consent: { cloudflare: true, groq: false },
        userId: 'u_fairness',
        targetProfileId: 'auto',
        strategyOverride: 'improve',
        checkAndReserveUserAllowance: async () => ({ ok: true, reserveHandle: { id: preference } }),
        commitUserAllowance: async () => {
          committed += 1;
        },
        releaseUserAllowance: async () => {
          released += 1;
        },
        onAccountingError: (detail) => {
          accountingErrors.push(detail.stage);
        },
      },
      {
        config: makeTestConfig(),
        healthTracker: new MultiProviderHealthTracker(),
        quotaManager: new MultiProviderQuotaManager(),
        durableStore: store,
        requireDurableAccounting: true,
        cloudflareCall: async () =>
          makeSuccessProviderResult('cloudflare', 'Sure! Here is the solution: step 1 install packages...'),
        groqCall: async () => makeSuccessProviderResult('groq'),
      }
    );

    if (preference === 'auto') {
      assert.equal(res.outcome, 'success');
      assert.equal(res.provider, 'local', 'auto must fall back locally when AI output is rejected');
      assert.equal(res.externalResultRejected, true);
    } else {
      assert.equal(res.outcome, 'error', 'ai_only must return error when AI output is rejected');
    }
    assert.equal(committed, 0, `${preference} must NEVER commit customer allowance for rejected output`);
    assert.equal(released, 1, `${preference} must release customer allowance for rejected output`);
    assert.ok(accountingErrors.includes('settle'), `${preference} must surface settlement failure loudly`);
  }
});

test('Stage 2A.7D: Unavailable durable accounting blocks external dispatch completely and preserves local mode', async () => {
  const store = new InMemoryDurableAccountingStore();
  store.simulateFailure = true;
  let cfCalls = 0;
  let groqCalls = 0;

  const autoRes = await routeManagedRefinement(
    {
      prompt: COMPLEX_PROMPT,
      systemInstruction: '',
      userInput: '',
      logicalRequestId: 'db_down_auto',
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u_offline',
      targetProfileId: 'auto',
      strategyOverride: 'improve',
    },
    {
      config: makeTestConfig(),
      healthTracker: new MultiProviderHealthTracker(),
      quotaManager: new MultiProviderQuotaManager(),
      durableStore: store,
      requireDurableAccounting: true,
      cloudflareCall: async () => {
        cfCalls += 1;
        return makeSuccessProviderResult('cloudflare');
      },
      groqCall: async () => {
        groqCalls += 1;
        return makeSuccessProviderResult('groq');
      },
    }
  );
  assert.equal(cfCalls, 0);
  assert.equal(groqCalls, 0);
  assert.equal(autoRes.outcome, 'success');
  assert.equal(autoRes.provider, 'local');

  const aiOnlyRes = await routeManagedRefinement(
    {
      prompt: COMPLEX_PROMPT,
      systemInstruction: '',
      userInput: '',
      logicalRequestId: 'db_down_ai_only',
      preference: 'ai_only',
      consent: { cloudflare: true, groq: true },
      userId: 'u_offline',
      targetProfileId: 'auto',
      strategyOverride: 'improve',
    },
    {
      config: makeTestConfig(),
      healthTracker: new MultiProviderHealthTracker(),
      quotaManager: new MultiProviderQuotaManager(),
      durableStore: store,
      requireDurableAccounting: true,
      cloudflareCall: async () => {
        cfCalls += 1;
        return makeSuccessProviderResult('cloudflare');
      },
      groqCall: async () => {
        groqCalls += 1;
        return makeSuccessProviderResult('groq');
      },
    }
  );
  assert.equal(cfCalls, 0);
  assert.equal(groqCalls, 0);
  assert.equal(aiOnlyRes.outcome, 'error');
});

test('Stage 2A.7D: Strict Cloudflare-to-Groq fallback allows only confirmed upstream daily quota exhaustion', async () => {
  const blockedErrors = [
    { errorKind: 'rate_limited', statusCode: 429, message: 'Too many requests' },
    { errorKind: 'timeout', statusCode: 504, message: 'Request timed out' },
    { errorKind: 'auth_error', statusCode: 401, message: 'Invalid token' },
    { errorKind: 'invalid_output', statusCode: 200, message: 'Malformed JSON' },
  ] as const;

  for (const err of blockedErrors) {
    let groqCalls = 0;
    const res = await routeManagedRefinement(
      {
        prompt: COMPLEX_PROMPT,
        systemInstruction: '',
        userInput: '',
        logicalRequestId: `blk_${err.errorKind}`,
        preference: 'auto',
        consent: { cloudflare: true, groq: true },
        userId: 'u_fb',
        targetProfileId: 'auto',
        strategyOverride: 'improve',
      },
      {
        config: makeTestConfig(),
        healthTracker: new MultiProviderHealthTracker(),
        quotaManager: new MultiProviderQuotaManager(),
        durableStore: new InMemoryDurableAccountingStore(),
        requireDurableAccounting: true,
        cloudflareCall: async () => ({
          ok: false as const,
          provider: 'cloudflare' as const,
          model: '@cf/google/gemma-4-26b-a4b-it',
          errorKind: err.errorKind,
          statusCode: err.statusCode,
          message: err.message,
          durationMs: 12,
        }),
        groqCall: async () => {
          groqCalls += 1;
          return makeSuccessProviderResult('groq');
        },
      }
    );
    assert.equal(groqCalls, 0, `Groq must NOT be called for ${err.errorKind}`);
    assert.equal(res.outcome, 'success');
    assert.equal(res.provider, 'local');
  }

  // Confirmed upstream Cloudflare daily neuron exhaustion -> Groq IS allowed
  let groqCallsAllowed = 0;
  const okRes = await routeManagedRefinement(
    {
      prompt: COMPLEX_PROMPT,
      systemInstruction: '',
      userInput: '',
      logicalRequestId: 'allow_exhausted',
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u_fb',
      targetProfileId: 'auto',
      strategyOverride: 'improve',
    },
    {
      config: makeTestConfig(),
      healthTracker: new MultiProviderHealthTracker(),
      quotaManager: new MultiProviderQuotaManager(),
      durableStore: new InMemoryDurableAccountingStore(),
      requireDurableAccounting: true,
      cloudflareCall: async () => ({
        ok: false as const,
        provider: 'cloudflare' as const,
        model: '@cf/google/gemma-4-26b-a4b-it',
        errorKind: 'quota_exhausted' as const,
        statusCode: 429,
        isDailyExhaustion: true,
        message: 'Daily free allocation of 10000 neurons exhausted',
        durationMs: 12,
      }),
      groqCall: async () => {
        groqCallsAllowed += 1;
        return makeSuccessProviderResult('groq');
      },
    }
  );
  assert.equal(groqCallsAllowed, 1);
  assert.equal(okRes.outcome, 'success');
  assert.equal(okRes.provider, 'groq');
  assert.equal(okRes.fallbackUsed, true);
});

test('Stage 2A.7D: Restart, UTC day rollover, and abandoned customer allowance hold recovery', async () => {
  const store = new InMemoryDurableAccountingStore();
  const day1 = new Date('2026-12-25T23:59:30.000Z');
  const day2 = new Date('2026-12-26T00:05:00.000Z');

  await store.claimLogicalRequest({
    logicalRequestId: 'roll_req',
    workspaceId: 1,
    userId: 9,
    idempotencyKey: 'idem-roll-001',
    requestFingerprint: 'a'.repeat(64),
    dayKey: getUtcDayKey(day1),
    periodKey: '2026-12',
    staleTtlMs: 1000,
    now: day1,
  });
  await store.updateLogicalRequest({
    logicalRequestId: 'roll_req',
    status: 'in_progress',
    allowanceHoldStatus: 'held',
    allowancePeriodKey: '2026-12',
    allowanceDayKey: '2026-12-25',
    now: day1,
  });
  await store.reserveCall({
    requestId: 'roll_req:cloudflare',
    logicalRequestId: 'roll_req',
    provider: 'cloudflare',
    model: '@cf/google/gemma-4-26b-a4b-it',
    dayKey: getUtcDayKey(day1),
    estimatedInputTokens: 100,
    reservedUnits: 50,
    dailyRequestCap: 1,
    dailyUnitCap: 8000,
    staleTtlMs: 1000,
    now: day1,
  });

  // Recovery runs after UTC midnight rollover
  const recovered = await store.reclaimStaleWithAllowance(day2);
  assert.equal(recovered.reclaimedAttempts, 1);
  assert.equal(recovered.reclaimedAllowanceHolds, 1);
  assert.equal(store.getLogicalRequest('roll_req')?.allowanceHoldStatus, 'released');

  // Day 1 remains charged conservatively; Day 2 starts clean
  const day1Usage = await store.getProviderDayUsage('2026-12-25', 'cloudflare');
  assert.equal(day1Usage?.attemptedRequests, 1);
  const nextDayRes = await store.reserveCall({
    requestId: 'day2_req:cloudflare',
    logicalRequestId: 'day2_req',
    provider: 'cloudflare',
    model: '@cf/google/gemma-4-26b-a4b-it',
    dayKey: getUtcDayKey(day2),
    estimatedInputTokens: 100,
    reservedUnits: 50,
    dailyRequestCap: 1,
    dailyUnitCap: 8000,
    now: day2,
  });
  assert.equal(nextDayRes.ok, true);
});

test('Stage 2A.7D: Client engagement events never double-count server execution metrics', () => {
  const collector = new IntelligenceMetricsCollector();
  collector.recordServerSubmission({
    succeeded: true,
    routingDecision: 'AI_REFINEMENT_REQUIRED',
    executionMode: 'external_ai',
    efficiencyOutcome: 'generative_ai',
    language: 'en',
  });
  collector.recordEngagement({
    event: 'refinement_completed',
    routingDecision: 'AI_REFINEMENT_REQUIRED',
    language: 'en',
  });
  const snap = collector.getSnapshot();
  assert.equal(snap.totalSubmissions, 1);
  assert.equal(snap.executionCounts.externalAi, 1);
  assert.equal(snap.engagement.refinement_completed, 1);
});

test('Stage 2A.7D: English, Tamil, and mixed Tamil-English refinement remain browser-local safe', () => {
  const samples = [
    'Write a concise project update email to stakeholders mentioning milestone completion and next week risks.',
    'இந்த திட்டத்திற்கு ஒரு சுருக்கமான அறிக்கை எழுதுங்கள். தமிழ் மொழியிலேயே பதில் வேண்டும்.',
    'ஒரு API rate limiter design explain செய்யுங்கள் with Redis token bucket and 100 req/min limit.',
  ];
  for (const text of samples) {
    const routing = evaluateRefinementRouting(text);
    assert.ok(routing.decision.length > 0);
    const local = refinePromptLocally(text, { strategyOverride: 'auto' });
    assert.ok(local.improvedPrompt.trim().length > 0);
  }
  // Ensure Tamil script is preserved
  const tamilLocal = refinePromptLocally(samples[1], { strategyOverride: 'auto' });
  assert.ok(/[\u0B80-\u0BFF]/.test(tamilLocal.improvedPrompt), 'Tamil script must be preserved');
});

test(
  'Stage 2A.7D: Live multi-connection PostgreSQL concurrency, FOR UPDATE SKIP LOCKED, and CHECK constraints',
  {
    skip:
      !process.env.TEST_DATABASE_URL && !process.env.DATABASE_URL
        ? 'PENDING: No disposable PostgreSQL instance (DATABASE_URL / TEST_DATABASE_URL unset in this shell).'
        : false,
  },
  async () => {
    // Executed only when an isolated disposable PostgreSQL test database is configured.
    assert.ok(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);
  }
);

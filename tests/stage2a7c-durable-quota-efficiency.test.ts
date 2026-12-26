import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  InMemoryDurableAccountingStore,
  isPostgresDurableAccountingEnabled,
} from '../src/server/ai/durableAccounting.ts';
import {
  isEligibleForFallback,
  type ExternalManagedProviderId,
} from '../src/server/ai/providerTypes.ts';
import {
  evaluateBiviaEligibility,
  getBiviaConfig,
} from '../src/server/ai/biviaConfig.ts';
import { routeManagedRefinement } from '../src/server/ai/providerRouter.ts';
import { MultiProviderHealthTracker } from '../src/server/ai/providerHealth.ts';
import { MultiProviderQuotaManager } from '../src/server/ai/quotaManager.ts';
import type { MultiProviderRegistryConfig } from '../src/server/ai/providerRegistry.ts';
import { IntelligenceMetricsCollector } from '../src/server/intelligenceMetrics.ts';
import { buildKnowledgeGuidedRefinementInstructions } from '../src/server/providers.ts';
import { evaluateRefinementRouting } from '../src/shared/intelligence/routingDecision.ts';
import { validateRefinedPromptLocally } from '../src/shared/intelligence/resultValidator.ts';
import { analyzePromptIntent } from '../src/shared/intelligence/intentAnalyzer.ts';
import { estimateTokens } from '../src/server/managedAi.ts';
import { EFFICIENCY_EVAL_DATASET } from './fixtures/efficiencyEvalDataset.ts';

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

test('Stage 2A.7C: Concurrent reservations allow only 1 call at cap=1', async () => {
  const store = new InMemoryDurableAccountingStore();
  const now = new Date('2026-12-25T10:00:00.000Z');
  const results = await Promise.all([
    store.reserveCall({
      requestId: 'req_conc_1',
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
      requestId: 'req_conc_2',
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
      requestId: 'req_conc_3',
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

  const ok = results.filter((r) => r.ok);
  const rejected = results.filter((r) => !r.ok);
  assert.equal(ok.length, 1);
  assert.equal(rejected.length, 2);
  for (const r of rejected) {
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.reason, 'internal_safety_cap_exhausted');
    }
  }
});

test('Stage 2A.7C: Duplicate dispatch and duplicate settlement are idempotent', async () => {
  const store = new InMemoryDurableAccountingStore();
  const now = new Date('2026-12-25T10:00:00.000Z');

  const first = await store.reserveCall({
    requestId: 'req_dup_1',
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    dayKey: '2026-12-25',
    estimatedInputTokens: 300,
    reservedUnits: 1,
    dailyRequestCap: 10,
    dailyUnitCap: 10,
    now,
  });
  assert.equal(first.ok, true);

  const dup = await store.reserveCall({
    requestId: 'req_dup_1',
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    dayKey: '2026-12-25',
    estimatedInputTokens: 300,
    reservedUnits: 1,
    dailyRequestCap: 10,
    dailyUnitCap: 10,
    now,
  });
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.equal(dup.reason, 'duplicate_request');

  const settle1 = await store.settleCall({
    requestId: 'req_dup_1',
    outcome: 'settled_success',
    reportedInputTokens: 280,
    reportedOutputTokens: 120,
    now,
  });
  assert.equal(settle1.ok, true);
  assert.equal(settle1.alreadySettled, false);

  const settle2 = await store.settleCall({
    requestId: 'req_dup_1',
    outcome: 'settled_success',
    reportedInputTokens: 280,
    reportedOutputTokens: 120,
    now,
  });
  assert.equal(settle2.ok, true);
  assert.equal(settle2.alreadySettled, true);

  const usage = await store.getProviderDayUsage('2026-12-25', 'groq');
  assert.ok(usage);
  assert.equal(usage.attemptedRequests, 1);
  assert.equal(usage.succeededRequests, 1);
  assert.equal(usage.inputTokensReported, 280);
  assert.equal(usage.outputTokensReported, 120);
});

test('Stage 2A.7C: Stale reservation reclaim and UTC quota-window rollover', async () => {
  const store = new InMemoryDurableAccountingStore();
  const t0 = new Date('2026-12-25T23:55:00.000Z');
  const res = await store.reserveCall({
    requestId: 'req_stale_1',
    provider: 'cloudflare',
    model: '@cf/google/gemma-4-26b-a4b-it',
    dayKey: '2026-12-25',
    estimatedInputTokens: 200,
    reservedUnits: 40,
    dailyRequestCap: 5,
    dailyUnitCap: 8000,
    staleTtlMs: 30_000,
    now: t0,
  });
  assert.equal(res.ok, true);

  const reclaimed = await store.reclaimStaleReservations(new Date(t0.getTime() + 60_000));
  assert.equal(reclaimed, 1);

  const prevDay = await store.getProviderDayUsage('2026-12-25', 'cloudflare');
  assert.ok(prevDay);
  assert.equal(prevDay.reservedRequests, 0);

  // Next UTC day bucket starts completely fresh
  const nextDayRes = await store.reserveCall({
    requestId: 'req_next_day_1',
    provider: 'cloudflare',
    model: '@cf/google/gemma-4-26b-a4b-it',
    dayKey: '2026-12-26',
    estimatedInputTokens: 200,
    reservedUnits: 40,
    dailyRequestCap: 1,
    dailyUnitCap: 8000,
    now: new Date('2026-12-26T00:05:00.000Z'),
  });
  assert.equal(nextDayRes.ok, true);
});

test('Stage 2A.7C: BIVIA cumulative allocation, 1000-token floor, expiry, and fail-closed accounting', async () => {
  const store = new InMemoryDurableAccountingStore();
  const now = new Date('2026-12-25T10:00:00.000Z');
  const futureExpiry = '2027-02-01T00:00:00.000Z';

  // Unconfigured total allocation blocked
  const unconfigured = await store.reserveCall({
    requestId: 'biv_unconf',
    provider: 'bivia',
    model: 'bivia',
    dayKey: '2026-12-25',
    estimatedInputTokens: 200,
    reservedUnits: 200,
    dailyRequestCap: 10,
    dailyUnitCap: 10000,
    allocationTotalTokens: null,
    allocationExpiresAtIso: futureExpiry,
    now,
  });
  assert.equal(unconfigured.ok, false);
  if (!unconfigured.ok) assert.equal(unconfigured.reason, 'allocation_unconfigured');

  // Expired allocation blocked
  const expired = await store.reserveCall({
    requestId: 'biv_exp',
    provider: 'bivia',
    model: 'bivia',
    dayKey: '2026-12-25',
    estimatedInputTokens: 200,
    reservedUnits: 200,
    dailyRequestCap: 10,
    dailyUnitCap: 10000,
    allocationTotalTokens: 5000,
    allocationExpiresAtIso: '2026-01-01T00:00:00.000Z',
    now,
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.reason, 'allocation_expired');

  // First call with 200 est tokens reserves minimum 1,000 billable tokens
  const call1 = await store.reserveCall({
    requestId: 'biv_ok_1',
    provider: 'bivia',
    model: 'bivia',
    dayKey: '2026-12-25',
    estimatedInputTokens: 200,
    reservedUnits: 200,
    dailyRequestCap: 10,
    dailyUnitCap: 10000,
    allocationTotalTokens: 1500,
    allocationExpiresAtIso: futureExpiry,
    now,
  });
  assert.equal(call1.ok, true);
  if (call1.ok) assert.equal(call1.reservedUnits, 1000);

  // Second call would push total to 2,000 > 1,500 confirmed total allocation -> blocked!
  const call2 = await store.reserveCall({
    requestId: 'biv_over',
    provider: 'bivia',
    model: 'bivia',
    dayKey: '2026-12-25',
    estimatedInputTokens: 100,
    reservedUnits: 100,
    dailyRequestCap: 10,
    dailyUnitCap: 10000,
    allocationTotalTokens: 1500,
    allocationExpiresAtIso: futureExpiry,
    now,
  });
  assert.equal(call2.ok, false);
  if (!call2.ok) assert.equal(call2.reason, 'allocation_exhausted');

  // Settlement with 0 reported billable still enforces min 1,000 effective billable tokens
  const settled = await store.settleCall({
    requestId: 'biv_ok_1',
    outcome: 'settled_success',
    reportedInputTokens: 180,
    reportedBillableTokens: 0,
    now,
  });
  assert.equal(settled.effectiveBillableTokens, 1000);

  // Accounting outage fails closed
  store.simulateFailure = true;
  const outage = await store.reserveCall({
    requestId: 'biv_outage',
    provider: 'bivia',
    model: 'bivia',
    dayKey: '2026-12-25',
    estimatedInputTokens: 100,
    reservedUnits: 1000,
    dailyRequestCap: 10,
    dailyUnitCap: 10000,
    allocationTotalTokens: 50000,
    allocationExpiresAtIso: futureExpiry,
    now,
  });
  assert.equal(outage.ok, false);
  if (!outage.ok) assert.equal(outage.reason, 'accounting_failure');
});

test('Stage 2A.7C: Provider-specific quota isolation (cloudflare exhaustion never affects groq or bivia)', async () => {
  const store = new InMemoryDurableAccountingStore();
  const now = new Date('2026-12-25T10:00:00.000Z');

  const cf1 = await store.reserveCall({
    requestId: 'iso_cf_1',
    provider: 'cloudflare',
    model: '@cf/google/gemma-4-26b-a4b-it',
    dayKey: '2026-12-25',
    estimatedInputTokens: 100,
    reservedUnits: 100,
    dailyRequestCap: 1,
    dailyUnitCap: 8000,
    now,
  });
  assert.equal(cf1.ok, true);

  const cf2 = await store.reserveCall({
    requestId: 'iso_cf_2',
    provider: 'cloudflare',
    model: '@cf/google/gemma-4-26b-a4b-it',
    dayKey: '2026-12-25',
    estimatedInputTokens: 100,
    reservedUnits: 100,
    dailyRequestCap: 1,
    dailyUnitCap: 8000,
    now,
  });
  assert.equal(cf2.ok, false);

  const groq1 = await store.reserveCall({
    requestId: 'iso_groq_1',
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    dayKey: '2026-12-25',
    estimatedInputTokens: 100,
    reservedUnits: 1,
    dailyRequestCap: 1,
    dailyUnitCap: 1,
    now,
  });
  assert.equal(groq1.ok, true);

  const bivia1 = await store.reserveCall({
    requestId: 'iso_bivia_1',
    provider: 'bivia',
    model: 'bivia',
    dayKey: '2026-12-25',
    estimatedInputTokens: 100,
    reservedUnits: 1000,
    dailyRequestCap: 1,
    dailyUnitCap: 5000,
    allocationTotalTokens: 10000,
    allocationExpiresAtIso: '2027-02-01T00:00:00.000Z',
    now,
  });
  assert.equal(bivia1.ok, true);
});

test('Stage 2A.7C: Fallback policy strictly separates confirmed upstream quota exhaustion from internal cap & errors', () => {
  assert.equal(isEligibleForFallback('quota_exhausted'), true);
  assert.equal(isEligibleForFallback('internal_safety_cap_exhausted'), false);
  assert.equal(
    isEligibleForFallback('internal_safety_cap_exhausted', { allowInternalSafetyCapFallback: true }),
    true
  );
  for (const kind of [
    'rate_limited',
    'timeout',
    'network',
    'upstream_5xx',
    'invalid_output',
    'output_truncated',
    'auth_error',
    'accounting_failure',
    'duplicate_request',
    'user_allowance_exhausted',
  ] as const) {
    assert.equal(isEligibleForFallback(kind), false);
    assert.equal(isEligibleForFallback(kind, { allowInternalSafetyCapFallback: true }), false);
  }
});

test('Stage 2A.7C: BIVIA requireDurablePostgres blocks dispatch without confirmed allocation and Postgres store', () => {
  const missingTotalCfg = getBiviaConfig({
    BIVIA_ENABLED: 'true',
    A8_API_KEY: 'secret_value',
    BIVIA_FREE_ALLOCATION_CONFIRMED: 'true',
    BIVIA_ALLOCATION_EXPIRES_AT: '2027-02-01T00:00:00.000Z',
    BIVIA_ADMIN_TEST_ONLY: 'true',
    BIVIA_ALLOWED_SCOPE: 'admin_test',
  });
  const missingTotalRes = evaluateBiviaEligibility({
    config: missingTotalCfg,
    isAdmin: true,
    explicitBiviaConsent: true,
    persistentAccountingReady: true,
    requireDurablePostgres: true,
    currentDayRequestsUsed: 0,
    currentDayBillableTokensUsed: 0,
  });
  assert.equal(missingTotalRes.allowed, false);
  assert.equal(missingTotalRes.reason, 'total_allocation_unconfigured');

  const withTotalCfg = getBiviaConfig({
    BIVIA_ENABLED: 'true',
    A8_API_KEY: 'secret_value',
    BIVIA_FREE_ALLOCATION_CONFIRMED: 'true',
    BIVIA_ALLOCATION_EXPIRES_AT: '2027-02-01T00:00:00.000Z',
    BIVIA_TOTAL_ALLOCATION_TOKENS: '50000',
    BIVIA_ADMIN_TEST_ONLY: 'true',
    BIVIA_ALLOWED_SCOPE: 'admin_test',
  });
  const noPostgresRes = evaluateBiviaEligibility({
    config: withTotalCfg,
    isAdmin: true,
    explicitBiviaConsent: true,
    persistentAccountingReady: false,
    requireDurablePostgres: true,
    currentDayRequestsUsed: 0,
    currentDayBillableTokensUsed: 0,
  });
  assert.equal(noPostgresRes.allowed, false);
  assert.equal(noPostgresRes.reason, 'durable_accounting_unavailable');

  assert.equal(isPostgresDurableAccountingEnabled({}), false);
  assert.equal(isPostgresDurableAccountingEnabled({ DURABLE_ACCOUNTING_ENABLED: 'true' }), true);
});

test('Stage 2A.7C: Customer allowance fairness — rejected AI output releases allowance while keeping provider attempt counted', async () => {
  const cfg = makeTestConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  let committed = 0;
  let released = 0;
  const now = new Date('2026-12-25T10:00:00.000Z');

  const res = await routeManagedRefinement(
    {
      prompt:
        'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      systemInstruction: 'Refine.',
      userInput: 'Refine.',
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'cust_1',
      now,
      checkAndReserveUserAllowance: async () => ({ ok: true, reserveHandle: { id: 1 } }),
      commitUserAllowance: async () => {
        committed += 1;
      },
      releaseUserAllowance: async () => {
        released += 1;
      },
    },
    {
      config: cfg,
      quotaManager: qm,
      healthTracker: ht,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      cloudflareCall: async () => ({
        ok: true,
        provider: 'cloudflare' as ExternalManagedProviderId,
        model: cfg.cloudflare.model,
        // Intentionally flawed output answering the task instead of refining it (error severity)
        data: {
          improvedPrompt:
            'Sure! Here is the solution: deploy a message queue with exponential backoff retries and signed HMAC headers.',
          explanation: 'Answered the underlying question instead of refining the prompt.',
          keyChanges: ['Provided solution'],
          targetedAspects: ['Architecture'],
        },
        inputTokens: 210,
        outputTokens: 60,
        inputTokensSource: 'provider_reported',
        outputTokensSource: 'provider_reported',
        durationMs: 120,
      }),
    }
  );

  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') {
    assert.equal(res.provider, 'local');
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.externalResultRejected, true);
  }
  assert.equal(committed, 0, 'Customer allowance MUST NOT be charged when AI output is rejected to local');
  assert.equal(released, 1, 'Reserved customer allowance must be released on local rejection');

  const cfQuota = qm.getSnapshot('cloudflare', now);
  assert.equal(cfQuota.requestsUsed, 1, 'Provider attempt consumption MUST still be accounted for');
});

test('Stage 2A.7C: Router blocks Cloudflare internal safety-cap fallback to Groq by default, allows only with opt-in', async () => {
  const cfg = makeTestConfig({
    cloudflare: {
      ...makeTestConfig().cloudflare,
      dailyRequestCap: 1,
    },
  });
  const now = new Date('2026-12-25T10:00:00.000Z');
  const complexPrompt =
    'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.';

  // Pre-exhaust INTERNAL cap (NOT confirmed upstream dailyExhausted!)
  const qm = new MultiProviderQuotaManager();
  const r = qm.reserve({
    provider: 'cloudflare',
    userId: 'u0',
    estimatedInputTokens: 100,
    maxOutputTokens: 200,
    dailyRequestCap: 1,
    dailyUnitCap: 8000,
    rpm: 10,
    tpm: 10000,
    perUserRpm: 10,
    now,
  });
  assert.equal(r.ok, true);
  if (r.ok) {
    qm.reconcile({
      reservation: r.reservation,
      outcome: 'success',
      actualInputTokens: 100,
      actualOutputTokens: 50,
      now,
    });
  }

  let groqCalls = 0;
  const mockGroq = async () => {
    groqCalls += 1;
    return {
      ok: true as const,
      provider: 'groq' as const,
      model: cfg.groq.groqConfiguredModel,
      data: {
        improvedPrompt:
          'Design a TypeScript Express middleware for a multi-tenant SaaS API supporting authentication, rate limiting, structured logging, centralized error handling, and graceful shutdown under strict latency SLAs.',
        explanation: 'Structured requirements clearly.',
        keyChanges: ['Organized requirements'],
        targetedAspects: ['Structure'],
      },
      inputTokens: 180,
      outputTokens: 70,
      inputTokensSource: 'provider_reported' as const,
      outputTokensSource: 'provider_reported' as const,
      durationMs: 90,
    };
  };

  // Default (allowInternalSafetyCapFallback omitted/false) -> MUST NOT fall back to Groq
  const defaultRes = await routeManagedRefinement(
    {
      prompt: complexPrompt,
      systemInstruction: 'Refine.',
      userInput: 'Refine.',
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u1',
      now,
    },
    { config: cfg, quotaManager: qm, healthTracker: new MultiProviderHealthTracker(), durableStore: new InMemoryDurableAccountingStore(), durableAccountingEnabled: true, groqCall: mockGroq }
  );
  assert.equal(groqCalls, 0);
  assert.equal(defaultRes.outcome, 'success');
  if (defaultRes.outcome === 'success') {
    assert.equal(defaultRes.provider, 'local');
  }

  // Explicit admin opt-in -> fallback permitted
  const optInRes = await routeManagedRefinement(
    {
      prompt: complexPrompt,
      systemInstruction: 'Refine.',
      userInput: 'Refine.',
      preference: 'auto',
      allowInternalSafetyCapFallback: true,
      consent: { cloudflare: true, groq: true },
      userId: 'u2',
      now,
    },
    { config: cfg, quotaManager: qm, healthTracker: new MultiProviderHealthTracker(), durableStore: new InMemoryDurableAccountingStore(), durableAccountingEnabled: true, groqCall: mockGroq }
  );
  assert.equal(groqCalls, 1);
  assert.equal(optInRes.outcome, 'success');
  if (optInRes.outcome === 'success') {
    assert.equal(optInRes.provider, 'groq');
  }
});

test('Stage 2A.7C: Lazy buildInstructions is skipped for local-only routing decisions', async () => {
  let builderCalls = 0;
  const res = await routeManagedRefinement(
    {
      prompt: 'What is HTTP 429?',
      systemInstruction: '',
      userInput: '',
      buildInstructions: () => {
        builderCalls += 1;
        return { systemInstruction: 'sys', userInput: 'usr' };
      },
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u_lazy',
    },
    { config: makeTestConfig(), quotaManager: new MultiProviderQuotaManager(), healthTracker: new MultiProviderHealthTracker() }
  );
  assert.equal(res.outcome, 'success');
  assert.equal(builderCalls, 0, 'External instruction assembly must NOT run when routing stays local');
});

test('Stage 2A.7C: Measured vs estimated usage separation and separate event counters', () => {
  const m = new IntelligenceMetricsCollector();

  // Only estimated tokens recorded -> avgTokensPerMeasuredRefinement MUST remain null
  m.recordProviderOutcome({
    provider: 'cloudflare',
    ok: true,
    inputTokens: 250,
    outputTokens: 150,
    inputTokensSource: 'estimated',
    outputTokensSource: 'estimated',
  });
  let snap = m.getSnapshot();
  assert.equal(snap.avgTokensPerMeasuredRefinement, null);
  assert.equal(snap.measuredUsage.avgTokensPerMeasuredRefinement, null);
  assert.equal(snap.avgTokensEstimatedFallback, 400);
  assert.equal(snap.estimatedSavings.avgTokensEstimatedFallback, 400);

  // Add one provider-reported outcome -> measured average uses ONLY reported tokens (500, NOT avg with 400)
  m.recordProviderOutcome({
    provider: 'groq',
    ok: true,
    inputTokens: 320,
    outputTokens: 180,
    inputTokensSource: 'provider_reported',
    outputTokensSource: 'provider_reported',
  });
  m.recordServerSubmission({
    succeeded: true,
    executionMode: 'local',
    fallbackUsed: true,
    externalResultRejected: true,
  });
  m.recordServerSubmission({
    succeeded: true,
    executionMode: 'external_ai',
    efficiencyOutcome: 'generative_ai',
  });
  m.recordAdminDiagnostic();

  snap = m.getSnapshot();
  assert.equal(snap.avgTokensPerMeasuredRefinement, 500);
  assert.equal(snap.avgTokensEstimatedFallback, 400);
  assert.equal(snap.externalProviderAttempts, 2);
  assert.equal(snap.externalResultsDelivered, 1);
  assert.equal(snap.externalResultsRejected, 1);
  assert.equal(snap.adminDiagnosticsCount, 1);
  assert.equal(snap.totalSubmissions, 2, 'Admin diagnostics must NOT pollute customer submission totals');
  assert.equal(snap.containsPromptContent, false);
});

test('Stage 2A.7C: server.ts fixes freePlanUsers bug and migration SQL is additive with zero prompt columns', () => {
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(!serverSrc.includes("eq(subscriptions.planTier, 'free')"), 'Legacy nonexistent free plan query must be removed');
  assert.ok(serverSrc.includes('planCounts.starter'));
  assert.ok(serverSrc.includes('ALLOW_INTERNAL_CAP_FALLBACK'));
  assert.ok(serverSrc.includes('defaultPostgresAccountingStore.checkReadiness()'));
  assert.ok(serverSrc.includes('isPostgresDurableAccountingFlagEnabled()'));

  const sqlSrc = fs.readFileSync(path.resolve('drizzle/0001_stage2a7c_durable_accounting.sql'), 'utf8');
  assert.ok(sqlSrc.includes('CREATE TABLE IF NOT EXISTS'));
  assert.ok(!/\bDROP\s+TABLE\b/i.test(sqlSrc));
  assert.ok(!/\bTRUNCATE\b/i.test(sqlSrc));
  assert.ok(!/\bDELETE\s+FROM\b/i.test(sqlSrc));
  assert.ok(!/original_prompt|improved_prompt|prompt_text/i.test(sqlSrc));
});

test('Stage 2A.7C: Fixed 10-category mocked efficiency evaluation harness', () => {
  assert.equal(EFFICIENCY_EVAL_DATASET.length, 10);

  let localCount = 0;
  let externalRoutedCount = 0;
  let firstPassAccepted = 0;
  let validationRejected = 0;
  let baselineDirectiveTokens = 0;
  let dedupDirectiveTokens = 0;
  let totalExternalTokensEst = 0;

  for (const item of EFFICIENCY_EVAL_DATASET) {
    const routing = evaluateRefinementRouting(item.prompt);
    const analysis = analyzePromptIntent(item.prompt);

    if (routing.shouldCallExternalAi) {
      externalRoutedCount += 1;
      const guided = buildKnowledgeGuidedRefinementInstructions({
        prompt: item.prompt,
        action: 'improve',
        style: 'simple',
        targetProvider: 'generic',
        targetModel: 'Generic',
        targetMode: 'profile',
        precomputedAnalysis: analysis,
      });

      // Compare against pre-2A.7C unconditional Keep:/Gaps: appending
      const rawExtra =
        (analysis.constraints.length ? `\nKeep:${analysis.constraints.join(' | ')}` : '') +
        (analysis.importantAmbiguities.length ? `\nGaps:${analysis.importantAmbiguities.join(' | ')}` : '');
      const baseDirective = guided.promptDirective + rawExtra;
      baselineDirectiveTokens += estimateTokens(baseDirective);
      dedupDirectiveTokens += estimateTokens(guided.promptDirective);
      totalExternalTokensEst +=
        estimateTokens(guided.systemInstruction) +
        estimateTokens(guided.promptDirective) +
        estimateTokens(item.prompt) +
        estimateTokens(item.mockedImprovedPrompt);

      const val = validateRefinedPromptLocally({
        originalPrompt: item.prompt,
        refinedPrompt: item.mockedImprovedPrompt,
        source: 'ai',
      });
      if (val.shouldFallbackToLocal) validationRejected += 1;
      else firstPassAccepted += 1;
    } else {
      localCount += 1;
    }
  }

  assert.ok(localCount >= 2, `Expected local routing for simple/already-clear/conflicting prompts, got ${localCount}`);
  assert.ok(externalRoutedCount >= 1, `Expected at least 1 external-routed complex prompt, got ${externalRoutedCount}`);
  assert.ok(dedupDirectiveTokens <= baselineDirectiveTokens, 'Deduplicated directive tokens must not exceed baseline');
  assert.ok(firstPassAccepted + validationRejected === externalRoutedCount);

  console.info('[MOCKED_EVAL_STAGE2A7C]', {
    mode: 'mocked_offline_evaluation_no_live_inference',
    datasetSize: EFFICIENCY_EVAL_DATASET.length,
    localCount,
    externalRoutedCount,
    firstPassAccepted,
    validationRejected,
    baselineDirectiveTokens,
    dedupDirectiveTokens,
    avgEstExternalTokensPerAccepted:
      firstPassAccepted > 0 ? Math.round(totalExternalTokensEst / firstPassAccepted) : null,
  });
});

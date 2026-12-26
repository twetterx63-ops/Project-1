import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  InMemoryDurableAccountingStore,
  REQUIRED_ACCOUNTING_COLUMN_SPECS,
  REQUIRED_ACCOUNTING_CONSTRAINT_SPECS,
  REQUIRED_ACCOUNTING_INDEX_SPECS,
  REQUIRED_SERIAL_TABLES,
  STAGE2A7F_SCHEMA_VERSION,
  getUtcDayKey,
} from '../src/server/ai/durableAccounting.ts';
import { BiviaAdapter } from '../src/server/ai/biviaAdapter.ts';
import { type BiviaConfig } from '../src/server/ai/biviaConfig.ts';
import { BiviaMetricsCollector } from '../src/server/ai/biviaMetrics.ts';
import { routeManagedRefinement } from '../src/server/ai/providerRouter.ts';
import { MultiProviderHealthTracker } from '../src/server/ai/providerHealth.ts';
import { MultiProviderQuotaManager } from '../src/server/ai/quotaManager.ts';
import type { MultiProviderRegistryConfig } from '../src/server/ai/providerRegistry.ts';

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
    totalAllocationTokens: 5000,
    allocationExpiresAtIso: '2027-12-31T00:00:00.000Z',
    allocationExpiresAtValid: true,
    allowedScope: 'admin_test',
    minConfidence: 0.7,
    allocationSource: 'project1_server_config',
    ...overrides,
  };
}

function makeSuccessResult(provider: 'cloudflare' | 'groq') {
  return {
    ok: true as const,
    provider,
    model: provider === 'cloudflare' ? '@cf/google/gemma-4-26b-a4b-it' : 'openai/gpt-oss-120b',
    data: {
      improvedPrompt: VALID_REFINED_PROMPT,
      explanation: 'Structured constraints and matrix.',
      keyChanges: ['Added matrix deliverable'],
      targetedAspects: ['Structure'],
    },
    inputTokens: 190,
    outputTokens: 145,
    inputTokensSource: 'provider_reported' as const,
    outputTokensSource: 'provider_reported' as const,
    finishReason: 'stop',
    durationMs: 28,
    estimatedNeurons: provider === 'cloudflare' ? 14 : null,
  };
}

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(relPath), 'utf8');
}

// ---------------------------------------------------------------------------
// 1. Pre-dispatch cancellation, consent revocation & eligibility gate
// ---------------------------------------------------------------------------
test('Stage 2A.7H: providerRouter cancels/releases before send with zero outbound HTTP calls', async () => {
  const scenarios = [
    {
      name: 'cancelled_after_reserve',
      makeHooks: (state: { reserved: boolean }) => ({
        isCancelled: () => state.reserved,
      }),
      expectedOutcome: 'blocked' as const,
      expectedReleaseKind: 'cancelled',
    },
    {
      name: 'consent_revoked_after_reserve',
      makeHooks: (state: { reserved: boolean }) => ({
        recheckConsent: () => !state.reserved,
      }),
      expectedOutcome: 'blocked' as const, // fail-closed when consent revoked mid-flight
      expectedReleaseKind: 'consent_revoked',
    },
    {
      name: 'ineligible_after_reserve',
      makeHooks: (state: { reserved: boolean }) => ({
        recheckEligible: () => !state.reserved,
      }),
      expectedOutcome: 'success' as const, // falls back to local refinement in auto mode
      expectedReleaseKind: 'ineligible_before_send',
    },
  ];

  for (const sc of scenarios) {
    const store = new InMemoryDurableAccountingStore();
    store.simulateReady = true;
    const state = { reserved: false };
    const origReserve = store.reserveCall.bind(store);
    const settledOutcomes: Array<{ requestId: string; outcome: string; outcomeKind?: string }> = [];
    const origSettle = store.settleCall.bind(store);

    store.reserveCall = async (input) => {
      const r = await origReserve(input);
      if (r.ok) state.reserved = true;
      return r;
    };
    store.settleCall = async (input) => {
      settledOutcomes.push({
        requestId: input.requestId,
        outcome: input.outcome,
        outcomeKind: input.outcomeKind,
      });
      return origSettle(input);
    };

    let cfCalls = 0;
    let groqCalls = 0;
    let allowanceReleased = 0;

    const res = await routeManagedRefinement(
      {
        prompt: COMPLEX_PROMPT,
        systemInstruction: '',
        userInput: '',
        logicalRequestId: `pre_gate_${sc.name}`,
        preference: 'auto',
        consent: { cloudflare: true, groq: true },
        userId: 'u_pre_gate',
        targetProfileId: 'auto',
        strategyOverride: 'improve',
        checkAndReserveUserAllowance: async () => ({ ok: true as const, reserveHandle: 'hold_1' }),
        releaseUserAllowance: async () => {
          allowanceReleased += 1;
        },
        ...sc.makeHooks(state),
      },
      {
        config: makeTestConfig(),
        healthTracker: new MultiProviderHealthTracker(),
        quotaManager: new MultiProviderQuotaManager(),
        durableStore: store,
        durableAccountingEnabled: true,
        cloudflareCall: async () => {
          cfCalls += 1;
          return makeSuccessResult('cloudflare');
        },
        groqCall: async () => {
          groqCalls += 1;
          return makeSuccessResult('groq');
        },
      }
    );

    assert.equal(cfCalls, 0, `${sc.name}: Cloudflare MUST NOT receive outbound HTTP`);
    assert.equal(groqCalls, 0, `${sc.name}: Groq MUST NOT receive outbound HTTP`);
    assert.equal(res.outcome, sc.expectedOutcome, `${sc.name}: unexpected outcome`);
    if (res.outcome === 'success') {
      assert.equal(res.provider, 'local', `${sc.name}: auto mode must fall back cleanly to local`);
    }
    assert.ok(allowanceReleased >= 1, `${sc.name}: customer allowance hold MUST be released`);
    assert.ok(settledOutcomes.length >= 1, `${sc.name}: durable reservation must be settled`);
    for (const s of settledOutcomes) {
      assert.equal(s.outcome, 'released_before_send', `${sc.name}: must settle as released_before_send`);
    }
    assert.equal(settledOutcomes[0].outcomeKind, sc.expectedReleaseKind, `${sc.name}: wrong release kind`);

    const dayKey = getUtcDayKey(new Date());
    const cfDay = await store.getProviderDayUsage(dayKey, 'cloudflare');
    assert.equal(cfDay?.attemptedRequests ?? 0, 0, `${sc.name}: never-dispatched call must NOT count as attempted`);
    assert.equal(cfDay?.reservedRequests ?? 0, 0, `${sc.name}: reserved count must return to 0`);
  }
});

test('Stage 2A.7H: BiviaAdapter releases before send on cancel/consent/eligibility revocation with zero HTTP calls', async () => {
  const cases = [
    { name: 'cancel', make: (flag: { reserved: boolean }) => ({ isCancelled: () => flag.reserved }), reason: 'durable_accounting_unavailable' },
    { name: 'consent_revoked', make: (flag: { reserved: boolean }) => ({ recheckConsent: () => !flag.reserved }), reason: 'missing_bivia_consent' },
    { name: 'ineligible', make: (flag: { reserved: boolean }) => ({ recheckEligible: () => !flag.reserved }), reason: 'durable_accounting_unavailable' },
  ];

  for (const c of cases) {
    const store = new InMemoryDurableAccountingStore();
    store.simulateReady = true;
    const flag = { reserved: false };
    const origReserve = store.reserveCall.bind(store);
    const settles: string[] = [];
    const origSettle = store.settleCall.bind(store);

    store.reserveCall = async (input) => {
      const r = await origReserve(input);
      if (r.ok) flag.reserved = true;
      return r;
    };
    store.settleCall = async (input) => {
      settles.push(input.outcome);
      return origSettle(input);
    };

    let httpCalls = 0;
    const adapter = new BiviaAdapter({
      durableStore: store,
      durableAccountingEnabled: true,
      metrics: new BiviaMetricsCollector(),
      config: makeBiviaConfig(),
      fetchImpl: async () => {
        httpCalls += 1;
        throw new Error('Outbound HTTP must never be called');
      },
    });

    const res = await adapter.decideBoolean(
      { state: 'Test prompt state', question: 'Needs AI?' },
      {
        isAdmin: true,
        explicitBiviaConsent: true,
        isCustomerTraffic: false,
        attemptId: `bivia_pre_${c.name}`,
        ...c.make(flag),
      }
    );

    assert.equal(httpCalls, 0, `${c.name}: BIVIA fetch MUST NOT execute`);
    assert.equal(res.ok, false);
    assert.equal(res.status, 'blocked_guardrail');
    assert.equal(res.guardrailReason, c.reason);
    assert.equal(res.billableTokensEffective, 0);
    assert.deepEqual(settles, ['released_before_send']);

    const dayKey = getUtcDayKey(new Date());
    const biviaDay = await store.getProviderDayUsage(dayKey, 'bivia');
    assert.equal(biviaDay?.attemptedRequests ?? 0, 0, `${c.name}: never-dispatched BIVIA must not increment attemptedRequests`);
    assert.equal(biviaDay?.reservedRequests ?? 0, 0, `${c.name}: reservedRequests must return to 0`);
    assert.equal(biviaDay?.billableTokensEffective ?? 0, 0, `${c.name}: 0 billable tokens consumed`);
  }
});

test('Stage 2A.7H: released_before_send is distinct from settled_failed (dispatched/uncertain)', async () => {
  const store = new InMemoryDurableAccountingStore();
  store.simulateReady = true;
  const now = new Date('2026-12-25T12:00:00.000Z');
  const dayKey = getUtcDayKey(now);

  // 1. Reserve and release before send
  const r1 = await store.reserveCall({
    requestId: 'dist_rel_1',
    logicalRequestId: 'dist_log_1',
    provider: 'cloudflare',
    model: '@cf/google/gemma-4-26b-a4b-it',
    dayKey,
    reservedUnits: 50,
    estimatedInputTokens: 200,
    dailyRequestCap: 10,
    dailyUnitCap: 8000,
    now,
  });
  assert.equal(r1.ok, true);
  const s1 = await store.settleCall({
    requestId: 'dist_rel_1',
    outcome: 'released_before_send',
    settledUnits: 0,
    outcomeKind: 'cancelled',
    failureCategory: 'cancelled',
    now,
  });
  assert.equal(s1.ok, true);

  const afterRel = await store.getProviderDayUsage(dayKey, 'cloudflare');
  assert.equal(afterRel?.attemptedRequests, 0, 'released_before_send must NOT increment attemptedRequests');
  assert.equal(afterRel?.failedRequests, 0, 'released_before_send must NOT increment failedRequests');
  assert.equal(afterRel?.reservedRequests, 0);

  // 2. Reserve and settle as failed after outbound dispatch started
  const r2 = await store.reserveCall({
    requestId: 'dist_fail_2',
    logicalRequestId: 'dist_log_2',
    provider: 'cloudflare',
    model: '@cf/google/gemma-4-26b-a4b-it',
    dayKey,
    reservedUnits: 50,
    estimatedInputTokens: 200,
    dailyRequestCap: 10,
    dailyUnitCap: 8000,
    now,
  });
  assert.equal(r2.ok, true);
  const s2 = await store.settleCall({
    requestId: 'dist_fail_2',
    outcome: 'settled_failed',
    settledUnits: 10,
    outcomeKind: 'timeout',
    failureCategory: 'timeout',
    now,
  });
  assert.equal(s2.ok, true);

  const afterFail = await store.getProviderDayUsage(dayKey, 'cloudflare');
  assert.equal(afterFail?.attemptedRequests, 1, 'settled_failed MUST increment attemptedRequests');
  assert.equal(afterFail?.failedRequests, 1, 'settled_failed MUST increment failedRequests');
  assert.equal(afterFail?.reservedRequests, 0);
  assert.equal(store.getReservation('dist_rel_1')?.status, 'released_before_send');
  assert.equal(store.getReservation('dist_fail_2')?.status, 'settled_failed');
});

// ---------------------------------------------------------------------------
// 2. Global canonical lock order & schema readiness static checks
// ---------------------------------------------------------------------------
test('Stage 2A.7H: global canonical lock order (hold -> user period -> daily) enforced across durableAccounting and queries', () => {
  const durableSrc = readSrc('src/server/ai/durableAccounting.ts');
  const queriesSrc = readSrc('src/db/queries.ts');

  // Check reserveCustomerAllowanceHold: user period row BEFORE managed_ai_daily_usage
  const reserveHoldStart = durableSrc.indexOf('async reserveCustomerAllowanceHold(');
  const reserveHoldEnd = durableSrc.indexOf('async settleCustomerAllowanceHold(');
  assert.ok(reserveHoldStart > 0 && reserveHoldEnd > reserveHoldStart);
  const reserveHoldBody = durableSrc.slice(reserveHoldStart, reserveHoldEnd);
  const rhPeriodIdx = reserveHoldBody.indexOf('managedAiMonthlyUsage');
  const rhAdminIdx = reserveHoldBody.indexOf('adminDevAllowanceUsage');
  const rhDailyIdx = reserveHoldBody.indexOf('managedAiDailyUsage');
  assert.ok(rhPeriodIdx > 0 && rhAdminIdx > 0 && rhDailyIdx > 0);
  assert.ok(rhAdminIdx < rhDailyIdx, 'reserveCustomerAllowanceHold must lock admin_dev_allowance_usage BEFORE managed_ai_daily_usage');
  assert.ok(rhPeriodIdx < rhDailyIdx, 'reserveCustomerAllowanceHold must lock managed_ai_monthly_usage BEFORE managed_ai_daily_usage');

  // Check settleCustomerAllowanceHold: customer_allowance_holds FOR UPDATE -> period -> daily
  const settleHoldEnd = durableSrc.indexOf('async reserveCall(');
  const settleHoldBody = durableSrc.slice(reserveHoldEnd, settleHoldEnd);
  const shHoldIdx = settleHoldBody.indexOf("from(customerAllowanceHolds)");
  const shForUpdateIdx = settleHoldBody.indexOf(".for('update')", shHoldIdx);
  const shPeriodIdx = settleHoldBody.indexOf('managedAiMonthlyUsage');
  const shDailyIdx = settleHoldBody.indexOf('managedAiDailyUsage');
  assert.ok(shHoldIdx > 0 && shForUpdateIdx > shHoldIdx, 'settleCustomerAllowanceHold must lock customer_allowance_holds FOR UPDATE');
  assert.ok(shForUpdateIdx < shPeriodIdx && shPeriodIdx < shDailyIdx, 'settleCustomerAllowanceHold must follow hold -> period -> daily order');

  // Check reclaimStaleWithAllowance sorts stale holds deterministically before releasing period -> daily
  const reclaimStart = durableSrc.indexOf('async reclaimStaleWithAllowance(');
  const reclaimEnd = durableSrc.indexOf('async getProviderDayUsage(');
  const reclaimBody = durableSrc.slice(reclaimStart, reclaimEnd);
  assert.ok(reclaimBody.includes('[...staleHolds].sort('), 'reclaimStaleWithAllowance must sort stale holds deterministically');
  const recPeriodIdx = reclaimBody.indexOf('managedAiMonthlyUsage');
  const recDailyIdx = reclaimBody.indexOf('managedAiDailyUsage');
  assert.ok(recPeriodIdx > 0 && recDailyIdx > recPeriodIdx, 'reclaimStaleWithAllowance must release period BEFORE daily');

  // Check src/db/queries.ts reserveManagedAiSlot: monthly BEFORE daily
  const qResStart = queriesSrc.indexOf('export async function reserveManagedAiSlot(');
  const qCommitStart = queriesSrc.indexOf('export async function commitManagedAiSlot(');
  assert.ok(qResStart > 0 && qCommitStart > qResStart);
  const qResBody = queriesSrc.slice(qResStart, qCommitStart);
  const qMonthlyIdx = qResBody.indexOf('managedAiMonthlyUsage');
  const qDailyIdx = qResBody.indexOf('managedAiDailyUsage');
  assert.ok(qMonthlyIdx > 0 && qDailyIdx > 0 && qMonthlyIdx < qDailyIdx, 'reserveManagedAiSlot must lock monthly BEFORE daily');
});

test('Stage 2A.7H: strengthened schema readiness specs verify types, constraints, indexes, and sequences', () => {
  assert.ok(REQUIRED_ACCOUNTING_COLUMN_SPECS.length >= 15);
  assert.ok(REQUIRED_ACCOUNTING_CONSTRAINT_SPECS.length >= 15);
  assert.ok(REQUIRED_ACCOUNTING_INDEX_SPECS.length >= 10);
  assert.ok(REQUIRED_SERIAL_TABLES.length >= 8);
  assert.equal(STAGE2A7F_SCHEMA_VERSION, '20261225_0003_stage2a7f_constraints_and_holds');

  const durableSrc = readSrc('src/server/ai/durableAccounting.ts');
  assert.ok(durableSrc.includes("table_type = 'BASE TABLE'"), 'checkReadiness must require BASE TABLE');
  assert.ok(durableSrc.includes('convalidated'), 'checkReadiness must verify constraint convalidated = true');
  assert.ok(durableSrc.includes('pg_get_constraintdef'), 'checkReadiness must inspect constraint definition');
  assert.ok(durableSrc.includes('indisvalid'), 'checkReadiness must verify index indisvalid');
  assert.ok(durableSrc.includes('indisready'), 'checkReadiness must verify index indisready');
  assert.ok(durableSrc.includes('pg_get_indexdef'), 'checkReadiness must inspect index definition');
  assert.ok(durableSrc.includes('pg_get_serial_sequence'), 'checkReadiness must verify serial sequence privileges');
  assert.ok(durableSrc.includes('invalidateReadiness()'), 'checkReadiness must invalidate cache immediately on DB error');
});

// ---------------------------------------------------------------------------
// 3. Customer UX polish & Admin authoritative dispatch status
// ---------------------------------------------------------------------------
test('Stage 2A.7H: customer UX polish, search accessibility, empty states, and branding defaults', () => {
  const home = readSrc('src/components/pages/HomePage.tsx');
  assert.ok(home.includes('AI-assisted refinements'), 'HomePage must frame allowance as AI-assisted refinements');
  assert.ok(home.includes('Local refinement remains available'), 'HomePage must reassure local refinement remains available');
  assert.ok(home.includes('<details'), 'HomePage must tuck reset dates and technical details into expandable <details>');

  const hub = readSrc('src/components/pages/PersonalAiHubPage.tsx');
  assert.ok(hub.includes('monthly AI-assisted refinements allowance'));

  const providerStatus = readSrc('src/utils/providerStatus.ts');
  assert.ok(providerStatus.includes('AI-assisted refinements exhausted'));

  const sidebar = readSrc('src/components/layout/Sidebar.tsx');
  assert.ok(sidebar.includes('Prompt History'), 'Sidebar must use consistent Prompt History label');
  assert.ok(sidebar.includes('recentChats') && sidebar.includes('.length > 0'), 'Sidebar must hide empty Recent Chats section');

  const app = readSrc('src/App.tsx');
  assert.ok(app.includes('aria-label="Search workspace pages and tools"'), 'Search input needs explicit accessible label');
  assert.ok(app.includes('ArrowDown') && app.includes('ArrowUp') && app.includes('Escape'), 'Search needs keyboard nav + Escape');
  assert.ok(app.includes('lastFocusedBeforeSearchRef'), 'Search must restore focus on close');

  const usagePage = readSrc('src/components/pages/UsageIntelligencePage.tsx');
  assert.ok(usagePage.includes('AI-assisted refinements'));
  assert.ok(usagePage.toLowerCase().includes('measured') && usagePage.toLowerCase().includes('estimated') && usagePage.toLowerCase().includes('unavailable'));

  const queries = readSrc('src/db/queries.ts');
  assert.ok(queries.includes("name: 'Project 1'"), "Default new workspace name must be 'Project 1'");
});

test('Stage 2A.7H: Admin Console and API Management prioritize authoritative dispatch status', () => {
  const server = readSrc('server.ts');
  assert.ok(server.includes('const evaluateDispatchStatus = ('), 'server.ts must compute authoritative dispatch status');
  assert.ok(server.includes("'Dispatch eligible'") && server.includes("'Dispatch blocked'"));

  const adminApi = readSrc('src/components/settings/AdminApiManagementSection.tsx');
  assert.ok(adminApi.includes('dispatchStatus'), 'AdminApiManagementSection must render dispatchStatus');
  assert.ok(adminApi.includes('decidingReason'), 'AdminApiManagementSection must display decidingReason first');

  const adminConsole = readSrc('src/components/pages/AdminConsolePage.tsx');
  assert.ok(
    adminConsole.includes('Dispatch eligible') &&
      adminConsole.includes('Dispatch blocked') &&
      adminConsole.includes('Deciding reason:'),
    'AdminConsolePage System Health must show authoritative dispatch status'
  );
});

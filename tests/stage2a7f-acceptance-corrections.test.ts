import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  InMemoryDurableAccountingStore,
  REQUIRED_ACCOUNTING_CONSTRAINTS,
  REQUIRED_ACCOUNTING_INDEXES,
  REQUIRED_ACCOUNTING_TABLES,
  STAGE2A7F_SCHEMA_VERSION,
  buildRequestFingerprint,
  getUtcDayKey,
  getUtcPeriodKey,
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

// ---------------------------------------------------------------------------
// 1. Mandatory external dispatch gate (DURABLE_ACCOUNTING_ENABLED=false)
// ---------------------------------------------------------------------------
test('Stage 2A.7F: DURABLE_ACCOUNTING_ENABLED=false blocks managed generation even when tables exist', async () => {
  const store = new InMemoryDurableAccountingStore();
  store.simulateReady = true;
  store.simulateFlagDisabled = true; // Tables exist, flag is OFF

  let cfCalls = 0;
  let groqCalls = 0;

  for (const preference of ['auto', 'ai_only'] as const) {
    const res = await routeManagedRefinement(
      {
        prompt: COMPLEX_PROMPT,
        systemInstruction: '',
        userInput: '',
        logicalRequestId: `flag_off_${preference}`,
        preference,
        consent: { cloudflare: true, groq: true },
        userId: 'u_gate',
        targetProfileId: 'auto',
        strategyOverride: 'improve',
      },
      {
        config: makeTestConfig(),
        healthTracker: new MultiProviderHealthTracker(),
        quotaManager: new MultiProviderQuotaManager(),
        durableStore: store,
        // Even if a caller omits durableAccountingEnabled or passes false, dispatch must be blocked
        durableAccountingEnabled: false,
        requireDurableAccounting: false,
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

    assert.equal(cfCalls, 0, `${preference}: Cloudflare must NEVER be called when flag is false`);
    assert.equal(groqCalls, 0, `${preference}: Groq must NEVER be called when flag is false`);
    if (preference === 'auto') {
      assert.equal(res.outcome, 'success');
      assert.equal(res.provider, 'local', 'auto mode must preserve local refinement');
    } else {
      assert.equal(res.outcome, 'error', 'ai_only mode must fail closed');
    }
  }

  // Also verify caller-supplied durableAccountingEnabled=true CANNOT bypass store readiness reporting flag disabled
  const bypassAttempt = await routeManagedRefinement(
    {
      prompt: COMPLEX_PROMPT,
      systemInstruction: '',
      userInput: '',
      logicalRequestId: 'flag_off_spoof',
      preference: 'ai_only',
      consent: { cloudflare: true, groq: true },
      userId: 'u_gate',
      targetProfileId: 'auto',
      strategyOverride: 'improve',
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
  assert.equal(cfCalls, 0);
  assert.equal(groqCalls, 0);
  assert.equal(bypassAttempt.outcome, 'error');
});

test('Stage 2A.7F: DURABLE_ACCOUNTING_ENABLED=false or missing store unconditionally blocks BIVIA', async () => {
  let httpCalls = 0;
  const fetchImpl = async () => {
    httpCalls += 1;
    return new Response(
      JSON.stringify({
        type: 'boolean',
        status: 'answered',
        value: true,
        probability: 0.95,
        model: 'bivia-decision-v1',
        usage: { input_tokens: 120, billable_tokens: 1000, output_tokens: 0 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  // Case A: store exists and tables ready, flag disabled
  const store = new InMemoryDurableAccountingStore();
  store.simulateReady = true;
  store.simulateFlagDisabled = true;
  const adapterFlagOff = new BiviaAdapter({
    durableStore: store,
    durableAccountingEnabled: false,
    metrics: new BiviaMetricsCollector(),
    config: makeBiviaConfig(),
    fetchImpl,
  });
  const resA = await adapterFlagOff.decideBoolean(
    { state: 'Complex prompt', question: 'Needs AI?' },
    {
      isAdmin: true,
      explicitBiviaConsent: true,
      isCustomerTraffic: false,
      persistentAccountingReady: true, // Spoofed caller flag must NOT bypass gate
      requireDurablePostgres: false,
      attemptId: 'bivia_flag_off',
    }
  );
  assert.equal(resA.ok, false);
  assert.equal(httpCalls, 0);

  // Case B: no store attached
  const adapterNoStore = new BiviaAdapter({
    durableAccountingEnabled: true,
    metrics: new BiviaMetricsCollector(),
    config: makeBiviaConfig(),
    fetchImpl,
  });
  const resB = await adapterNoStore.decideBoolean(
    { state: 'Complex prompt', question: 'Needs AI?' },
    {
      isAdmin: true,
      explicitBiviaConsent: true,
      isCustomerTraffic: false,
      persistentAccountingReady: true,
      requireDurablePostgres: false,
      attemptId: 'bivia_no_store',
    }
  );
  assert.equal(resB.ok, false);
  assert.equal(httpCalls, 0);
});

// ---------------------------------------------------------------------------
// 2. Strict Cloudflare-to-Groq fallback (no Groq-only consent shortcut)
// ---------------------------------------------------------------------------
test('Stage 2A.7F: Groq-only consent without confirmed Cloudflare exhaustion NEVER calls Groq', async () => {
  for (const preference of ['auto', 'ai_only'] as const) {
    let cfCalls = 0;
    let groqCalls = 0;
    const res = await routeManagedRefinement(
      {
        prompt: COMPLEX_PROMPT,
        systemInstruction: '',
        userInput: '',
        logicalRequestId: `groq_only_${preference}`,
        preference,
        consent: { cloudflare: false, groq: true },
        userId: 'u_no_shortcut',
        targetProfileId: 'auto',
        strategyOverride: 'improve',
      },
      {
        config: makeTestConfig(),
        healthTracker: new MultiProviderHealthTracker(),
        quotaManager: new MultiProviderQuotaManager(),
        durableStore: new InMemoryDurableAccountingStore(),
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

    assert.equal(cfCalls, 0, `${preference}: Cloudflare must not be called without Cloudflare consent`);
    assert.equal(groqCalls, 0, `${preference}: Groq must NEVER be reachable via Groq-only consent shortcut`);
    if (preference === 'auto') {
      assert.equal(res.outcome, 'success');
      assert.equal(res.provider, 'local');
    } else {
      assert.equal(res.outcome, 'error');
    }
  }
});

// ---------------------------------------------------------------------------
// 3. Canonical SHA-256 fingerprint & server.ts logical replay order checks
// ---------------------------------------------------------------------------
test('Stage 2A.7F: Canonical request fingerprint covers refinementProvider and refinementModel', () => {
  const base = {
    mode: 'managed',
    preference: 'auto',
    action: 'improve',
    style: 'structured',
    targetProvider: 'auto',
    targetModel: 'general',
    refinementProvider: 'cloudflare',
    refinementModel: '@cf/google/gemma-4-26b-a4b-it',
    prompt: COMPLEX_PROMPT,
  };
  const fpBase = buildRequestFingerprint(base);
  const fpDiffProvider = buildRequestFingerprint({ ...base, refinementProvider: 'groq' });
  const fpDiffModel = buildRequestFingerprint({ ...base, refinementModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' });
  const fpDiffPref = buildRequestFingerprint({ ...base, preference: 'ai_only' });
  const fpDiffStyle = buildRequestFingerprint({ ...base, style: 'concise' });
  const fpDiffAction = buildRequestFingerprint({ ...base, action: 'rewrite' });

  assert.equal(fpBase.length, 64);
  assert.equal(fpBase.includes('webhook'), false);
  assert.notEqual(fpBase, fpDiffProvider);
  assert.notEqual(fpBase, fpDiffModel);
  assert.notEqual(fpBase, fpDiffPref);
  assert.notEqual(fpBase, fpDiffStyle);
  assert.notEqual(fpBase, fpDiffAction);
});

test('Stage 2A.7F: server.ts enforces missing_idempotency_key, claim-before-replay, and completed_result_unavailable', () => {
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSrc.includes("code: 'missing_idempotency_key'"), 'Managed requests must require idempotencyKey');
  assert.ok(serverSrc.includes("code: 'completed_result_unavailable'"), 'Unreplayable completed requests must return 409');
  assert.ok(serverSrc.includes('completedResultUnavailable: true'), 'Must set explicit unreplayable flag');
  assert.ok(serverSrc.includes('reserveCustomerAllowanceHold'), 'Must use atomic customer allowance hold table');
  assert.ok(serverSrc.includes('settleCustomerAllowanceHold'), 'Must settle customer allowance holds atomically');

  // Verify managed path checks claimLogicalRequest strictly BEFORE findPromptHistoryByIdempotencyKey replay
  const managedClaimIdx = serverSrc.indexOf('claimLogicalRequest({');
  const managedReplayIdx = serverSrc.indexOf(
    'findPromptHistoryByIdempotencyKey(',
    managedClaimIdx
  );
  assert.ok(managedClaimIdx > 0, 'claimLogicalRequest call must exist');
  assert.ok(managedReplayIdx > managedClaimIdx, 'History replay for managed mode must occur strictly after durable claim/fingerprint validation');
});

test('Stage 2A.7F: HomePage preserves stable idempotencyKey across failed retries', () => {
  const homeSrc = fs.readFileSync(path.resolve('src/components/pages/HomePage.tsx'), 'utf8');
  assert.ok(homeSrc.includes('pendingIdemRef'), 'HomePage must track pending idempotency key per request signature');
});

// ---------------------------------------------------------------------------
// 4. Atomic 1:1 customer_allowance_holds & original period/day ownership
// ---------------------------------------------------------------------------
test('Stage 2A.7F: Atomic customer_allowance_holds enforces 1:1 ownership, rollback safety, and UTC rollover', async () => {
  const store = new InMemoryDurableAccountingStore();
  const day1 = new Date('2026-12-31T23:55:00.000Z');
  const day2 = new Date('2027-01-01T00:05:00.000Z');
  const p1 = getUtcPeriodKey(day1);
  const d1 = getUtcDayKey(day1);
  const p2 = getUtcPeriodKey(day2);
  const d2 = getUtcDayKey(day2);

  // Claim logical request A on Dec 31
  await store.claimLogicalRequest({
    logicalRequestId: 'hold_req_a',
    workspaceId: 1,
    userId: 77,
    idempotencyKey: 'idem-hold-a',
    requestFingerprint: '1'.repeat(64),
    dayKey: d1,
    periodKey: p1,
    staleTtlMs: 1000,
    now: day1,
  });

  const holdA = await store.reserveCustomerAllowanceHold({
    logicalRequestId: 'hold_req_a',
    workspaceId: 1,
    userId: 77,
    periodKey: p1,
    dayKey: d1,
    isAdminDev: false,
    monthlyLimit: 2,
    dailyLimit: 2,
    staleTtlMs: 1000,
    now: day1,
  });
  assert.equal(holdA.ok, true);

  // Duplicate hold for the exact same logicalRequestId MUST be rejected
  const dupHold = await store.reserveCustomerAllowanceHold({
    logicalRequestId: 'hold_req_a',
    workspaceId: 1,
    userId: 77,
    periodKey: p1,
    dayKey: d1,
    isAdminDev: false,
    monthlyLimit: 2,
    dailyLimit: 2,
    now: day1,
  });
  assert.equal(dupHold.ok, false);
  if (!dupHold.ok) assert.equal(dupHold.reason, 'duplicate_hold');

  // Create hold B on Jan 1 (new period/day)
  await store.claimLogicalRequest({
    logicalRequestId: 'hold_req_b',
    workspaceId: 1,
    userId: 77,
    idempotencyKey: 'idem-hold-b',
    requestFingerprint: '2'.repeat(64),
    dayKey: d2,
    periodKey: p2,
    staleTtlMs: 60_000,
    now: day2,
  });
  const holdB = await store.reserveCustomerAllowanceHold({
    logicalRequestId: 'hold_req_b',
    workspaceId: 1,
    userId: 77,
    periodKey: p2,
    dayKey: d2,
    isAdminDev: false,
    monthlyLimit: 2,
    dailyLimit: 2,
    staleTtlMs: 60_000,
    now: day2,
  });
  assert.equal(holdB.ok, true);

  // Recovery runs on Jan 1: ONLY expired hold A (Dec 31) is reclaimed on its ORIGINAL period/day!
  const recovered = await store.reclaimStaleWithAllowance(day2);
  assert.equal(recovered.reclaimedAllowanceHolds, 1);
  assert.equal(store.getAllowanceHold('hold_req_a')?.status, 'expired_released');
  assert.equal(store.getAllowanceHold('hold_req_b')?.status, 'held', 'Active hold B must NEVER be released');

  const decCounters = store.getAllowanceCounters(77, p1, d1);
  assert.equal(decCounters.monthly.reserved, 0);
  assert.equal(decCounters.daily.reserved, 0);
  assert.equal(decCounters.monthly.used, 0);

  const janCounters = store.getAllowanceCounters(77, p2, d2);
  assert.equal(janCounters.monthly.reserved, 1);
  assert.equal(janCounters.daily.reserved, 1);

  // Duplicate settle/commit on hold B transitions once
  const [s1, s2] = await Promise.all([
    store.settleCustomerAllowanceHold({ logicalRequestId: 'hold_req_b', action: 'commit', now: day2 }),
    store.settleCustomerAllowanceHold({ logicalRequestId: 'hold_req_b', action: 'commit', now: day2 }),
  ]);
  assert.equal([s1.alreadySettled, s2.alreadySettled].filter(Boolean).length, 1);
  const janAfter = store.getAllowanceCounters(77, p2, d2);
  assert.equal(janAfter.monthly.reserved, 0);
  assert.equal(janAfter.monthly.used, 1);
  assert.equal(janAfter.daily.reserved, 0);
  assert.equal(janAfter.daily.used, 1);

  // Attempting to release an already-committed hold does NOT decrement anything
  const lateRelease = await store.settleCustomerAllowanceHold({
    logicalRequestId: 'hold_req_b',
    action: 'release',
    now: day2,
  });
  assert.equal(lateRelease.alreadySettled, true);
  assert.equal(store.getAllowanceCounters(77, p2, d2).monthly.used, 1);
});

// ---------------------------------------------------------------------------
// 5. Failed-attempt token hint provenance
// ---------------------------------------------------------------------------
test('Stage 2A.7F: Failed provider attempts preserve token hints with honest estimated provenance', async () => {
  const store = new InMemoryDurableAccountingStore();
  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_PROMPT,
      systemInstruction: '',
      userInput: '',
      logicalRequestId: 'hint_prov_1',
      preference: 'auto',
      consent: { cloudflare: true, groq: false },
      userId: 'u_hint',
      targetProfileId: 'auto',
      strategyOverride: 'improve',
    },
    {
      config: makeTestConfig(),
      healthTracker: new MultiProviderHealthTracker(),
      quotaManager: new MultiProviderQuotaManager(),
      durableStore: store,
      durableAccountingEnabled: true,
      cloudflareCall: async () => ({
        ok: false as const,
        provider: 'cloudflare' as const,
        model: '@cf/google/gemma-4-26b-a4b-it',
        errorKind: 'invalid_output' as const,
        statusCode: 200,
        message: 'Output JSON invalid',
        durationMs: 35,
        inputTokensHint: 210,
        outputTokensHint: 88,
      }),
      groqCall: async () => makeSuccessResult('groq'),
    }
  );
  assert.equal(res.outcome, 'success');
  assert.equal(res.provider, 'local');

  const att = store.getReservation('hint_prov_1:cloudflare');
  assert.ok(att, 'Reservation must exist');
  assert.equal(att.reportedInputTokens, 210);
  assert.equal(att.reportedOutputTokens, 88);
  assert.equal(att.reportedInputSource, 'estimated');
  assert.equal(att.reportedOutputSource, 'estimated');
});

// ---------------------------------------------------------------------------
// 6. Migration 0003 static parity verification
// ---------------------------------------------------------------------------
test('Stage 2A.7F: Migration 0003 is transactional, additive, schema-scoped, and declares all required constraints/indexes/tables', () => {
  const migrationPath = path.resolve('drizzle/0003_stage2a7f_constraints_and_holds.sql');
  assert.ok(fs.existsSync(migrationPath), '0003 migration SQL must exist');
  const sqlText = fs.readFileSync(migrationPath, 'utf8');
  const executableSql = sqlText.replace(/--.*$/gm, '');

  assert.ok(executableSql.includes('BEGIN;'), 'Must be transactional (BEGIN)');
  assert.ok(executableSql.includes('COMMIT;'), 'Must be transactional (COMMIT)');
  assert.ok(!/\bDROP\s+TABLE\b/i.test(executableSql), 'Additive migration must never DROP TABLE');
  assert.ok(!/\bTRUNCATE\b/i.test(executableSql), 'Additive migration must never TRUNCATE');
  assert.ok(executableSql.includes(STAGE2A7F_SCHEMA_VERSION), 'Must record Stage 2A.7F schema version marker');
  assert.ok(executableSql.includes('v_schema_oid'), 'pg_constraint checks must be scoped to current_schema()');

  for (const constraint of REQUIRED_ACCOUNTING_CONSTRAINTS) {
    assert.ok(executableSql.includes(constraint), `Migration 0003 must install constraint ${constraint}`);
  }
  for (const indexName of REQUIRED_ACCOUNTING_INDEXES) {
    assert.ok(executableSql.includes(indexName), `Migration 0003 must ensure index ${indexName}`);
  }
  assert.ok(REQUIRED_ACCOUNTING_TABLES.includes('customer_allowance_holds'));
  assert.ok(executableSql.includes('"customer_allowance_holds"'));
  assert.ok(executableSql.includes('"reported_input_source"'));
  assert.ok(executableSql.includes('"reported_output_source"'));
});

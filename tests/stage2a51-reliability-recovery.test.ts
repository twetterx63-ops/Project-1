// Stage 2A.5.1 Provider Reliability & Automatic Recovery Regression Suite
// ZERO live external AI calls. Uses deterministic mock adapters, fetch mocks,
// and explicit advancing clocks to verify recovery, attribution, output floors,
// telemetry allowlisting, and reservation accounting.

import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryDurableAccountingStore } from '../src/server/ai/durableAccounting.ts';

import {
  DEFAULT_CLOUDFLARE_MODEL,
  getMultiProviderConfig,
  type MultiProviderRegistryConfig,
} from '../src/server/ai/providerRegistry.ts';
import { MultiProviderHealthTracker } from '../src/server/ai/providerHealth.ts';
import { MultiProviderQuotaManager } from '../src/server/ai/quotaManager.ts';
import {
  computeAdaptiveMaxOutputTokens,
  routeManagedRefinement,
} from '../src/server/ai/providerRouter.ts';
import { refineWithCloudflare } from '../src/server/ai/providers/cloudflare.ts';
import type {
  ProviderCallResponse,
  SafeProviderTelemetryEvent,
} from '../src/server/ai/providerTypes.ts';
import {
  resolveProviderStatus,
  type MultiProviderStatusPayload,
} from '../src/utils/providerStatus.ts';
import { executePromptSubmission } from '../src/shared/intelligence/submissionRunner.ts';

const VALID_ACCOUNT_ID = 'fedcba9876543210fedcba9876543210';
const FAKE_CF_TOKEN = 'cf_secret_token_never_emit_abc123';
const FAKE_GROQ_KEY = 'gsk_secret_key_never_emit_xyz789';

function makeConfig(overrides?: {
  cfDailyNeuronCap?: number;
  cfDailyRequestCap?: number;
  cfMaxOutputTokens?: number;
  groqDailyCap?: number;
  fallbackEnabled?: boolean;
}): MultiProviderRegistryConfig {
  return getMultiProviderConfig({
    CLOUDFLARE_ENABLED: 'true',
    CLOUDFLARE_API_TOKEN: FAKE_CF_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: VALID_ACCOUNT_ID,
    CLOUDFLARE_MODEL: DEFAULT_CLOUDFLARE_MODEL,
    CLOUDFLARE_FREE_PLAN_CONFIRMED: 'true',
    CLOUDFLARE_DAILY_NEURON_CAP: String(overrides?.cfDailyNeuronCap ?? 8000),
    CLOUDFLARE_DAILY_REQUEST_CAP: String(overrides?.cfDailyRequestCap ?? 120),
    CLOUDFLARE_MAX_OUTPUT_TOKENS: String(overrides?.cfMaxOutputTokens ?? 700),
    GROQ_ENABLED: 'true',
    GROQ_API_KEY: FAKE_GROQ_KEY,
    GROQ_MODEL: 'openai/gpt-oss-120b',
    MANAGED_AI_GLOBAL_DAILY_REQUEST_CAP: String(overrides?.groqDailyCap ?? 80),
    MANAGED_AI_RPM_PER_USER: '10',
    ENABLE_MANAGED_PROVIDER_FALLBACK: String(overrides?.fallbackEnabled ?? true),
    MANAGED_AI_FREE_ONLY: 'true',
  });
}

function makeCfOk(
  improvedPrompt = 'Explain photosynthesis clearly to a 12-year-old using one everyday kitchen analogy.'
): ProviderCallResponse {
  return {
    ok: true,
    provider: 'cloudflare',
    model: DEFAULT_CLOUDFLARE_MODEL,
    data: {
      improvedPrompt,
      explanation: 'Clarified audience age and constrained the analogy count.',
      keyChanges: ['Specified audience', 'Limited to one analogy'],
      targetedAspects: ['Clarity', 'Scope'],
    },
    inputTokens: 190,
    outputTokens: 340,
    inputTokensSource: 'provider_reported',
    outputTokensSource: 'provider_reported',
    finishReason: 'stop',
    httpStatus: 200,
    estimatedNeurons: 10,
    durationMs: 120,
  };
}

function makeGroqOk(
  improvedPrompt = 'Explain photosynthesis simply for a 12-year-old with one everyday example.'
): ProviderCallResponse {
  return {
    ok: true,
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    data: {
      improvedPrompt,
      explanation: 'Kept language age-appropriate and added a single example.',
      keyChanges: ['Audience clarity'],
      targetedAspects: ['Clarity'],
    },
    inputTokens: 180,
    outputTokens: 210,
    inputTokensSource: 'provider_reported',
    outputTokensSource: 'provider_reported',
    finishReason: 'stop',
    httpStatus: 200,
    durationMs: 95,
  };
}

function makeStatusPayload(params?: {
  cfState?: MultiProviderStatusPayload['providers']['cloudflare']['health']['state'];
  groqState?: MultiProviderStatusPayload['providers']['groq']['health']['state'];
  cfCooldownUntilIso?: string | null;
  groqCooldownUntilIso?: string | null;
  fallbackEnabled?: boolean;
  monthlyUserRemaining?: number;
  globalDailyRemaining?: number;
}): MultiProviderStatusPayload {
  const cfState = params?.cfState ?? 'Available';
  const groqState = params?.groqState ?? 'Configured but unverified';
  return {
    summary: {
      freeOnly: true,
      fallbackEnabled: params?.fallbackEnabled ?? true,
      hierarchy: ['cloudflare', 'groq', 'local'] as const,
      cloudflare: {
        enabled: true,
        tokenConfigured: true,
        accountIdConfigured: true,
        accountIdFormatValid: true,
        model: DEFAULT_CLOUDFLARE_MODEL,
        modelAllowed: true,
        modelIssue: '',
        freePlanConfirmed: true,
        freePlanExplicitlyDenied: false,
        dailyNeuronCap: 8000,
        officialDailyFreeNeurons: 10000,
        inputNeuronsPerMillion: 5000,
        outputNeuronsPerMillion: 50000,
        dailyRequestCap: 120,
        rpm: 15,
        tpm: 20000,
        maxInputTokens: 2000,
        maxOutputTokens: 700,
        allowlist: [DEFAULT_CLOUDFLARE_MODEL],
      },
      groq: {
        enabled: true,
        keyConfigured: true,
        model: 'openai/gpt-oss-120b',
        dailyRequestCap: 80,
        rpm: 10,
        tpm: 12000,
        maxInputTokens: 2000,
        maxOutputTokens: 900,
        allowlist: ['openai/gpt-oss-120b'],
      },
      userLimits: {
        devMonthlyLimit: 20,
        perUserRpm: 3,
      },
    },
    providers: {
      cloudflare: {
        health: {
          provider: 'cloudflare',
          state: cfState,
          detail: `Cloudflare is ${cfState}.`,
          model: DEFAULT_CLOUDFLARE_MODEL,
          cooldownUntilIso: params?.cfCooldownUntilIso ?? null,
          lastErrorKind: cfState === 'Temporarily unavailable' ? 'timeout' : null,
          lastErrorSummary: cfState === 'Temporarily unavailable' ? 'Timed out.' : null,
          lastVerifiedAtIso: cfState === 'Available' ? new Date().toISOString() : null,
          resetAtIso: cfState === 'Daily quota exhausted' ? '2026-12-25T00:00:00.000Z' : null,
        },
        quota: {
          provider: 'cloudflare',
          dayKey: '2026-12-24',
          resetAt: '2026-12-25T00:00:00.000Z',
          requestsUsed: 1,
          requestsReserved: 0,
          unitsUsed: 10,
          unitsReserved: 0,
          unitLabel: 'neurons',
          inputTokensUsed: 190,
          outputTokensUsed: 340,
          dailyExhausted: cfState === 'Daily quota exhausted',
          dailyExhaustedReason: '',
        },
      },
      groq: {
        health: {
          provider: 'groq',
          state: groqState,
          detail: `Groq is ${groqState}.`,
          model: 'openai/gpt-oss-120b',
          cooldownUntilIso: params?.groqCooldownUntilIso ?? null,
          lastErrorKind: groqState === 'Temporarily unavailable' ? 'rate_limited' : null,
          lastErrorSummary: groqState === 'Temporarily unavailable' ? 'HTTP 429.' : null,
          lastVerifiedAtIso: groqState === 'Available' ? new Date().toISOString() : null,
          resetAtIso: groqState === 'Daily quota exhausted' ? '2026-12-25T00:00:00.000Z' : null,
        },
        quota: {
          provider: 'groq',
          dayKey: '2026-12-24',
          resetAt: '2026-12-25T00:00:00.000Z',
          requestsUsed: 0,
          requestsReserved: 0,
          unitsUsed: 0,
          unitsReserved: 0,
          unitLabel: 'requests',
          inputTokensUsed: 0,
          outputTokensUsed: 0,
          dailyExhausted: groqState === 'Daily quota exhausted',
          dailyExhaustedReason: '',
        },
      },
    },
    resetAtUtc: '2026-12-25T00:00:00.000Z',
    primaryProvider: 'cloudflare',
    secondaryProvider: 'groq',
    finalFallback: 'local',
    applicationLimits: {
      monthlyUserLimit: 20,
      monthlyUserRemaining: params?.monthlyUserRemaining ?? 4,
      monthlyResetAt: '2027-01-01T00:00:00.000Z',
      globalDailyCap: 80,
      globalDailyRemaining: params?.globalDailyRemaining ?? 70,
      globalDailyResetAt: '2026-12-25T00:00:00.000Z',
    },
  };
}

function makeMockJsonFetch(body: unknown, status = 200): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
}

test('1. Two consecutive Cloudflare successes stay healthy and never invoke Groq', async () => {
  const cfg = makeConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  let cfCalls = 0;
  let groqCalls = 0;
  const now1 = new Date('2026-12-24T10:00:00.000Z');
  const now2 = new Date('2026-12-24T10:00:08.000Z');

  for (const now of [now1, now2]) {
    const res = await routeManagedRefinement(
      {
        prompt: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
        systemInstruction: 'Refine the prompt.',
        userInput: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
        preference: 'auto',
        consent: { cloudflare: true, groq: true },
        userId: 'u1',
        now,
      },
      {
        config: cfg,
        durableStore: new InMemoryDurableAccountingStore(),
        durableAccountingEnabled: true,
        quotaManager: qm,
        healthTracker: ht,
        cloudflareCall: async () => {
          cfCalls++;
          return makeCfOk();
        },
        groqCall: async () => {
          groqCalls++;
          return makeGroqOk();
        },
      }
    );
    assert.equal(res.outcome, 'success');
    if (res.outcome === 'success') {
      assert.equal(res.provider, 'cloudflare');
      assert.equal(res.fallbackUsed, false);
    }
  }

  assert.equal(cfCalls, 2);
  assert.equal(groqCalls, 0);
  assert.equal(ht.getProviderHealth('cloudflare', cfg, qm, { now: now2 }).state, 'Available');
});

test('2. Cloudflare failure triggers cooldown and automatically recovers after expiry', async () => {
  const cfg = makeConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  const t0 = new Date('2026-12-24T10:00:00.000Z');

  ht.recordFailure('cloudflare', 'timeout', 'Cloudflare timed out.', { now: t0 });
  const during = ht.getProviderHealth('cloudflare', cfg, qm, { now: new Date(t0.getTime() + 10_000) });
  assert.equal(during.state, 'Temporarily unavailable');
  assert.ok(during.cooldownUntilIso);

  const afterExpiry = ht.getProviderHealth('cloudflare', cfg, qm, { now: new Date(t0.getTime() + 61_000) });
  assert.equal(afterExpiry.state, 'Configured but unverified');
  assert.equal(afterExpiry.cooldownUntilIso, null);

  // Subsequent Cloudflare call succeeds once cooldown expires
  const res = await routeManagedRefinement(
    {
      prompt: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      systemInstruction: 'Refine the prompt.',
      userInput: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      preference: 'auto',
      consent: { cloudflare: true, groq: false },
      userId: 'u1',
      now: new Date(t0.getTime() + 65_000),
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: qm,
      healthTracker: ht,
      cloudflareCall: async () => makeCfOk('Summarize seasonal solar panel maintenance for homeowners in 5 steps.'),
    }
  );
  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') assert.equal(res.provider, 'cloudflare');
});

test('3. Frontend status distinguishes all 6 states and never latches deprecated sessionRateLimited', () => {
  // Deprecated sessionRateLimited MUST be ignored in multi-provider mode
  const healthy = resolveProviderStatus({
    isLive: true,
    sessionRateLimited: true,
    managedAi: {
      status: 'ready',
      configuredModel: DEFAULT_CLOUDFLARE_MODEL,
      multiProvider: makeStatusPayload({ cfState: 'Available', groqState: 'Configured but unverified' }),
    },
  });
  assert.equal(healthy.canCallExternal, true);
  assert.equal(healthy.state, 'Provider available');
  assert.equal(healthy.statusKind, 'available');

  // 1) Internal monthly user allowance exhausted
  const monthly = resolveProviderStatus({
    isLive: true,
    managedAi: {
      status: 'ready',
      configuredModel: DEFAULT_CLOUDFLARE_MODEL,
      multiProvider: makeStatusPayload({ monthlyUserRemaining: 0 }),
    },
  });
  assert.equal(monthly.canCallExternal, false);
  assert.equal(monthly.statusKind, 'internal_monthly_exhausted');
  assert.equal(monthly.nextRefreshAtIso, null);

  // 2) Global application daily limit exhausted
  const daily = resolveProviderStatus({
    isLive: true,
    managedAi: {
      status: 'ready',
      configuredModel: DEFAULT_CLOUDFLARE_MODEL,
      multiProvider: makeStatusPayload({ globalDailyRemaining: 0 }),
    },
  });
  assert.equal(daily.canCallExternal, false);
  assert.equal(daily.statusKind, 'global_daily_exhausted');
  assert.equal(daily.nextRefreshAtIso, null);

  // 3) Cloudflare temporarily unavailable while Groq usable
  const futureCf = new Date(Date.now() + 45_000).toISOString();
  const cfTemp = resolveProviderStatus({
    isLive: true,
    managedAi: {
      status: 'ready',
      configuredModel: DEFAULT_CLOUDFLARE_MODEL,
      multiProvider: makeStatusPayload({
        cfState: 'Temporarily unavailable',
        cfCooldownUntilIso: futureCf,
        groqState: 'Available',
      }),
    },
  });
  assert.equal(cfTemp.canCallExternal, true);
  assert.equal(cfTemp.statusKind, 'cloudflare_temp_unavailable');
  assert.deepEqual(cfTemp.authorizedProviders, ['groq']);
  assert.equal(cfTemp.nextRefreshAtIso, futureCf);

  // 4) Groq temporarily unavailable while Cloudflare usable
  const futureGroq = new Date(Date.now() + 30_000).toISOString();
  const groqTemp = resolveProviderStatus({
    isLive: true,
    managedAi: {
      status: 'ready',
      configuredModel: DEFAULT_CLOUDFLARE_MODEL,
      multiProvider: makeStatusPayload({
        cfState: 'Available',
        groqState: 'Temporarily unavailable',
        groqCooldownUntilIso: futureGroq,
      }),
    },
  });
  assert.equal(groqTemp.canCallExternal, true);
  assert.equal(groqTemp.statusKind, 'groq_temp_unavailable');
  assert.deepEqual(groqTemp.authorizedProviders, ['cloudflare']);
  assert.equal(groqTemp.nextRefreshAtIso, futureGroq);

  // 5) Provider daily quota exhausted
  const exhausted = resolveProviderStatus({
    isLive: true,
    managedAi: {
      status: 'ready',
      configuredModel: DEFAULT_CLOUDFLARE_MODEL,
      multiProvider: makeStatusPayload({
        cfState: 'Daily quota exhausted',
        groqState: 'Daily quota exhausted',
      }),
    },
  });
  assert.equal(exhausted.canCallExternal, false);
  assert.equal(exhausted.statusKind, 'provider_daily_exhausted');

  // 6) Configuration or authentication error
  const authErr = resolveProviderStatus({
    isLive: true,
    managedAi: {
      status: 'ready',
      configuredModel: DEFAULT_CLOUDFLARE_MODEL,
      multiProvider: makeStatusPayload({
        cfState: 'Authentication error',
        groqState: 'Not configured',
      }),
    },
  });
  assert.equal(authErr.canCallExternal, false);
  assert.equal(authErr.statusKind, 'config_or_auth_error');
});

test('4. Short-prompt output budget floor raised to 480 and bounded by provider cap (700)', () => {
  assert.equal(computeAdaptiveMaxOutputTokens('Explain photosynthesis simply.', 700), 480);
  assert.equal(computeAdaptiveMaxOutputTokens('Explain photosynthesis simply.', 400), 400);
  assert.equal(computeAdaptiveMaxOutputTokens('word '.repeat(80), 700), 560);
  assert.equal(computeAdaptiveMaxOutputTokens('word '.repeat(250), 700), 650);
  assert.equal(computeAdaptiveMaxOutputTokens('word '.repeat(500), 700), 700);
  assert.equal(computeAdaptiveMaxOutputTokens('word '.repeat(500), 900), 900);
});

test('5. Structured output: valid 320-700 token Cloudflare response parses cleanly', async () => {
  const longImproved = 'Write a structured explanation covering light reactions, Calvin cycle, inputs, outputs, and one everyday solar-kitchen analogy. '.repeat(6).trim();
  const res = await refineWithCloudflare({
    apiToken: FAKE_CF_TOKEN,
    accountId: VALID_ACCOUNT_ID,
    freeOnly: true,
    freePlanConfirmed: true,
    model: DEFAULT_CLOUDFLARE_MODEL,
    systemInstruction: 'Refine the prompt.',
    userInput: 'Explain photosynthesis.',
    maxOutputTokens: 480,
    timeoutMs: 5000,
    fetchImpl: makeMockJsonFetch({
      model: DEFAULT_CLOUDFLARE_MODEL,
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              improvedPrompt: longImproved,
              explanation: 'Added structure while preserving the educational scope.',
              keyChanges: ['Added clear sections', 'Kept everyday analogy'],
              targetedAspects: ['Structure', 'Clarity'],
            }),
          },
        },
      ],
      usage: { prompt_tokens: 420, completion_tokens: 510, total_tokens: 930 },
    }),
  });

  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.finishReason, 'stop');
    assert.equal(res.httpStatus, 200);
    assert.equal(res.outputTokens, 510);
    assert.equal(res.data.improvedPrompt, longImproved);
  }
});

test('6. Structured output: finish_reason=length classified as output_truncated', async () => {
  const res = await refineWithCloudflare({
    apiToken: FAKE_CF_TOKEN,
    accountId: VALID_ACCOUNT_ID,
    freeOnly: true,
    freePlanConfirmed: true,
    model: DEFAULT_CLOUDFLARE_MODEL,
    systemInstruction: 'Refine the prompt.',
    userInput: 'Explain photosynthesis.',
    maxOutputTokens: 480,
    timeoutMs: 5000,
    fetchImpl: makeMockJsonFetch({
      model: DEFAULT_CLOUDFLARE_MODEL,
      choices: [
        {
          finish_reason: 'length',
          message: {
            content: '{"improvedPrompt":"Explain photosynthesis in...',
          },
        },
      ],
      usage: { prompt_tokens: 400, completion_tokens: 480 },
    }),
  });

  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.errorKind, 'output_truncated');
    assert.equal(res.errorCode, 'finish_reason_length');
    assert.equal(res.finishReason, 'length');
  }
});

test('7. Structured output: truncated JSON without length flag and malformed JSON return malformed_json', async () => {
  for (const content of ['{"improvedPrompt":"cut off', 'Sure! Here is your refined prompt without JSON.']) {
    const res = await refineWithCloudflare({
      apiToken: FAKE_CF_TOKEN,
      accountId: VALID_ACCOUNT_ID,
      freeOnly: true,
      freePlanConfirmed: true,
      model: DEFAULT_CLOUDFLARE_MODEL,
      systemInstruction: 'Refine the prompt.',
      userInput: 'Explain photosynthesis.',
      maxOutputTokens: 480,
      timeoutMs: 5000,
      fetchImpl: makeMockJsonFetch({
        model: DEFAULT_CLOUDFLARE_MODEL,
        choices: [{ finish_reason: 'stop', message: { content } }],
        usage: { prompt_tokens: 300, completion_tokens: 90 },
      }),
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.errorKind, 'invalid_output');
      assert.equal(res.errorCode, 'malformed_json');
    }
  }
});

test('8. Structured output: missing required schema fields returns schema_validation_failed', async () => {
  const res = await refineWithCloudflare({
    apiToken: FAKE_CF_TOKEN,
    accountId: VALID_ACCOUNT_ID,
    freeOnly: true,
    freePlanConfirmed: true,
    model: DEFAULT_CLOUDFLARE_MODEL,
    systemInstruction: 'Refine the prompt.',
    userInput: 'Explain photosynthesis.',
    maxOutputTokens: 480,
    timeoutMs: 5000,
    fetchImpl: makeMockJsonFetch({
      model: DEFAULT_CLOUDFLARE_MODEL,
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({ improvedPrompt: 'Only one field provided.' }),
          },
        },
      ],
      usage: { prompt_tokens: 300, completion_tokens: 45 },
    }),
  });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.errorKind, 'invalid_output');
    assert.equal(res.errorCode, 'schema_validation_failed');
  }
});

test('9. Structured output: Tamil and mixed-language JSON preserved verbatim', async () => {
  const tamilPrompt = '12 வயது மாணவருக்கு ஒளிச்சேர்க்கை (photosynthesis) என்பதை ஒரு எளிய சமையலறை உதாரணத்துடன் 3 வரிகளில் தமிழில் விளக்கவும்.';
  const res = await refineWithCloudflare({
    apiToken: FAKE_CF_TOKEN,
    accountId: VALID_ACCOUNT_ID,
    freeOnly: true,
    freePlanConfirmed: true,
    model: DEFAULT_CLOUDFLARE_MODEL,
    systemInstruction: 'Refine the prompt.',
    userInput: tamilPrompt,
    maxOutputTokens: 480,
    timeoutMs: 5000,
    fetchImpl: makeMockJsonFetch({
      model: DEFAULT_CLOUDFLARE_MODEL,
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              improvedPrompt: tamilPrompt,
              explanation: 'தமிழ் மற்றும் English அறிவியல் சொல் அப்படியே பாதுகாக்கப்பட்டது.',
              keyChanges: ['தமிழ் மொழி வெளியீடு உறுதிப்படுத்தப்பட்டது'],
              targetedAspects: ['Language', 'Clarity'],
            }),
          },
        },
      ],
      usage: { prompt_tokens: 350, completion_tokens: 210 },
    }),
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.data.improvedPrompt, tamilPrompt);
    assert.ok(res.data.explanation.includes('தமிழ்'));
  }
});

test('10. Single invalid_output/output_truncated does NOT cool down provider; 3 consecutive in 5 min triggers 30s cooldown', () => {
  const cfg = makeConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  const t0 = new Date('2026-12-24T10:00:00.000Z');

  ht.recordFailure('cloudflare', 'invalid_output', 'Malformed JSON', { now: t0 });
  assert.equal(ht.getProviderHealth('cloudflare', cfg, qm, { now: t0 }).state, 'Configured but unverified');
  assert.equal(ht.getProviderHealth('cloudflare', cfg, qm, { now: t0 }).cooldownUntilIso, null);

  ht.recordFailure('cloudflare', 'output_truncated', 'Truncated at length', { now: new Date(t0.getTime() + 10_000) });
  assert.equal(ht.getProviderHealth('cloudflare', cfg, qm, { now: new Date(t0.getTime() + 10_000) }).cooldownUntilIso, null);

  // 3rd consecutive output failure triggers bounded 30s cooldown
  const t3 = new Date(t0.getTime() + 20_000);
  ht.recordFailure('cloudflare', 'invalid_output', 'Malformed JSON again', { now: t3 });
  const third = ht.getProviderHealth('cloudflare', cfg, qm, { now: t3 });
  assert.equal(third.state, 'Temporarily unavailable');
  assert.equal(third.cooldownUntilIso, new Date(t3.getTime() + 30_000).toISOString());

  // Automatically recovers after 30s
  const after = ht.getProviderHealth('cloudflare', cfg, qm, { now: new Date(t3.getTime() + 31_000) });
  assert.equal(after.state, 'Configured but unverified');
  assert.equal(after.cooldownUntilIso, null);

  // Success resets streak
  ht.recordFailure('cloudflare', 'invalid_output', 'bad 1', { now: new Date(t3.getTime() + 40_000) });
  ht.recordFailure('cloudflare', 'invalid_output', 'bad 2', { now: new Date(t3.getTime() + 50_000) });
  ht.recordSuccess('cloudflare', new Date(t3.getTime() + 60_000));
  ht.recordFailure('cloudflare', 'invalid_output', 'bad after reset', { now: new Date(t3.getTime() + 70_000) });
  assert.equal(ht.getProviderHealth('cloudflare', cfg, qm, { now: new Date(t3.getTime() + 70_000) }).cooldownUntilIso, null);
});

test('11. Provider rate-limit isolation: releaseUserAllowance never sets global rateLimited=true', async () => {
  const cfg = makeConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  const releaseArgs: { rateLimited: boolean }[] = [];

  const res = await routeManagedRefinement(
    {
      prompt: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      systemInstruction: 'Refine the prompt.',
      userInput: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u1',
      checkAndReserveUserAllowance: async () => ({ ok: true, reserveHandle: { id: 'h1' } }),
      releaseUserAllowance: async (_h, opts) => {
        releaseArgs.push({ rateLimited: Boolean(opts?.rateLimited) });
      },
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: qm,
      healthTracker: ht,
      cloudflareCall: async () => ({
        ok: false,
        provider: 'cloudflare',
        model: DEFAULT_CLOUDFLARE_MODEL,
        errorKind: 'rate_limited',
        statusCode: 429,
        retryAfterSeconds: 60,
        message: 'CF 429',
        durationMs: 40,
      }),
      groqCall: async () => ({
        ok: false,
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        errorKind: 'rate_limited',
        statusCode: 429,
        retryAfterSeconds: 60,
        message: 'Groq 429',
        durationMs: 40,
      }),
    }
  );

  // Auto mode falls back locally after both rate-limited, and shared DB release NEVER marks rateLimited:true
  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') assert.equal(res.provider, 'local');
  assert.deepEqual(releaseArgs, [{ rateLimited: false }]);

  // Also verify Groq 429 health does NOT affect Cloudflare health
  const ht2 = new MultiProviderHealthTracker();
  ht2.recordFailure('groq', 'rate_limited', 'Groq 429');
  assert.equal(ht2.getProviderHealth('groq', cfg, qm).state, 'Temporarily unavailable');
  assert.equal(ht2.getProviderHealth('cloudflare', cfg, qm).state, 'Configured but unverified');
});

test('12. Genuine user allowance exhaustion stops immediately without calling either provider', async () => {
  const cfg = makeConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  let calls = 0;

  const res = await routeManagedRefinement(
    {
      prompt: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      systemInstruction: 'Refine the prompt.',
      userInput: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u-limit',
      checkAndReserveUserAllowance: async () => ({
        ok: false,
        reason: 'monthly_quota_reached',
        message: 'Monthly allowance exhausted.',
      }),
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: qm,
      healthTracker: ht,
      cloudflareCall: async () => {
        calls++;
        return makeCfOk();
      },
      groqCall: async () => {
        calls++;
        return makeGroqOk();
      },
    }
  );

  assert.equal(res.outcome, 'blocked');
  if (res.outcome === 'blocked') {
    assert.equal(res.errorKind, 'user_allowance_exhausted');
    assert.equal(res.stopped, true);
  }
  assert.equal(calls, 0);
});

test('13. Authorised fallback runs Groq once; disabled consent sends zero external requests', async () => {
  const cfg = makeConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  let cfCalls = 0;
  let groqCalls = 0;

  const fallbackRes = await routeManagedRefinement(
    {
      prompt: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      systemInstruction: 'Refine the prompt.',
      userInput: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u1',
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: qm,
      healthTracker: ht,
      cloudflareCall: async () => {
        cfCalls++;
        return {
          ok: false,
          provider: 'cloudflare',
          model: DEFAULT_CLOUDFLARE_MODEL,
          errorKind: 'quota_exhausted',
          isDailyExhaustion: true,
          errorCode: 3036,
          statusCode: 429,
          message: 'Daily neuron cap exhausted.',
          durationMs: 80,
        };
      },
      groqCall: async () => {
        groqCalls++;
        return makeGroqOk();
      },
    }
  );

  assert.equal(fallbackRes.outcome, 'success');
  if (fallbackRes.outcome === 'success') {
    assert.equal(fallbackRes.provider, 'groq');
    assert.equal(fallbackRes.fallbackUsed, true);
  }
  assert.equal(cfCalls, 1);
  assert.equal(groqCalls, 1);

  // Zero consent => zero external calls
  let noConsentCalls = 0;
  const noConsentRes = await routeManagedRefinement(
    {
      prompt: 'Outline a workshop agenda for beginner photographers.',
      systemInstruction: 'Refine the prompt.',
      userInput: 'Outline a workshop agenda for beginner photographers.',
      preference: 'auto',
      consent: { cloudflare: false, groq: false },
      userId: 'u1',
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: qm,
      healthTracker: ht,
      cloudflareCall: async () => {
        noConsentCalls++;
        return makeCfOk();
      },
      groqCall: async () => {
        noConsentCalls++;
        return makeGroqOk();
      },
    }
  );
  assert.equal(noConsentRes.outcome, 'success');
  if (noConsentRes.outcome === 'success') assert.equal(noConsentRes.provider, 'local');
  assert.equal(noConsentCalls, 0);
});

test('14. Cancelled request releases user allowance exactly once without duplicate usage commits', async () => {
  const cfg = makeConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  const ac = new AbortController();
  let commits = 0;
  let releases = 0;

  const res = await routeManagedRefinement(
    {
      prompt: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      systemInstruction: 'Refine the prompt.',
      userInput: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u1',
      signal: ac.signal,
      checkAndReserveUserAllowance: async () => ({ ok: true, reserveHandle: { id: 'h-cancel' } }),
      commitUserAllowance: async () => {
        commits++;
      },
      releaseUserAllowance: async () => {
        releases++;
      },
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: qm,
      healthTracker: ht,
      cloudflareCall: async () => {
        ac.abort();
        return {
          ok: false,
          provider: 'cloudflare',
          model: DEFAULT_CLOUDFLARE_MODEL,
          errorKind: 'cancelled',
          statusCode: 499,
          message: 'Cancelled.',
          durationMs: 12,
        };
      },
    }
  );

  assert.equal(res.outcome, 'cancelled');
  assert.equal(commits, 0);
  assert.equal(releases, 1);
});

test('15. Safe telemetry excludes credentials, Account IDs, prompts, refined text, and raw bodies', async () => {
  const cfg = makeConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  const events: SafeProviderTelemetryEvent[] = [];
  const privatePrompt = 'Design a multi-tenant webhook architecture with PRIVATE_USER_PROMPT_DO_NOT_LEAK_9988, idempotent retries, audit logging, and trade-offs without data leaks in a concise markdown table.';
  const refinedText = 'REFINED_OUTPUT_DO_NOT_LEAK_7766';

  await routeManagedRefinement(
    {
      prompt: privatePrompt,
      systemInstruction: 'Refine the prompt.',
      userInput: privatePrompt,
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u-secret',
      requestId: 'req_test_safe_01',
      onTelemetry: (ev) => events.push(ev),
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: qm,
      healthTracker: ht,
      cloudflareCall: async () => ({
        ok: false,
        provider: 'cloudflare',
        model: DEFAULT_CLOUDFLARE_MODEL,
        errorKind: 'quota_exhausted',
        isDailyExhaustion: true,
        errorCode: '3036',
        statusCode: 429,
        message: `raw secret ${FAKE_CF_TOKEN} ${VALID_ACCOUNT_ID}`,
        durationMs: 55,
      }),
      groqCall: async () => makeGroqOk(refinedText),
    }
  );

  assert.equal(events.length, 2);
  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes(FAKE_CF_TOKEN), false);
  assert.equal(serialized.includes(FAKE_GROQ_KEY), false);
  assert.equal(serialized.includes(VALID_ACCOUNT_ID), false);
  assert.equal(serialized.includes(privatePrompt), false);
  assert.equal(serialized.includes(refinedText), false);
  assert.equal(events[0].errorKind, 'quota_exhausted');
  assert.equal(events[0].errorCode, '3036');
  assert.equal(events[0].fallbackStatus, 'attempted');
  assert.equal(events[0].cooldownReason, null);
  assert.equal(events[1].fallbackStatus, 'succeeded');
  assert.equal(events[1].quotaOutcome, 'reserved_committed');
});

test('16. Frontend submissionRunner requests status refresh after fallback/error without dropping draft', async () => {
  const outcome = await executePromptSubmission({
    promptText:
      'Design a multi-tenant SaaS billing architecture with usage metering, idempotent webhooks, GST invoicing for India, zero downtime migration, and audit logs without paid tools.',
    preference: 'auto',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
    targetAi: 'auto',
    strategyOverride: 'auto',
    policyCheckEnabled: false,
    signal: new AbortController().signal,
    executeExternalRefine: async () => ({
      ok: false,
      status: 504,
      error: 'Temporary upstream timeout.',
    }),
    executeServerPolicyCheck: async () => null,
  });

  assert.equal(outcome.outcome, 'result');
  if (outcome.outcome === 'result') {
    assert.equal(outcome.shouldRefreshWorkspace, true);
    assert.equal(outcome.result.provenance, 'local_refined');
  }
});

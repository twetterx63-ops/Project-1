// Stage 2A.5 Automated Mocked Test Suite (ZERO live external AI calls!)
// Covers all 20 required multi-provider routing, quota, consent, refusal,
// concurrency, contradiction, Tamil preservation, and regression scenarios.

import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryDurableAccountingStore } from '../src/server/ai/durableAccounting.ts';

import {
  DEFAULT_CLOUDFLARE_MODEL,
  getMultiProviderConfig,
  getSafeMultiProviderSummary,
  isCloudflareModelAllowed,
  type MultiProviderRegistryConfig,
} from '../src/server/ai/providerRegistry.ts';
import { MultiProviderQuotaManager, estimateCloudflareNeurons } from '../src/server/ai/quotaManager.ts';
import { MultiProviderHealthTracker } from '../src/server/ai/providerHealth.ts';
import { routeManagedRefinement } from '../src/server/ai/providerRouter.ts';
import { refineWithCloudflare } from '../src/server/ai/providers/cloudflare.ts';
import type { ProviderCallResponse } from '../src/server/ai/providerTypes.ts';
import { analyzePromptIntent } from '../src/shared/intelligence/intentAnalyzer.ts';
import { refinePromptLocally } from '../src/shared/intelligence/localRefiner.ts';
import { executePromptSubmission } from '../src/shared/intelligence/submissionRunner.ts';
import { isConsentGrantValid, isConsentGrantedForProvider } from '../src/shared/intelligence/processingMode.ts';
import { resolveProviderStatus } from '../src/utils/providerStatus.ts';

const VALID_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const FAKE_CF_TOKEN = 'cf_test_token_secret_do_not_log_12345';
const FAKE_GROQ_KEY = 'gsk_test_secret_do_not_log_67890';

function makeTestConfig(overrides?: {
  cfEnabled?: boolean;
  cfConfigured?: boolean;
  cfNeuronCap?: number;
  cfDailyReqCap?: number;
  cfModel?: string;
  groqEnabled?: boolean;
  groqConfigured?: boolean;
  groqDailyCap?: number;
  fallbackEnabled?: boolean;
  freeOnly?: boolean;
  perUserRpm?: number;
}): MultiProviderRegistryConfig {
  const env: NodeJS.ProcessEnv = {
    CLOUDFLARE_ENABLED: String(overrides?.cfEnabled ?? true),
    CLOUDFLARE_API_TOKEN: overrides?.cfConfigured === false ? '' : FAKE_CF_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: overrides?.cfConfigured === false ? '' : VALID_ACCOUNT_ID,
    CLOUDFLARE_MODEL: overrides?.cfModel ?? DEFAULT_CLOUDFLARE_MODEL,
    CLOUDFLARE_FREE_PLAN_CONFIRMED: 'true',
    CLOUDFLARE_DAILY_NEURON_CAP: String(overrides?.cfNeuronCap ?? 8000),
    CLOUDFLARE_DAILY_REQUEST_CAP: String(overrides?.cfDailyReqCap ?? 120),
    GROQ_ENABLED: String(overrides?.groqEnabled ?? true),
    GROQ_API_KEY: overrides?.groqConfigured === false ? '' : FAKE_GROQ_KEY,
    GROQ_MODEL: 'openai/gpt-oss-120b',
    MANAGED_AI_GLOBAL_DAILY_REQUEST_CAP: String(overrides?.groqDailyCap ?? 80),
    MANAGED_AI_RPM_PER_USER: String(overrides?.perUserRpm ?? 3),
    ENABLE_MANAGED_PROVIDER_FALLBACK: String(overrides?.fallbackEnabled ?? true),
    MANAGED_AI_FREE_ONLY: String(overrides?.freeOnly ?? true),
  };
  return getMultiProviderConfig(env);
}

function cfSuccess(improvedPrompt = 'Explain compound interest clearly in 3 concise bullets with one ₹10,000 example.'): ProviderCallResponse {
  return {
    ok: true,
    provider: 'cloudflare',
    model: DEFAULT_CLOUDFLARE_MODEL,
    data: {
      improvedPrompt,
      explanation: 'Added structure and a concrete example while keeping scope tight.',
      keyChanges: ['Added output format', 'Included concrete example'],
      targetedAspects: ['Clarity', 'Format'],
    },
    inputTokens: 120,
    outputTokens: 60,
    inputTokensSource: 'provider_reported',
    outputTokensSource: 'provider_reported',
    estimatedNeurons: 3,
    durationMs: 42,
  };
}

function groqSuccess(improvedPrompt = 'Explain compound interest simply with one everyday example.'): ProviderCallResponse {
  return {
    ok: true,
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    data: {
      improvedPrompt,
      explanation: 'Clarified audience and requested one relatable example.',
      keyChanges: ['Clarified explanation level'],
      targetedAspects: ['Clarity'],
    },
    inputTokens: 115,
    outputTokens: 48,
    inputTokensSource: 'provider_reported',
    outputTokensSource: 'provider_reported',
    durationMs: 55,
  };
}

const COMPLEX_ROUTER_PROMPT =
  'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.';

test('1. Cloudflare Workers AI primary success routes once and never calls Groq', async () => {
  const cfg = makeTestConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  let cfCalls = 0;
  let groqCalls = 0;

  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_ROUTER_PROMPT,
      systemInstruction: 'Refine the prompt.',
      userInput: COMPLEX_ROUTER_PROMPT,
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
        cfCalls += 1;
        return cfSuccess();
      },
      groqCall: async () => {
        groqCalls += 1;
        return groqSuccess();
      },
    }
  );

  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') {
    assert.equal(res.provider, 'cloudflare');
    assert.equal(res.model, DEFAULT_CLOUDFLARE_MODEL);
    assert.equal(res.fallbackUsed, false);
    assert.equal(res.billingSource, 'free_tier_cloudflare');
    assert.equal(res.tokenAccounting.providerInputSource, 'provider_reported');
    assert.equal(res.tokenAccounting.providerInputTokens, 120);
    assert.equal(res.tokenAccounting.providerOutputTokens, 60);
    assert.equal(res.estimatedCostInr, 0);
  }
  assert.equal(cfCalls, 1);
  assert.equal(groqCalls, 0);
});

test('2. Cloudflare daily quota exhaustion (error 3036) falls back to authorized Groq', async () => {
  const cfg = makeTestConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  let groqCalls = 0;

  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_ROUTER_PROMPT,
      systemInstruction: 'Refine the prompt.',
      userInput: COMPLEX_ROUTER_PROMPT,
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
      cloudflareCall: async () => ({
        ok: false,
        provider: 'cloudflare',
        model: DEFAULT_CLOUDFLARE_MODEL,
        errorKind: 'quota_exhausted',
        isDailyExhaustion: true,
        errorCode: 3036,
        statusCode: 429,
        message: 'Daily free allocation of 10,000 neurons exhausted.',
        durationMs: 25,
      }),
      groqCall: async () => {
        groqCalls += 1;
        return groqSuccess();
      },
    }
  );

  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') {
    assert.equal(res.provider, 'groq');
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.billingSource, 'free_tier_groq');
  }
  assert.equal(groqCalls, 1);
  assert.equal(ht.getProviderHealth('cloudflare', cfg, qm).state, 'Daily quota exhausted');
});

test('3. Both Cloudflare and Groq exhausted falls back cleanly to local refinement', async () => {
  const cfg = makeTestConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  qm.markDailyExhausted('cloudflare', 'Cloudflare exhausted', 3036);
  qm.markDailyExhausted('groq', 'Groq exhausted', 429);

  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_ROUTER_PROMPT,
      systemInstruction: 'Refine.',
      userInput: COMPLEX_ROUTER_PROMPT,
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u1',
    },
    { config: cfg, durableStore: new InMemoryDurableAccountingStore(), durableAccountingEnabled: true, quotaManager: qm, healthTracker: ht }
  );

  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') {
    assert.equal(res.provider, 'local');
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.billingSource, 'local_deterministic');
  }
});

test('4. Missing Cloudflare credentials stops locally without switching to Groq (Stage 2A.6.1 quota-only fallback)', async () => {
  const cfg = makeTestConfig({ cfConfigured: false });
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  let groqCalls = 0;

  assert.equal(ht.getProviderHealth('cloudflare', cfg, qm).state, 'Not configured');

  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_ROUTER_PROMPT,
      systemInstruction: 'Refine.',
      userInput: COMPLEX_ROUTER_PROMPT,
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
      groqCall: async () => {
        groqCalls += 1;
        return groqSuccess();
      },
    }
  );

  assert.equal(groqCalls, 0);
  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') {
    assert.equal(res.provider, 'local');
    assert.equal(res.fallbackUsed, true);
  }
});

test('5. Missing Groq credentials stops at local fallback when Cloudflare fails', async () => {
  const cfg = makeTestConfig({ groqConfigured: false });
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();

  assert.equal(ht.getProviderHealth('groq', cfg, qm).state, 'Not configured');

  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_ROUTER_PROMPT,
      systemInstruction: 'Refine.',
      userInput: COMPLEX_ROUTER_PROMPT,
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
      cloudflareCall: async () => ({
        ok: false,
        provider: 'cloudflare',
        model: DEFAULT_CLOUDFLARE_MODEL,
        errorKind: 'upstream_5xx',
        statusCode: 503,
        message: 'Service temporarily unavailable.',
        durationMs: 12,
      }),
    }
  );

  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') {
    assert.equal(res.provider, 'local');
    assert.equal(res.fallbackUsed, true);
  }
});

test('6. Consent disabled makes zero external calls', async () => {
  const cfg = makeTestConfig();
  let calls = 0;

  const res = await routeManagedRefinement(
    {
      prompt: 'Explain recursion with a simple example.',
      systemInstruction: 'Refine.',
      userInput: 'Explain recursion with a simple example.',
      preference: 'auto',
      consent: { cloudflare: false, groq: false },
      userId: 'u1',
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: new MultiProviderQuotaManager(),
      healthTracker: new MultiProviderHealthTracker(),
      cloudflareCall: async () => {
        calls += 1;
        return cfSuccess();
      },
      groqCall: async () => {
        calls += 1;
        return groqSuccess();
      },
    }
  );

  assert.equal(calls, 0);
  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') {
    assert.equal(res.provider, 'local');
  }
});

test('7. Legacy Groq-only consent NEVER authorizes Cloudflare', async () => {
  const legacyGrant = {
    accountId: 'acc-1',
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    dataScope: 'prompt_refinement',
    grantedAtIso: new Date().toISOString(),
  };
  assert.equal(isConsentGrantedForProvider(legacyGrant, 'acc-1', 'groq'), true);
  assert.equal(isConsentGrantedForProvider(legacyGrant, 'acc-1', 'cloudflare'), false);
  assert.equal(
    isConsentGrantValid(legacyGrant, {
      accountId: 'acc-1',
      provider: 'cloudflare+groq',
      model: DEFAULT_CLOUDFLARE_MODEL,
      dataScope: 'prompt_refinement',
      authorizedProviders: ['cloudflare', 'groq'],
    }),
    false
  );

  const cfg = makeTestConfig();
  let cfCalls = 0;
  let groqCalls = 0;
  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_ROUTER_PROMPT,
      systemInstruction: 'Refine.',
      userInput: COMPLEX_ROUTER_PROMPT,
      preference: 'auto',
      consent: { cloudflare: false, groq: true },
      userId: 'u1',
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: new MultiProviderQuotaManager(),
      healthTracker: new MultiProviderHealthTracker(),
      cloudflareCall: async () => {
        cfCalls += 1;
        return cfSuccess();
      },
      groqCall: async () => {
        groqCalls += 1;
        return groqSuccess();
      },
    }
  );

  assert.equal(cfCalls, 0);
  assert.equal(groqCalls, 0);
  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') assert.equal(res.provider, 'local');
});

test('8. Consent revoked mid-processing blocks fallback to secondary provider', async () => {
  const cfg = makeTestConfig();
  let groqAuthorized = true;
  let groqCalls = 0;

  const res = await routeManagedRefinement(
    {
      prompt: 'Compare REST vs GraphQL for a mobile app.',
      systemInstruction: 'Refine.',
      userInput: 'Compare REST vs GraphQL for a mobile app.',
      preference: 'auto',
      consent: {
        cloudflare: true,
        groq: true,
        isStillAuthorized: (p) => (p === 'groq' ? groqAuthorized : true),
      },
      userId: 'u1',
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: new MultiProviderQuotaManager(),
      healthTracker: new MultiProviderHealthTracker(),
      cloudflareCall: async () => {
        // User revokes Groq consent while primary is running
        groqAuthorized = false;
        return {
          ok: false,
          provider: 'cloudflare',
          model: DEFAULT_CLOUDFLARE_MODEL,
          errorKind: 'timeout',
          statusCode: 504,
          message: 'Cloudflare request timed out.',
          durationMs: 200,
        };
      },
      groqCall: async () => {
        groqCalls += 1;
        return groqSuccess();
      },
    }
  );

  assert.equal(groqCalls, 0);
  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') {
    assert.equal(res.provider, 'local');
  }
});

test('9. Cloudflare timeout triggers conservative neuron reconciliation and stops locally (no Groq switch)', async () => {
  const cfg = makeTestConfig();
  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  let groqCalls = 0;

  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_ROUTER_PROMPT,
      systemInstruction: 'Refine.',
      userInput: COMPLEX_ROUTER_PROMPT,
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
      cloudflareCall: async () => ({
        ok: false,
        provider: 'cloudflare',
        model: DEFAULT_CLOUDFLARE_MODEL,
        errorKind: 'timeout',
        statusCode: 504,
        message: 'Timed out waiting for Cloudflare.',
        durationMs: 20_000,
      }),
      groqCall: async () => {
        groqCalls += 1;
        return groqSuccess();
      },
    }
  );

  // Conservative accounting: failed upstream timeout still records reserved neurons!
  assert.ok(qm.getSnapshot('cloudflare').unitsUsed > 0);
  assert.equal(groqCalls, 0);
  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') assert.equal(res.provider, 'local');
});

test('10. User cancellation during primary stops immediately without fallback', async () => {
  const cfg = makeTestConfig();
  const ac = new AbortController();
  let groqCalls = 0;

  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_ROUTER_PROMPT,
      systemInstruction: 'Refine.',
      userInput: COMPLEX_ROUTER_PROMPT,
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u1',
      signal: ac.signal,
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: new MultiProviderQuotaManager(),
      healthTracker: new MultiProviderHealthTracker(),
      cloudflareCall: async () => {
        ac.abort();
        return {
          ok: false,
          provider: 'cloudflare',
          model: DEFAULT_CLOUDFLARE_MODEL,
          errorKind: 'cancelled',
          statusCode: 499,
          message: 'Cancelled.',
          durationMs: 10,
        };
      },
      groqCall: async () => {
        groqCalls += 1;
        return groqSuccess();
      },
    }
  );

  assert.equal(res.outcome, 'cancelled');
  assert.equal(groqCalls, 0);
});

test('11. Malformed/invalid JSON from Cloudflare triggers fallback without throwing', async () => {
  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: 'not valid json {{{' } }],
        usage: { prompt_tokens: 40, completion_tokens: 15 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  const cfRes = await refineWithCloudflare({
    apiToken: FAKE_CF_TOKEN,
    accountId: VALID_ACCOUNT_ID,
    freeOnly: true,
    freePlanConfirmed: true,
    model: DEFAULT_CLOUDFLARE_MODEL,
    systemInstruction: 'Refine.',
    userInput: 'Test prompt.',
    maxOutputTokens: 300,
    timeoutMs: 5000,
    fetchImpl: mockFetch,
  });

  assert.equal(cfRes.ok, false);
  if (!cfRes.ok) {
    assert.equal(cfRes.errorKind, 'invalid_output');
  }
});

test('12. Safety refusal from primary provider MUST NOT fall back to Groq or local', async () => {
  const cfg = makeTestConfig();
  let groqCalls = 0;

  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_ROUTER_PROMPT,
      systemInstruction: 'Refine.',
      userInput: COMPLEX_ROUTER_PROMPT,
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u1',
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: new MultiProviderQuotaManager(),
      healthTracker: new MultiProviderHealthTracker(),
      cloudflareCall: async () => ({
        ok: false,
        provider: 'cloudflare',
        model: DEFAULT_CLOUDFLARE_MODEL,
        errorKind: 'safety_refusal',
        statusCode: 400,
        message: 'Refused under safety policy.',
        durationMs: 18,
      }),
      groqCall: async () => {
        groqCalls += 1;
        return groqSuccess();
      },
    }
  );

  assert.equal(res.outcome, 'blocked');
  assert.equal(res.errorKind, 'safety_refusal');
  assert.equal(groqCalls, 0);
});

test('13. Internal user allowance exhaustion stops immediately without fallback', async () => {
  const cfg = makeTestConfig();
  let cfCalls = 0;
  let groqCalls = 0;

  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_ROUTER_PROMPT,
      systemInstruction: 'Refine.',
      userInput: COMPLEX_ROUTER_PROMPT,
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u1',
      checkAndReserveUserAllowance: async () => ({
        ok: false,
        reason: 'monthly_quota_reached',
        message: 'Your monthly allowance is exhausted.',
      }),
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: new MultiProviderQuotaManager(),
      healthTracker: new MultiProviderHealthTracker(),
      cloudflareCall: async () => {
        cfCalls += 1;
        return cfSuccess();
      },
      groqCall: async () => {
        groqCalls += 1;
        return groqSuccess();
      },
    }
  );

  assert.equal(res.outcome, 'blocked');
  assert.equal(res.errorKind, 'user_allowance_exhausted');
  assert.equal(cfCalls, 0);
  assert.equal(groqCalls, 0);
});

test('14. Daily quota automatically resets after UTC day rollover', () => {
  const qm = new MultiProviderQuotaManager();
  const day1 = new Date('2026-12-24T23:55:00Z');
  const day2 = new Date('2026-12-25T00:05:00Z');

  qm.markDailyExhausted('cloudflare', 'Daily cap reached', 3036, day1);
  assert.equal(qm.getSnapshot('cloudflare', day1).dailyExhausted, true);
  assert.equal(qm.getSnapshot('cloudflare', day2).dailyExhausted, false);
  assert.equal(qm.getSnapshot('cloudflare', day2).unitsUsed, 0);
});

test('15. Concurrent requests cannot exceed reserved Cloudflare neuron cap', () => {
  const qm = new MultiProviderQuotaManager();
  const cap = 20; // tight neuron cap
  const results = Array.from({ length: 10 }, (_, idx) =>
    qm.reserve({
      provider: 'cloudflare',
      userId: `u${idx}`,
      estimatedInputTokens: 300,
      maxOutputTokens: 300, // ~11 neurons each
      dailyRequestCap: 100,
      dailyUnitCap: cap,
      rpm: 30,
      tpm: 50_000,
      perUserRpm: 10,
    })
  );

  const admitted = results.filter((r) => r.ok).length;
  const rejected = results.filter((r) => !r.ok).length;
  assert.equal(admitted, 1);
  assert.equal(rejected, 9);
  assert.ok(qm.getSnapshot('cloudflare').unitsReserved <= cap);
});

test('16. Paid / non-allowlisted models are blocked and secrets never appear in safe summary', () => {
  const paidCheck = isCloudflareModelAllowed('@cf/meta/llama-3.1-70b-instruct', true);
  assert.equal(paidCheck.ok, false);

  const cfg = makeTestConfig({ cfModel: '@cf/meta/llama-3.1-70b-instruct' });
  assert.equal(cfg.cloudflare.modelAllowed, false);

  const summaryJson = JSON.stringify(getSafeMultiProviderSummary(cfg));
  assert.equal(summaryJson.includes(FAKE_CF_TOKEN), false);
  assert.equal(summaryJson.includes(FAKE_GROQ_KEY), false);
  assert.equal(summaryJson.includes(VALID_ACCOUNT_ID), false);
});

test('17. Cloudflare adapter sends documented enable_thinking:false & detects error 3036', async () => {
  let capturedBody: Record<string, unknown> | null = null;
  let capturedUrl = '';
  const mockFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedBody = JSON.parse(String(init?.body ?? '{}'));
    return new Response(
      JSON.stringify({ errors: [{ code: 3036, message: 'You have used up your daily free allocation of 10,000 neurons.' }] }),
      { status: 429, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const res = await refineWithCloudflare({
    apiToken: FAKE_CF_TOKEN,
    accountId: VALID_ACCOUNT_ID,
    freeOnly: true,
    freePlanConfirmed: true,
    model: DEFAULT_CLOUDFLARE_MODEL,
    systemInstruction: 'Refine.',
    userInput: 'Test.',
    maxOutputTokens: 320,
    timeoutMs: 5000,
    fetchImpl: mockFetch,
  });

  assert.equal(
    capturedUrl,
    `https://api.cloudflare.com/client/v4/accounts/${VALID_ACCOUNT_ID}/ai/v1/chat/completions`
  );
  assert.deepEqual(capturedBody?.['chat_template_kwargs'], { enable_thinking: false });
  assert.equal(capturedBody?.['stream'], false);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.errorKind, 'quota_exhausted');
    assert.equal(res.isDailyExhaustion, true);
    assert.equal(res.errorCode, 3036);
  }
});

test('18. Tamil and mixed-language constraints remain intact through fallback', async () => {
  const prompt = 'அத்வைதம் என்றால் என்ன? எளிமையாக விளக்கவும்.';
  const cfg = makeTestConfig({ cfConfigured: false, groqConfigured: false });
  const res = await routeManagedRefinement(
    {
      prompt,
      systemInstruction: 'Refine.',
      userInput: prompt,
      preference: 'auto',
      consent: { cloudflare: true, groq: true },
      userId: 'u1',
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: new MultiProviderQuotaManager(),
      healthTracker: new MultiProviderHealthTracker(),
    }
  );

  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') {
    assert.equal(res.provider, 'local');
    assert.match(res.improvedPrompt, /அத்வைதம்/);
    assert.match(res.improvedPrompt, /தமிழில்/);
  }
});

test('19. Contradictory prompt detection catches word-limit, language, and format conflicts without calling AI', async () => {
  const wordConflict = 'Write a detailed 1,000-word explanation in exactly 50 words.';
  const analysis = analyzePromptIntent(wordConflict);
  assert.equal(analysis.outcomeKind, 'contradictory');
  assert.ok((analysis.contradictions?.length ?? 0) > 0);
  assert.match(analysis.contradictions![0], /1,000/);
  assert.match(analysis.contradictions![0], /50/);

  const local = refinePromptLocally(wordConflict);
  assert.equal(local.isContradictory, true);
  assert.equal(local.isNoChange, false);
  assert.equal(local.outcomeKind, 'contradictory');
  assert.equal(local.improvedPrompt, wordConflict);
  assert.doesNotMatch(local.explanation, /already clear/i);

  // Router MUST NOT call external AI on contradictory prompt
  let aiCalls = 0;
  const routed = await routeManagedRefinement(
    {
      prompt: wordConflict,
      systemInstruction: 'Refine.',
      userInput: wordConflict,
      preference: 'ai_only',
      consent: { cloudflare: true, groq: true },
      userId: 'u1',
    },
    {
      config: makeTestConfig(),
      quotaManager: new MultiProviderQuotaManager(),
      healthTracker: new MultiProviderHealthTracker(),
      cloudflareCall: async () => {
        aiCalls += 1;
        return cfSuccess();
      },
      groqCall: async () => {
        aiCalls += 1;
        return groqSuccess();
      },
    }
  );
  assert.equal(aiCalls, 0);
  assert.equal(routed.outcome, 'success');
  if (routed.outcome === 'success') {
    assert.equal(routed.provider, 'local');
    assert.equal(routed.isContradictory, true);
  }

  // Client submissionRunner MUST also short-circuit before calling external AI
  let clientExternalCalls = 0;
  const sub = await executePromptSubmission({
    promptText: wordConflict,
    preference: 'ai_only',
    externalAvailable: true,
    externalStateLabel: 'Provider available',
    consentGrantedForScope: true,
    targetAi: 'auto',
    strategyOverride: 'auto',
    policyCheckEnabled: false,
    signal: new AbortController().signal,
    executeExternalRefine: async () => {
      clientExternalCalls += 1;
      return { ok: true, status: 200, improvedPrompt: 'should not happen' };
    },
    executeServerPolicyCheck: async () => null,
  });
  assert.equal(clientExternalCalls, 0);
  assert.equal(sub.outcome, 'result');
  if (sub.outcome === 'result') {
    assert.equal(sub.result.isContradictory, true);
    assert.equal(sub.result.outcomeKind, 'contradictory');
  }

  // Conflicting exclusive output languages
  const langConflict = analyzePromptIntent('Answer only in Tamil and strictly in English.');
  assert.equal(langConflict.outcomeKind, 'contradictory');

  // Conflicting formats
  const formatConflict = analyzePromptIntent('Return strict JSON only as plain prose only.');
  assert.equal(formatConflict.outcomeKind, 'contradictory');
});

test('20. All 4 distinct local outcomes remain separate and AI-only mode never silently substitutes local', async () => {
  const alreadyClear = refinePromptLocally('What is the capital of France?');
  assert.equal(alreadyClear.outcomeKind, 'already_clear');
  assert.equal(alreadyClear.isNoChange, true);
  assert.equal(alreadyClear.explanation, 'Your prompt is already clear. No changes needed.');

  const missingInfo = refinePromptLocally('Summarize the following text into 3 bullet points.');
  assert.equal(missingInfo.outcomeKind, 'missing_information');
  assert.equal(missingInfo.isContradictory, false);

  const unableToRefine = refinePromptLocally('qwertyuiop asdfghjkl zxcvbnm');
  assert.equal(unableToRefine.outcomeKind, 'unable_to_refine');

  const contradictory = refinePromptLocally('Write a 500-word essay in exactly 40 words.');
  assert.equal(contradictory.outcomeKind, 'contradictory');
  assert.equal(contradictory.isContradictory, true);

  // Neuron math sanity check (Gemma 4 rates: 9,091 in / 27,273 out per 1M tokens)
  const neurons = estimateCloudflareNeurons({ inputTokens: 1000, outputTokens: 500 });
  assert.equal(neurons, 23); // ceil(9.091 + 13.6365) = 23

  // AI-only mode MUST NOT silently substitute local when both providers fail
  const cfg = makeTestConfig();
  const res = await routeManagedRefinement(
    {
      prompt: COMPLEX_ROUTER_PROMPT,
      systemInstruction: 'Refine.',
      userInput: COMPLEX_ROUTER_PROMPT,
      preference: 'ai_only',
      consent: { cloudflare: true, groq: true },
      userId: 'u1',
    },
    {
      config: cfg,
      durableStore: new InMemoryDurableAccountingStore(),
      durableAccountingEnabled: true,
      quotaManager: new MultiProviderQuotaManager(),
      healthTracker: new MultiProviderHealthTracker(),
      cloudflareCall: async () => ({
        ok: false,
        provider: 'cloudflare',
        model: DEFAULT_CLOUDFLARE_MODEL,
        errorKind: 'quota_exhausted',
        isDailyExhaustion: true,
        statusCode: 429,
        message: 'CF quota exhausted.',
        durationMs: 10,
      }),
      groqCall: async () => ({
        ok: false,
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        errorKind: 'rate_limited',
        statusCode: 429,
        message: 'Groq rate limited.',
        durationMs: 10,
      }),
    }
  );
  assert.equal(res.outcome, 'blocked');
  assert.equal(res.attempts.length, 2);
});

test('21. Missing, false, or non-true CLOUDFLARE_FREE_PLAN_CONFIRMED blocks Cloudflare inference everywhere', async () => {
  const disallowedValues: (string | undefined)[] = [undefined, '', 'false', '0', 'no', 'yes', '1'];

  for (const val of disallowedValues) {
    const env: NodeJS.ProcessEnv = {
      CLOUDFLARE_ENABLED: 'true',
      CLOUDFLARE_API_TOKEN: FAKE_CF_TOKEN,
      CLOUDFLARE_ACCOUNT_ID: VALID_ACCOUNT_ID,
      CLOUDFLARE_MODEL: DEFAULT_CLOUDFLARE_MODEL,
      GROQ_ENABLED: 'false',
      GROQ_API_KEY: '',
      ENABLE_MANAGED_PROVIDER_FALLBACK: 'false',
      MANAGED_AI_FREE_ONLY: 'true',
    };
    if (val !== undefined) env.CLOUDFLARE_FREE_PLAN_CONFIRMED = val;

    const cfg = getMultiProviderConfig(env);
    assert.equal(cfg.cloudflare.freePlanConfirmed, false, `Expected false for ${String(val)}`);

    const ht = new MultiProviderHealthTracker();
    const health = ht.getProviderHealth('cloudflare', cfg, new MultiProviderQuotaManager());
    assert.equal(health.state, 'Disabled', `Expected Disabled health state for ${String(val)}`);

    let cfCalls = 0;
    const routed = await routeManagedRefinement(
      {
        prompt: COMPLEX_ROUTER_PROMPT,
        systemInstruction: 'Refine.',
        userInput: COMPLEX_ROUTER_PROMPT,
        preference: 'ai_only',
        consent: { cloudflare: true, groq: false },
        userId: 'u1',
      },
      {
        config: cfg,
        durableStore: new InMemoryDurableAccountingStore(),
        durableAccountingEnabled: true,
        quotaManager: new MultiProviderQuotaManager(),
        healthTracker: ht,
        cloudflareCall: async () => {
          cfCalls += 1;
          return cfSuccess();
        },
      }
    );
    assert.equal(cfCalls, 0, `Cloudflare must never be called for ${String(val)}`);
    assert.notEqual(routed.outcome, 'success');
  }

  // Adapter-level defense-in-depth check
  let fetchCalled = false;
  const directRes = await refineWithCloudflare({
    apiToken: FAKE_CF_TOKEN,
    accountId: VALID_ACCOUNT_ID,
    freeOnly: true,
    freePlanConfirmed: false,
    model: DEFAULT_CLOUDFLARE_MODEL,
    systemInstruction: 'Refine.',
    userInput: 'Test prompt.',
    maxOutputTokens: 256,
    timeoutMs: 5000,
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error('fetch should never be called');
    },
  });
  assert.equal(fetchCalled, false);
  assert.equal(directRes.ok, false);
  if (!directRes.ok) {
    assert.equal(directRes.errorKind, 'disabled');
    assert.equal(directRes.statusCode, 403);
  }
});

test('22. resolveProviderStatus prioritizes Cloudflare when multiProvider is present and MANAGED_AI_PROVIDER=cloudflare keeps Groq fallback eligible', () => {
  const cfg = getMultiProviderConfig({
    MANAGED_AI_PROVIDER: 'cloudflare',
    CLOUDFLARE_ENABLED: 'true',
    CLOUDFLARE_API_TOKEN: FAKE_CF_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: VALID_ACCOUNT_ID,
    CLOUDFLARE_MODEL: DEFAULT_CLOUDFLARE_MODEL,
    CLOUDFLARE_FREE_PLAN_CONFIRMED: 'true',
    GROQ_ENABLED: 'true',
    GROQ_API_KEY: FAKE_GROQ_KEY,
    GROQ_MODEL: 'openai/gpt-oss-120b',
    ENABLE_MANAGED_PROVIDER_FALLBACK: 'true',
    MANAGED_AI_FREE_ONLY: 'true',
  });
  assert.equal(cfg.groq.isGroqManagedProvider, true);
  assert.equal(cfg.cloudflare.configured, true);
  assert.equal(cfg.cloudflare.freePlanConfirmed, true);

  const qm = new MultiProviderQuotaManager();
  const ht = new MultiProviderHealthTracker();
  const cfHealth = ht.getProviderHealth('cloudflare', cfg, qm);
  const groqHealth = ht.getProviderHealth('groq', cfg, qm);

  const resolved = resolveProviderStatus({
    isLive: true,
    sessionRateLimited: false,
    managedAi: {
      status: 'ready',
      configuredModel: 'openai/gpt-oss-120b', // legacy field intentionally stale to prove multiProvider wins
      resolvedModel: 'openai/gpt-oss-120b',
      multiProvider: {
        summary: getSafeMultiProviderSummary(cfg),
        providers: {
          cloudflare: { health: cfHealth, quota: qm.getSnapshot('cloudflare') },
          groq: { health: groqHealth, quota: qm.getSnapshot('groq') },
        },
        resetAtUtc: '2026-12-25T00:00:00.000Z',
        primaryProvider: 'cloudflare',
        secondaryProvider: 'groq',
        finalFallback: 'local',
      },
    },
  });

  assert.equal(resolved.canCallExternal, true);
  assert.equal(resolved.resolvedModel, DEFAULT_CLOUDFLARE_MODEL);
  assert.equal(resolved.activeProviderLabel, `Cloudflare · ${DEFAULT_CLOUDFLARE_MODEL}`);
  assert.deepEqual(resolved.authorizedProviders, ['cloudflare', 'groq']);
});

import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';

import {
  DEFAULT_GROQ_FREE_TIER_ALLOWLIST,
  GroqRateLimitError,
  OllamaSecurityError,
  SharedGroqRateLimiter,
  discoverGroqModels,
  discoverOllamaModels,
  estimateTokens,
  filterGroqAllowedFreeTextModels,
  getManagedAiConfig,
  getStartupConfigSummary,
  isGroqTextModelEligible,
  parseGroqAllowlist,
  parseGroqRateLimitHeaders,
  refineWithGroq,
  refineWithOllama,
  validateOllamaBaseUrl,
} from '../src/server/managedAi.ts';
import { sanitizeErrorMessage } from '../src/server/crypto.ts';
import { logStructured } from '../src/server/middleware.ts';
import { ProviderRequestError } from '../src/server/providers.ts';
import { db } from '../src/db/index.ts';
import {
  managedAiDailyUsage,
  managedAiMonthlyUsage,
  users,
  workspaces,
} from '../src/db/schema.ts';
import {
  commitManagedAiSlot,
  getManagedAiUsageSnapshot,
  recordGroqRateLimitSnapshot,
  releaseManagedAiSlot,
  reserveManagedAiSlot,
} from '../src/db/queries.ts';

function mockResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(payload, {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

const VALID_REFINE_PAYLOAD = {
  improvedPrompt: 'Act as a senior backend engineer and write a concise REST API checklist.',
  explanation: 'Added role, scope, and concise output expectations.',
  keyChanges: ['Specified role', 'Clarified output format'],
  targetedAspects: ['Clarity', 'Structure'],
};

// =========================================================================
// 1. GROQ ALLOWLIST & DYNAMIC MODEL DISCOVERY (ZERO EXTERNAL CALLS)
// =========================================================================

test('parseGroqAllowlist uses conservative default and supports env override', () => {
  const def = parseGroqAllowlist('');
  assert.deepEqual(def, [...DEFAULT_GROQ_FREE_TIER_ALLOWLIST]);

  const custom = parseGroqAllowlist('llama-3.1-8b-instant, openai/gpt-oss-20b, bad model! , llama-3.1-8b-instant');
  assert.deepEqual(custom, ['llama-3.1-8b-instant', 'openai/gpt-oss-20b']);
});

test('filterGroqAllowedFreeTextModels excludes inactive, non-text, and non-allowlisted models', () => {
  const filtered = filterGroqAllowedFreeTextModels([
    { id: 'llama-3.3-70b-versatile', owned_by: 'Meta', active: true },
    { id: 'llama-3.1-8b-instant', owned_by: 'Meta', active: false }, // inactive
    { id: 'whisper-large-v3-turbo', owned_by: 'OpenAI', active: true }, // audio
    { id: 'meta-llama/llama-guard-4-12b', owned_by: 'Meta', active: true }, // guard
    { id: 'groq/compound', owned_by: 'Groq', active: true }, // compound
    { id: 'playai-tts', owned_by: 'PlayAI', active: true }, // tts
    { id: 'expensive-unlisted-model-x', owned_by: 'Other', active: true }, // not allowlisted
    { id: 'openai/gpt-oss-20b', owned_by: 'OpenAI', active: true },
    { id: 'openai/gpt-oss-20b', owned_by: 'OpenAI', active: true }, // duplicate
  ]);

  assert.deepEqual(
    filtered.map((m) => m.id),
    ['llama-3.3-70b-versatile', 'openai/gpt-oss-20b']
  );
  assert.ok(filtered.every((m) => m.source === 'groq_api_allowlisted'));
});

test('parseGroqRateLimitHeaders parses official Groq headers and retry-after', () => {
  const headers = new Headers({
    'retry-after': '12.4',
    'x-ratelimit-limit-requests': '100',
    'x-ratelimit-remaining-requests': '91',
    'x-ratelimit-limit-tokens': '8000',
    'x-ratelimit-remaining-tokens': '6540',
    'x-ratelimit-reset-requests': '14m22s',
    'x-ratelimit-reset-tokens': '42s',
  });

  const parsed = parseGroqRateLimitHeaders(headers);
  assert.deepEqual(parsed, {
    retryAfterSeconds: 13,
    limitRequests: 100,
    remainingRequests: 91,
    limitTokens: 8000,
    remainingTokens: 6540,
    resetRequests: '14m22s',
    resetTokens: '42s',
  });
});

test('discoverGroqModels sends Bearer auth with redirect:error and handles 401/429 with zero retries', async () => {
  let calls = 0;
  let sawRedirectError = false;
  let sawAuthHeader = '';

  const okFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls += 1;
    sawRedirectError = init?.redirect === 'error';
    sawAuthHeader = new Headers(init?.headers).get('Authorization') ?? '';
    return mockResponse(
      200,
      {
        data: [
          { id: 'openai/gpt-oss-120b', active: true, owned_by: 'OpenAI' },
          { id: 'whisper-large-v3', active: true, owned_by: 'OpenAI' },
          { id: 'unlisted-paid-model', active: true, owned_by: 'Vendor' },
        ],
      },
      {
        'x-ratelimit-limit-requests': '100',
        'x-ratelimit-remaining-requests': '99',
      }
    );
  }) as typeof fetch;

  const discovered = await discoverGroqModels(
    'gsk_test_fake_key_123456',
    DEFAULT_GROQ_FREE_TIER_ALLOWLIST,
    okFetch
  );
  assert.equal(calls, 1);
  assert.equal(sawRedirectError, true);
  assert.equal(sawAuthHeader, 'Bearer gsk_test_fake_key_123456');
  assert.equal(discovered.totalReturned, 3);
  assert.deepEqual(discovered.models.map((m) => m.id), ['openai/gpt-oss-120b']);
  assert.equal(discovered.rateLimit.remainingRequests, 99);

  // 429 must fail immediately with ZERO retries
  let rateLimitCalls = 0;
  const rlFetch = (async () => {
    rateLimitCalls += 1;
    return mockResponse(
      429,
      { error: { message: 'rate limit exceeded' } },
      { 'retry-after': '30', 'x-ratelimit-remaining-requests': '0' }
    );
  }) as typeof fetch;

  await assert.rejects(
    () => discoverGroqModels('gsk_test_fake_key_123456', DEFAULT_GROQ_FREE_TIER_ALLOWLIST, rlFetch),
    (err: unknown) => {
      assert.ok(err instanceof GroqRateLimitError);
      assert.equal(err.statusCode, 429);
      assert.equal(err.rateLimit.retryAfterSeconds, 30);
      assert.equal(err.rateLimit.remainingRequests, 0);
      return true;
    }
  );
  assert.equal(rateLimitCalls, 1, 'HTTP 429 must never trigger automatic retries');

  // 401 must surface invalid_key without leaking secret
  const authFailFetch = (async () =>
    mockResponse(401, { error: 'bad key gsk_test_fake_key_123456' })) as typeof fetch;
  await assert.rejects(
    () => discoverGroqModels('gsk_test_fake_key_123456', DEFAULT_GROQ_FREE_TIER_ALLOWLIST, authFailFetch),
    (err: unknown) => {
      assert.ok(err instanceof ProviderRequestError);
      assert.equal(err.statusCode, 401);
      assert.ok(!err.message.includes('gsk_test_fake_key_123456'));
      return true;
    }
  );
});

// =========================================================================
// 2. GROQ REFINEMENT ADAPTER (ALLOWLIST, MAX_TOKENS, ZERO RETRIES, REDACTION)
// =========================================================================

test('refineWithGroq rejects non-allowlisted model and missing API key without calling fetch', async () => {
  let called = false;
  const spyFetch = (async () => {
    called = true;
    return mockResponse(200, {});
  }) as typeof fetch;

  await assert.rejects(
    () =>
      refineWithGroq({
        apiKey: '',
        model: 'llama-3.1-8b-instant',
        allowlist: DEFAULT_GROQ_FREE_TIER_ALLOWLIST,
        systemInstruction: 'Refine prompt.',
        userInput: 'Hello',
        maxOutputTokens: 500,
        fetchImpl: spyFetch,
      }),
    (err: unknown) => err instanceof ProviderRequestError && err.statusCode === 503
  );

  await assert.rejects(
    () =>
      refineWithGroq({
        apiKey: 'gsk_fake_key_abcdef',
        model: 'not-allowlisted-model',
        allowlist: DEFAULT_GROQ_FREE_TIER_ALLOWLIST,
        systemInstruction: 'Refine prompt.',
        userInput: 'Hello',
        maxOutputTokens: 500,
        fetchImpl: spyFetch,
      }),
    (err: unknown) => err instanceof ProviderRequestError && err.statusCode === 400
  );

  // Single primary model mode must reject switching to another Groq model
  await assert.rejects(
    () =>
      refineWithGroq({
        apiKey: 'gsk_fake_key_abcdef',
        model: 'llama-3.1-8b-instant',
        primaryModel: 'llama-3.3-70b-versatile',
        allowlist: DEFAULT_GROQ_FREE_TIER_ALLOWLIST,
        systemInstruction: 'Refine prompt.',
        userInput: 'Hello',
        maxOutputTokens: 500,
        fetchImpl: spyFetch,
      }),
    (err: unknown) =>
      err instanceof ProviderRequestError &&
      err.statusCode === 400 &&
      err.message.includes('Single primary model mode')
  );

  assert.equal(called, false, 'fetch must not run when key is absent, model is ineligible, or model switch is attempted');
});

test('refineWithGroq enforces max_tokens, parses JSON output, strips gsk_* secrets, and never retries 429', async () => {
  let seenBody: Record<string, unknown> | null = null;
  let calls = 0;

  const okFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls += 1;
    seenBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    assert.equal(init?.redirect, 'error');
    return mockResponse(
      200,
      {
        model: 'llama-3.1-8b-instant',
        choices: [{ message: { content: JSON.stringify(VALID_REFINE_PAYLOAD) } }],
        usage: { prompt_tokens: 140, completion_tokens: 85 },
      },
      {
        'x-ratelimit-limit-requests': '100',
        'x-ratelimit-remaining-requests': '78',
        'x-ratelimit-limit-tokens': '8000',
        'x-ratelimit-remaining-tokens': '7775',
      }
    );
  }) as typeof fetch;

  const result = await refineWithGroq({
    apiKey: 'gsk_fake_key_1234567890',
    model: 'llama-3.1-8b-instant',
    allowlist: DEFAULT_GROQ_FREE_TIER_ALLOWLIST,
    systemInstruction: 'Improve clarity.',
    userInput: 'Write an API checklist.',
    maxOutputTokens: 650,
    fetchImpl: okFetch,
  });

  assert.equal(calls, 1);
  assert.equal(seenBody?.['max_completion_tokens'], 650);
  assert.equal(seenBody?.['max_tokens'], undefined);
  assert.equal(seenBody?.['reasoning_effort'], undefined);
  assert.equal(result.inputTokens, 140);
  assert.equal(result.outputTokens, 85);
  assert.equal(result.data.improvedPrompt, VALID_REFINE_PAYLOAD.improvedPrompt);
  assert.equal(result.rateLimit.remainingRequests, 78);

  // 429 single attempt only
  let rlCalls = 0;
  const rlFetch = (async () => {
    rlCalls += 1;
    return mockResponse(429, { error: 'too many requests' }, { 'retry-after': '45' });
  }) as typeof fetch;

  await assert.rejects(
    () =>
      refineWithGroq({
        apiKey: 'gsk_fake_key_1234567890',
        model: 'llama-3.1-8b-instant',
        allowlist: DEFAULT_GROQ_FREE_TIER_ALLOWLIST,
        systemInstruction: 'Improve clarity.',
        userInput: 'Write an API checklist.',
        maxOutputTokens: 650,
        fetchImpl: rlFetch,
      }),
    (err: unknown) => err instanceof GroqRateLimitError && err.rateLimit.retryAfterSeconds === 45
  );
  assert.equal(rlCalls, 1);

  // 500 error containing raw gsk_* key must redact it
  const errFetch = (async () =>
    mockResponse(500, 'Upstream failure near gsk_liveLeakedSecret987654321')) as typeof fetch;
  await assert.rejects(
    () =>
      refineWithGroq({
        apiKey: 'gsk_liveLeakedSecret987654321',
        model: 'llama-3.1-8b-instant',
        allowlist: DEFAULT_GROQ_FREE_TIER_ALLOWLIST,
        systemInstruction: 'Improve clarity.',
        userInput: 'Test',
        maxOutputTokens: 650,
        fetchImpl: errFetch,
      }),
    (err: unknown) => {
      assert.ok(err instanceof ProviderRequestError);
      assert.ok(!err.message.includes('gsk_liveLeakedSecret987654321'));
      return true;
    }
  );
});

// =========================================================================
// 3. SHARED ORG-LEVEL RPM / TPM LIMITER
// =========================================================================

test('SharedGroqRateLimiter enforces per-user RPM, org RPM, org TPM, and token reconciliation', () => {
  const limiter = new SharedGroqRateLimiter();
  const base = 1_700_000_000_000;

  // Per-user RPM cap = 2
  const r1 = limiter.checkAndReserve({ userId: 'u1', estimatedTokens: 1000, globalRpm: 4, globalTpm: 3500, perUserRpm: 2, nowMs: base });
  assert.equal(r1.ok, true);
  const r2 = limiter.checkAndReserve({ userId: 'u1', estimatedTokens: 1000, globalRpm: 4, globalTpm: 3500, perUserRpm: 2, nowMs: base + 100 });
  assert.equal(r2.ok, true);
  const r3 = limiter.checkAndReserve({ userId: 'u1', estimatedTokens: 100, globalRpm: 4, globalTpm: 3500, perUserRpm: 2, nowMs: base + 200 });
  assert.equal(r3.ok, false);
  if (!r3.ok) assert.equal(r3.reason, 'user_rpm');

  // Reconcile tokens down so u2 can fit under TPM
  if (r1.ok) limiter.reconcileTokens(r1.reserveId, r1.reservedTokens, 500);
  if (r2.ok) limiter.reconcileTokens(r2.reserveId, r2.reservedTokens, 500);

  // Org TPM check (active = 1000, adding 2600 > 3500)
  const r4 = limiter.checkAndReserve({ userId: 'u2', estimatedTokens: 2600, globalRpm: 4, globalTpm: 3500, perUserRpm: 2, nowMs: base + 300 });
  assert.equal(r4.ok, false);
  if (!r4.ok) assert.equal(r4.reason, 'org_tpm');

  // Fits under TPM; fills org RPM to 4
  const r5 = limiter.checkAndReserve({ userId: 'u2', estimatedTokens: 1000, globalRpm: 4, globalTpm: 3500, perUserRpm: 2, nowMs: base + 400 });
  const r6 = limiter.checkAndReserve({ userId: 'u2', estimatedTokens: 1000, globalRpm: 4, globalTpm: 3500, perUserRpm: 2, nowMs: base + 500 });
  assert.equal(r5.ok, true);
  assert.equal(r6.ok, true);

  const r7 = limiter.checkAndReserve({ userId: 'u3', estimatedTokens: 100, globalRpm: 4, globalTpm: 3500, perUserRpm: 2, nowMs: base + 600 });
  assert.equal(r7.ok, false);
  if (!r7.ok) assert.equal(r7.reason, 'org_rpm');

  // After 60s sliding window, traffic resumes cleanly
  const r8 = limiter.checkAndReserve({ userId: 'u1', estimatedTokens: 1000, globalRpm: 4, globalTpm: 3500, perUserRpm: 2, nowMs: base + 61_000 });
  assert.equal(r8.ok, true);
});

// =========================================================================
// 4. CREDENTIAL SEPARATION, LOG REDACTION & TOKEN ESTIMATION
// =========================================================================

test('Zero-budget env config enforces MANAGED_AI_PROVIDER=groq, keeps BYOK and Ollama off, and redacts sensitive secrets', () => {
  const prevGroq = process.env['GROQ_API_KEY'];
  const prevProvider = process.env['MANAGED_AI_PROVIDER'];
  const prevByok = process.env['ENABLE_BYOK'];
  const prevModel = process.env['GROQ_MODEL'];
  const prevOllama = process.env['ENABLE_LOCAL_OLLAMA'];
  try {
    delete process.env['GROQ_API_KEY'];
    delete process.env['MANAGED_AI_PROVIDER'];
    delete process.env['ENABLE_BYOK'];
    delete process.env['GROQ_MODEL'];
    delete process.env['ENABLE_LOCAL_OLLAMA'];

    const cfg = getManagedAiConfig();
    assert.equal(cfg.managedAiProvider, 'groq');
    assert.equal(cfg.isGroqManagedProvider, true);
    assert.equal(cfg.byokEnabled, false);
    assert.equal(cfg.groqConfigured, false);
    assert.equal(cfg.groqConfiguredModel, '');
    assert.equal(cfg.ollamaEnabled, false);
    assert.equal(cfg.globalDailyRequestCap, 80);
    assert.equal(cfg.devMonthlyLimit, 20);

    // Setting a synthetic key with MANAGED_AI_PROVIDER=groq activates Groq-only managed mode
    process.env['MANAGED_AI_PROVIDER'] = 'groq';
    process.env['GROQ_API_KEY'] = 'gsk_synthetic_unit_test_only_12345';
    const groqReady = getManagedAiConfig();
    assert.equal(groqReady.isGroqManagedProvider, true);
    assert.equal(groqReady.groqConfigured, true);
    assert.equal(groqReady.byokEnabled, false);
    assert.equal(groqReady.ollamaEnabled, false);

    // Setting any non-Groq MANAGED_AI_PROVIDER disables managed mode (never falls back to Gemini)
    process.env['MANAGED_AI_PROVIDER'] = 'gemini';
    const nonGroq = getManagedAiConfig();
    assert.equal(nonGroq.isGroqManagedProvider, false);
    assert.equal(nonGroq.groqConfigured, false);
  } finally {
    if (prevGroq !== undefined) process.env['GROQ_API_KEY'] = prevGroq;
    else delete process.env['GROQ_API_KEY'];
    if (prevProvider !== undefined) process.env['MANAGED_AI_PROVIDER'] = prevProvider;
    else delete process.env['MANAGED_AI_PROVIDER'];
    if (prevByok !== undefined) process.env['ENABLE_BYOK'] = prevByok;
    else delete process.env['ENABLE_BYOK'];
    if (prevModel !== undefined) process.env['GROQ_MODEL'] = prevModel;
    else delete process.env['GROQ_MODEL'];
    if (prevOllama !== undefined) process.env['ENABLE_LOCAL_OLLAMA'] = prevOllama;
    else delete process.env['ENABLE_LOCAL_OLLAMA'];
  }

  // Optional GROQ_ALLOWED_MODELS: backend derives eligibility safely for text models
  assert.equal(isGroqTextModelEligible('llama-3.3-70b-versatile').ok, true);
  assert.equal(
    isGroqTextModelEligible('custom-primary-text-model', { primaryModel: 'custom-primary-text-model' }).ok,
    true
  );
  assert.equal(
    isGroqTextModelEligible('whisper-large-v3', { primaryModel: 'whisper-large-v3' }).ok,
    false
  );
  assert.equal(
    isGroqTextModelEligible('other-model', {
      allowlist: ['llama-3.1-8b-instant'],
      allowlistIsExplicit: true,
      primaryModel: 'other-model',
    }).ok,
    false
  );

  // Startup config summary contains zero secrets and confirms fallback/switching are off
  const summary = getStartupConfigSummary();
  assert.equal(summary.fallbackModelsEnabled, false);
  assert.equal(summary.automaticModelSwitching, false);
  assert.equal('groqApiKey' in (summary as Record<string, unknown>), false);
  assert.equal(summary.defaults.globalDailyRequestCap, 80);
  assert.equal(summary.defaults.devMonthlyLimit, 20);

  assert.equal(
    sanitizeErrorMessage('failed with gsk_AbCdEfGhIjKlMnOp12345 in header'),
    'failed with [REDACTED_KEY] in header'
  );
  assert.ok(estimateTokens('a'.repeat(350)) === 100);
  assert.equal(estimateTokens('   '), 0);

  // Capture structured log output to verify secret redaction
  const captured: string[] = [];
  const origLog = console.log;
  console.log = (line?: unknown) => captured.push(String(line ?? ''));
  try {
    logStructured('info', 'zero_budget_test', {
      GROQ_API_KEY: 'gsk_secret_123',
      groqApiKey: 'gsk_secret_456',
      MANAGED_REFINEMENT_API_KEY: 'secret_789',
      OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
      safeField: 'ok',
    });
  } finally {
    console.log = origLog;
  }
  const parsed = JSON.parse(captured[0] ?? '{}') as Record<string, unknown>;
  assert.equal(parsed['GROQ_API_KEY'], '[REDACTED]');
  assert.equal(parsed['groqApiKey'], '[REDACTED]');
  assert.equal(parsed['MANAGED_REFINEMENT_API_KEY'], '[REDACTED]');
  assert.equal(parsed['OLLAMA_BASE_URL'], '[REDACTED]');
  assert.equal(parsed['safeField'], 'ok');
});

// =========================================================================
// 5. DEV-ONLY LOCAL OLLAMA SECURITY CONTROLS
// =========================================================================

test('validateOllamaBaseUrl blocks disabled mode, production mode, non-loopback, credentials, paths, and DNS rebinding', async () => {
  await assert.rejects(
    () => validateOllamaBaseUrl('http://127.0.0.1:11434', { enabled: false, isProduction: false }),
    OllamaSecurityError
  );
  await assert.rejects(
    () => validateOllamaBaseUrl('http://127.0.0.1:11434', { enabled: true, isProduction: true }),
    OllamaSecurityError
  );

  const blockedUrls = [
    'https://example.com',
    'http://192.168.1.10:11434',
    'http://10.0.0.1:11434',
    'http://169.254.169.254',
    'http://user:pass@127.0.0.1:11434',
    'http://127.0.0.1:11434/custom',
    'http://127.0.0.1:11434?x=1',
    'https://127.0.0.1:11434',
  ];
  for (const url of blockedUrls) {
    await assert.rejects(
      () => validateOllamaBaseUrl(url, { enabled: true, isProduction: false }),
      OllamaSecurityError,
      `Expected URL to be blocked: ${url}`
    );
  }

  // DNS rebinding attempt for localhost
  await assert.rejects(
    () =>
      validateOllamaBaseUrl('http://localhost:11434', {
        enabled: true,
        isProduction: false,
        lookupFn: async () => [{ address: '93.184.216.34' }],
      }),
    OllamaSecurityError
  );

  // Valid loopback URLs in dev
  assert.equal(
    await validateOllamaBaseUrl('http://127.0.0.1:11434', { enabled: true, isProduction: false }),
    'http://127.0.0.1:11434'
  );
  assert.equal(
    await validateOllamaBaseUrl('http://localhost:11434', {
      enabled: true,
      isProduction: false,
      lookupFn: async () => [{ address: '127.0.0.1' }, { address: '::1' }],
    }),
    'http://localhost:11434'
  );
});

test('discoverOllamaModels and refineWithOllama enforce redirect:error against mocked loopback responses', async () => {
  const redirects: (RequestRedirect | undefined)[] = [];
  const mockOllamaFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    redirects.push(init?.redirect);
    if (String(url).endsWith('/api/tags')) {
      return mockResponse(200, {
        models: [{ name: 'qwen2.5:7b' }, { name: 'llama3.2:3b' }],
      });
    }
    return mockResponse(200, {
      model: 'llama3.2:3b',
      message: { content: JSON.stringify(VALID_REFINE_PAYLOAD) },
      prompt_eval_count: 90,
      eval_count: 60,
    });
  }) as typeof fetch;

  const models = await discoverOllamaModels({
    baseUrl: 'http://127.0.0.1:11434',
    enabled: true,
    isProduction: false,
    fetchImpl: mockOllamaFetch,
  });
  assert.deepEqual(models.map((m) => m.id), ['llama3.2:3b', 'qwen2.5:7b']);

  const refined = await refineWithOllama({
    baseUrl: 'http://127.0.0.1:11434',
    enabled: true,
    isProduction: false,
    model: 'llama3.2:3b',
    systemInstruction: 'Improve clarity.',
    userInput: 'Test prompt',
    maxOutputTokens: 400,
    fetchImpl: mockOllamaFetch,
  });
  assert.equal(refined.inputTokens, 90);
  assert.equal(refined.outputTokens, 60);
  assert.equal(refined.data.improvedPrompt, VALID_REFINE_PAYLOAD.improvedPrompt);
  assert.deepEqual(redirects, ['error', 'error']);
});

// =========================================================================
// 6. INDIVIDUAL QUOTA ISOLATION ACROSS WORKSPACES & DAILY CAP (LIVE CLOUD SQL)
// =========================================================================

test('managed AI quota is keyed per user across multiple workspaces and enforces daily cap + 429 cooldown', async () => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const syntheticDay = '2099-12-31';
  const syntheticPeriod = '2099-12';
  let userId: number | null = null;
  let ws1Id: number | null = null;
  let ws2Id: number | null = null;

  try {
    const [user] = await db
      .insert(users)
      .values({
        uid: `zb-test-${suffix}`,
        email: `zb-test-${suffix}@example.invalid`,
        displayName: 'Zero Budget Test User',
      })
      .returning();
    userId = user.id;

    // Create two independent workspaces for the SAME user
    const [ws1] = await db
      .insert(workspaces)
      .values({ name: `ZB Workspace 1 ${suffix}`, ownerUserId: user.id })
      .returning();
    const [ws2] = await db
      .insert(workspaces)
      .values({ name: `ZB Workspace 2 ${suffix}`, ownerUserId: user.id })
      .returning();
    ws1Id = ws1.id;
    ws2Id = ws2.id;
    assert.notEqual(ws1Id, ws2Id);

    // Reserve + commit slot 1 (as if from workspace 1)
    const s1 = await reserveManagedAiSlot({
      userId,
      periodKey: syntheticPeriod,
      dayKey: syntheticDay,
      provider: 'groq',
      model: 'llama-3.1-8b-instant',
      devMonthlyLimit: 2,
      globalDailyRequestCap: 3,
    });
    assert.equal(s1.ok, true);
    await commitManagedAiSlot({
      userId,
      periodKey: syntheticPeriod,
      dayKey: syntheticDay,
      provider: 'groq',
      model: 'llama-3.1-8b-instant',
      inputTokens: 120,
      outputTokens: 80,
      rateLimit: {
        retryAfterSeconds: null,
        limitRequests: 100,
        remainingRequests: 99,
        limitTokens: 8000,
        remainingTokens: 7800,
        resetRequests: '10m',
        resetTokens: '30s',
      },
    });

    // Reserve + commit slot 2 (as if from workspace 2 — must share the exact same monthly allowance!)
    const s2 = await reserveManagedAiSlot({
      userId,
      periodKey: syntheticPeriod,
      dayKey: syntheticDay,
      provider: 'groq',
      model: 'llama-3.1-8b-instant',
      devMonthlyLimit: 2,
      globalDailyRequestCap: 3,
    });
    assert.equal(s2.ok, true);
    await commitManagedAiSlot({
      userId,
      periodKey: syntheticPeriod,
      dayKey: syntheticDay,
      provider: 'groq',
      model: 'llama-3.1-8b-instant',
      inputTokens: 100,
      outputTokens: 50,
    });

    // Slot 3 must be rejected because user monthly quota (2) is exhausted regardless of extra workspace
    const s3 = await reserveManagedAiSlot({
      userId,
      periodKey: syntheticPeriod,
      dayKey: syntheticDay,
      provider: 'groq',
      model: 'llama-3.1-8b-instant',
      devMonthlyLimit: 2,
      globalDailyRequestCap: 3,
    });
    assert.equal(s3.ok, false);
    if (!s3.ok) assert.equal(s3.reason, 'monthly_quota_reached');

    // Daily cap rejection when globalDailyRequestCap == 2
    const sDaily = await reserveManagedAiSlot({
      userId,
      periodKey: syntheticPeriod,
      dayKey: syntheticDay,
      provider: 'groq',
      model: 'llama-3.1-8b-instant',
      devMonthlyLimit: 10,
      globalDailyRequestCap: 2,
    });
    assert.equal(sDaily.ok, false);
    if (!sDaily.ok) assert.equal(sDaily.reason, 'daily_cap_reached');

    // Reserve then release with rateLimited=true refunds reserved slot and triggers cooldown
    const s4 = await reserveManagedAiSlot({
      userId,
      periodKey: syntheticPeriod,
      dayKey: syntheticDay,
      provider: 'groq',
      model: 'llama-3.1-8b-instant',
      devMonthlyLimit: 10,
      globalDailyRequestCap: 10,
    });
    assert.equal(s4.ok, true);
    await releaseManagedAiSlot({
      userId,
      periodKey: syntheticPeriod,
      dayKey: syntheticDay,
      rateLimited: true,
      rateLimit: {
        retryAfterSeconds: 20,
        limitRequests: 100,
        remainingRequests: 0,
        limitTokens: 8000,
        remainingTokens: 0,
        resetRequests: '20s',
        resetTokens: '20s',
      },
    });

    const snap = await getManagedAiUsageSnapshot({
      userId,
      periodKey: syntheticPeriod,
      dayKey: syntheticDay,
    });
    assert.equal(snap.monthly.refinementsUsed, 2);
    assert.equal(snap.monthly.refinementsReserved, 0);
    assert.equal(snap.daily.requestsUsed, 2);
    assert.equal(snap.daily.requestsReserved, 0);
    assert.equal(snap.daily.rateLimitHits, 1);
    assert.equal(snap.daily.providerRemainingRequests, 0);
    assert.ok(snap.daily.rateLimitedUntil !== null);

    // Subsequent reservation during cooldown must fail immediately
    const sCooldown = await reserveManagedAiSlot({
      userId,
      periodKey: syntheticPeriod,
      dayKey: syntheticDay,
      provider: 'groq',
      model: 'llama-3.1-8b-instant',
      devMonthlyLimit: 10,
      globalDailyRequestCap: 10,
    });
    assert.equal(sCooldown.ok, false);
    if (!sCooldown.ok) assert.equal(sCooldown.reason, 'provider_rate_limited');

    // recordGroqRateLimitSnapshot updates header snapshot cleanly
    await recordGroqRateLimitSnapshot({
      dayKey: syntheticDay,
      model: 'openai/gpt-oss-20b',
      rateLimit: {
        retryAfterSeconds: null,
        limitRequests: 100,
        remainingRequests: 42,
        limitTokens: 8000,
        remainingTokens: 5000,
        resetRequests: '5m',
        resetTokens: '12s',
      },
    });
    const afterSnap = await getManagedAiUsageSnapshot({
      userId,
      periodKey: syntheticPeriod,
      dayKey: syntheticDay,
    });
    assert.equal(afterSnap.daily.model, 'openai/gpt-oss-20b');
    assert.equal(afterSnap.daily.providerRemainingRequests, 42);
  } finally {
    if (userId !== null) {
      await db.delete(managedAiMonthlyUsage).where(eq(managedAiMonthlyUsage.userId, userId));
    }
    await db.delete(managedAiDailyUsage).where(eq(managedAiDailyUsage.dayKey, syntheticDay));
    if (ws1Id !== null) {
      await db.delete(workspaces).where(eq(workspaces.id, ws1Id));
    }
    if (ws2Id !== null) {
      await db.delete(workspaces).where(eq(workspaces.id, ws2Id));
    }
    if (userId !== null) {
      await db.delete(users).where(eq(users.id, userId));
    }
  }
});

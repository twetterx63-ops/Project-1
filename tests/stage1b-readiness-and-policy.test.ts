import assert from 'node:assert/strict';
import test from 'node:test';
import { ProviderReadinessService } from '../src/server/providerReadiness.ts';
import { DEFAULT_GROQ_FREE_TIER_ALLOWLIST, type ManagedAiConfig } from '../src/server/managedAi.ts';
import {
  buildRecommendedAiHint,
  computePromptFingerprint,
  computeTokenEstimateSummary,
  estimatePromptTokens,
  getTargetAiProfile,
  isPolicyResultStale,
  refinePromptLocally,
  selectRefinementStrategy,
  shouldApplyAsyncResult,
  shouldApplySaferRewrite,
} from '../src/shared/intelligence/index.ts';
import { resolveProviderStatus } from '../src/utils/providerStatus.ts';

function makeCfg(overrides: Partial<ManagedAiConfig> = {}): ManagedAiConfig {
  return {
    managedAiProvider: 'groq',
    isGroqManagedProvider: true,
    byokEnabled: false,
    groqConfigured: true,
    groqApiKey: 'gsk_test_fake_key_never_sent',
    groqConfiguredModel: '',
    singleModelMode: false,
    allowlistIsExplicit: false,
    groqAllowlist: [...DEFAULT_GROQ_FREE_TIER_ALLOWLIST],
    devMonthlyLimit: 20,
    globalDailyRequestCap: 80,
    globalRpm: 6,
    globalTpm: 6000,
    perUserRpm: 3,
    maxInputTokens: 1800,
    maxOutputTokens: 900,
    ollamaEnabled: false,
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    ollamaModel: '',
    isProduction: false,
    ...overrides,
  };
}

function makeUsage(overrides: Partial<{ monthlyRemaining: number; dailyRemaining: number; providerRateLimitedUntil: string | null }> = {}) {
  return {
    monthlyRemaining: 20,
    dailyRemaining: 80,
    providerRateLimitedUntil: null,
    ...overrides,
  };
}

test('ProviderReadinessService: respects explicit valid GROQ_MODEL without requiring discovery', () => {
  const svc = new ProviderReadinessService();
  const cfg = makeCfg({
    groqConfiguredModel: 'llama-3.3-70b-versatile',
    singleModelMode: true,
  });

  const snap = svc.getReadinessSnapshot(cfg, makeUsage());
  assert.equal(snap.status, 'ready');
  assert.equal(snap.resolvedModel, 'llama-3.3-70b-versatile');
  assert.equal(snap.resolutionSource, 'explicit_env');
  assert.equal(snap.discoveryVerified, false);
  assert.equal(snap.inferenceVerified, false);
});

test('ProviderReadinessService: rejects invalid explicit non-text model', () => {
  const svc = new ProviderReadinessService();
  const cfg = makeCfg({
    groqConfiguredModel: 'whisper-large-v3',
    singleModelMode: true,
  });

  const snap = svc.getReadinessSnapshot(cfg, makeUsage());
  assert.equal(snap.status, 'invalid_primary_model');
  assert.equal(snap.resolvedModel, '');
  assert.equal(snap.resolutionSource, 'none');
});

test('ProviderReadinessService: auto-resolves only allowlisted active text models (mocked fetch)', async () => {
  let calls = 0;
  const mockFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(
      JSON.stringify({
        data: [
          { id: 'whisper-large-v3', active: true },
          { id: 'unlisted-random-model', active: true },
          { id: 'llama-3.1-8b-instant', active: true },
          { id: 'openai/gpt-oss-20b', active: false },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const svc = new ProviderReadinessService({ fetchImpl: mockFetch });
  const cfg = makeCfg();
  const disc = await svc.ensureModelsDiscovered(cfg);

  assert.equal(calls, 1);
  assert.equal(disc.fromCache, false);
  assert.deepEqual(
    disc.models.map((m) => m.id),
    ['llama-3.1-8b-instant']
  );

  const snap = svc.getReadinessSnapshot(cfg, makeUsage());
  assert.equal(snap.status, 'ready');
  assert.equal(snap.resolvedModel, 'llama-3.1-8b-instant');
  assert.equal(snap.resolutionSource, 'auto_discovered');
  assert.equal(snap.discoveryVerified, true);
  assert.equal(snap.inferenceVerified, false);

  svc.markInferenceSuccess();
  const verified = svc.getReadinessSnapshot(cfg, makeUsage());
  assert.equal(verified.inferenceVerified, true);
});

test('ProviderReadinessService: single-flight guard coalesces concurrent discovery calls and caches TTL', async () => {
  let calls = 0;
  let nowMs = 1_000_000;
  const mockFetch: typeof fetch = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return new Response(
      JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile', active: true }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const svc = new ProviderReadinessService({
    fetchImpl: mockFetch,
    nowFn: () => nowMs,
    cacheTtlMs: 60_000,
  });
  const cfg = makeCfg();

  const results = await Promise.all([
    svc.ensureModelsDiscovered(cfg),
    svc.ensureModelsDiscovered(cfg),
    svc.ensureModelsDiscovered(cfg),
    svc.ensureModelsDiscovered(cfg),
    svc.ensureModelsDiscovered(cfg),
  ]);
  assert.equal(calls, 1);
  assert.ok(results.every((r) => r.models[0]?.id === 'llama-3.3-70b-versatile'));

  // Within TTL: zero new network requests
  nowMs += 30_000;
  const cached = await svc.ensureModelsDiscovered(cfg);
  assert.equal(calls, 1);
  assert.equal(cached.fromCache, true);
});

test('ProviderReadinessService: enforces 429 retry cooldown with zero automatic retries', async () => {
  let calls = 0;
  let nowMs = 5_000_000;
  const mockFetch: typeof fetch = async () => {
    calls += 1;
    return new Response('rate limited', {
      status: 429,
      headers: { 'retry-after': '120' },
    });
  };

  const svc = new ProviderReadinessService({
    fetchImpl: mockFetch,
    nowFn: () => nowMs,
  });
  const cfg = makeCfg();

  const first = await svc.ensureModelsDiscovered(cfg);
  assert.equal(calls, 1);
  assert.equal(first.error?.code, 'rate_limited');

  const snap = svc.getReadinessSnapshot(cfg, makeUsage());
  assert.equal(snap.status, 'rate_limited');
  assert.equal(snap.cooldownActive, true);

  // Subsequent call within cooldown is skipped without calling fetch
  nowMs += 30_000;
  const skipped = await svc.ensureModelsDiscovered(cfg);
  assert.equal(calls, 1);
  assert.equal(skipped.cooldownSkipped, true);
});

test('ProviderReadinessService: handles 401 invalid key gracefully with cooldown', async () => {
  let calls = 0;
  const mockFetch: typeof fetch = async () => {
    calls += 1;
    return new Response('unauthorized', { status: 401 });
  };

  const svc = new ProviderReadinessService({ fetchImpl: mockFetch });
  const res = await svc.ensureModelsDiscovered(makeCfg());
  assert.equal(calls, 1);
  assert.equal(res.error?.code, 'invalid_key');
  const snap = svc.getReadinessSnapshot(makeCfg(), makeUsage());
  assert.equal(snap.cooldownActive, true);
  assert.equal(snap.status, 'temporarily_unavailable');
});

test('Shared Intelligence Core: strategy selector, local refiner, token estimator, target profiles', () => {
  assert.equal(selectRefinementStrategy('Debug this TypeScript API endpoint').strategy, 'coding');
  assert.equal(selectRefinementStrategy('Compare market research sources and pros and cons').strategy, 'research');
  assert.equal(selectRefinementStrategy('Make this very brief and concise').strategy, 'concise');
  assert.equal(selectRefinementStrategy('Draft a launch email to customers').strategy, 'content');
  assert.equal(selectRefinementStrategy('anything', 'reasoning').method, 'user_override');

  assert.equal(getTargetAiProfile('auto').id, 'auto');
  assert.equal(getTargetAiProfile(undefined).id, 'auto');

  const rec = buildRecommendedAiHint('auto', 'coding');
  assert.equal(rec.isHeuristic, true);

  const rawPrompt = 'Summarize customer onboarding steps.\nDo not include internal names.';
  const local = refinePromptLocally(rawPrompt);
  assert.equal(local.provenanceLabel, 'Local refinement — no AI model called.');
  assert.ok(local.improvedPrompt.includes(rawPrompt));
  assert.ok(local.improvedPrompt.includes('Do not include internal names.'));
  assert.ok(local.missingInformation.length > 0);
  assert.ok(estimatePromptTokens(rawPrompt) > 0);
  assert.equal(
    computeTokenEstimateSummary(rawPrompt, local.improvedPrompt).estimationMethod,
    'approx_chars_div_4'
  );
});

test('Policy freshness regression: detects prompt/provider mismatch, fingerprint, and async races', () => {
  const customerPrompt = 'Process exported customer records into a report.';
  const financePrompt = 'Summarize Q4 finance projections.';

  // Exact match
  assert.equal(
    isPolicyResultStale({
      resultId: 'srv-1',
      resultPrompt: customerPrompt,
      resultProvider: 'openai',
      resultPromptStored: true,
      editorPrompt: customerPrompt,
      editorProvider: 'openai',
    }),
    false
  );

  // Prompt mismatch (e.g., finance result vs customer-record editor)
  assert.equal(
    isPolicyResultStale({
      resultId: 'srv-1',
      resultPrompt: financePrompt,
      resultProvider: 'openai',
      resultPromptStored: true,
      editorPrompt: customerPrompt,
      editorProvider: 'openai',
    }),
    true
  );

  // Provider mismatch (OpenAI editor vs Claude result)
  assert.equal(
    isPolicyResultStale({
      resultId: 'srv-2',
      resultPrompt: customerPrompt,
      resultProvider: 'anthropic',
      resultPromptStored: true,
      editorPrompt: customerPrompt,
      editorProvider: 'openai',
    }),
    true
  );

  // Metadata-only promptStored:false with matching fingerprint
  const fp = computePromptFingerprint(customerPrompt);
  assert.equal(
    isPolicyResultStale({
      resultId: 'srv-3',
      resultPrompt: 'REDACTED...',
      resultProvider: 'openai',
      resultPromptStored: false,
      sourcePromptFingerprint: fp,
      editorPrompt: customerPrompt,
      editorProvider: 'openai',
    }),
    false
  );

  // Metadata-only with changed editor prompt
  assert.equal(
    isPolicyResultStale({
      resultId: 'srv-3',
      resultPrompt: 'REDACTED...',
      resultProvider: 'openai',
      resultPromptStored: false,
      sourcePromptFingerprint: fp,
      editorPrompt: financePrompt,
      editorProvider: 'openai',
    }),
    true
  );

  // Out-of-order async response guard
  assert.equal(shouldApplyAsyncResult(3, 2), false);
  assert.equal(shouldApplyAsyncResult(3, 3), true);

  // Safer rewrite target mismatch guard
  assert.equal(
    shouldApplySaferRewrite({ targetDbId: 10, currentDbId: 11, targetRequestId: 5, currentRequestId: 5 }),
    false
  );
  assert.equal(
    shouldApplySaferRewrite({ targetDbId: 10, currentDbId: 10, targetRequestId: 5, currentRequestId: 6 }),
    false
  );
  assert.equal(
    shouldApplySaferRewrite({ targetDbId: 10, currentDbId: 10, targetRequestId: 6, currentRequestId: 6 }),
    true
  );
});

test('resolveProviderStatus: distinguishes discovery verification from inference availability', () => {
  const discoveryOnly = resolveProviderStatus({
    isLive: true,
    sessionRateLimited: false,
    managedAi: {
      status: 'ready',
      configuredModel: '',
      resolvedModel: 'llama-3.1-8b-instant',
      discoveryVerified: true,
      inferenceVerified: false,
      modelsDiscoveredAt: new Date().toISOString(),
    },
  });
  assert.equal(discoveryOnly.state, 'Provider configured, availability unverified');
  assert.equal(discoveryOnly.resolvedModel, 'llama-3.1-8b-instant');
  assert.equal(discoveryOnly.canCallExternal, true);

  const inferenceOk = resolveProviderStatus({
    isLive: true,
    sessionRateLimited: false,
    managedAi: {
      status: 'ready',
      configuredModel: 'llama-3.1-8b-instant',
      resolvedModel: 'llama-3.1-8b-instant',
      discoveryVerified: true,
      inferenceVerified: true,
      modelsDiscoveredAt: new Date().toISOString(),
    },
  });
  assert.equal(inferenceOk.state, 'Provider available');
  assert.equal(inferenceOk.canCallExternal, true);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { ProviderReadinessService } from '../src/server/providerReadiness.ts';
import { DEFAULT_GROQ_FREE_TIER_ALLOWLIST, type ManagedAiConfig } from '../src/server/managedAi.ts';
import {
  EXTERNAL_REFINEMENT_SCOPE,
  computePromptFingerprint,
  computeTokenEstimateSummary,
  detectScriptInfo,
  isConsentGrantValid,
  isPolicyResultStale,
  refinePromptLocally,
  resolveProcessingPlan,
  selectRefinementStrategy,
  type ConsentGrant,
  type ConsentScopeKey,
} from '../src/shared/intelligence/index.ts';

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

function makeUsage() {
  return {
    monthlyRemaining: 20,
    dailyRemaining: 80,
    providerRateLimitedUntil: null,
  };
}

test('Auto processing preference automatically selects local refinement when provider unavailable or unconsented', () => {
  const unavailablePlan = resolveProcessingPlan({
    preference: 'auto',
    externalAvailable: false,
    externalStateLabel: 'Not connected',
    consentGrantedForScope: false,
  });
  assert.equal(unavailablePlan.mode, 'local');
  if (unavailablePlan.mode === 'local') {
    assert.equal(unavailablePlan.autoFallbackToLocal, true);
  }

  const noConsentPlan = resolveProcessingPlan({
    preference: 'auto',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: false,
  });
  assert.equal(noConsentPlan.mode, 'local');
  if (noConsentPlan.mode === 'local') {
    assert.equal(noConsentPlan.autoFallbackToLocal, true);
  }

  const authorisedPlan = resolveProcessingPlan({
    preference: 'auto',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
  });
  assert.equal(authorisedPlan.mode, 'ai');
});

test('Local only never calls external AI; AI only never silently substitutes local refinement', () => {
  const localOnly = resolveProcessingPlan({
    preference: 'local_only',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
  });
  assert.equal(localOnly.mode, 'local');

  const aiOnlyNoProvider = resolveProcessingPlan({
    preference: 'ai_only',
    externalAvailable: false,
    externalStateLabel: 'Limit reached',
    consentGrantedForScope: true,
  });
  assert.equal(aiOnlyNoProvider.mode, 'blocked');
  if (aiOnlyNoProvider.mode === 'blocked') {
    assert.equal(aiOnlyNoProvider.blockReason, 'provider_unavailable');
  }

  const aiOnlyNoConsent = resolveProcessingPlan({
    preference: 'ai_only',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: false,
  });
  assert.equal(aiOnlyNoConsent.mode, 'blocked');
  if (aiOnlyNoConsent.mode === 'blocked') {
    assert.equal(aiOnlyNoConsent.blockReason, 'consent_required');
  }

  const aiOnlyReady = resolveProcessingPlan({
    preference: 'ai_only',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
  });
  assert.equal(aiOnlyReady.mode, 'ai');
});

test('Scope-bound consent invalidates on logout, account change, provider change, model change, or scope change', () => {
  const baseScope: ConsentScopeKey = {
    accountId: 'user-a',
    provider: 'groq',
    model: 'llama-3.1-8b-instant',
    dataScope: EXTERNAL_REFINEMENT_SCOPE,
  };
  const grant: ConsentGrant = {
    ...baseScope,
    grantedAtIso: '2026-12-24T00:00:00.000Z',
  };

  assert.equal(isConsentGrantValid(grant, baseScope), true);
  assert.equal(isConsentGrantValid(grant, null), false); // logout
  assert.equal(isConsentGrantValid(grant, { ...baseScope, accountId: 'user-b' }), false); // account switch
  assert.equal(isConsentGrantValid(grant, { ...baseScope, provider: 'ollama' }), false); // provider change
  assert.equal(isConsentGrantValid(grant, { ...baseScope, model: 'llama-3.3-70b-versatile' }), false); // model change
  assert.equal(isConsentGrantValid(grant, { ...baseScope, dataScope: 'policy_review' }), false); // scope change
});

test('ProviderReadinessService refreshes expired discovery cache even when a model was already resolved and coalesces concurrent refreshes', async () => {
  let calls = 0;
  let nowMs = 1_000_000;
  const mockFetch: typeof fetch = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 10));
    const model = calls === 1 ? 'llama-3.1-8b-instant' : 'llama-3.3-70b-versatile';
    return new Response(
      JSON.stringify({ data: [{ id: model, active: true }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const svc = new ProviderReadinessService({
    fetchImpl: mockFetch,
    nowFn: () => nowMs,
    cacheTtlMs: 60_000,
    errorCooldownMs: 30_000,
  });
  const cfg = makeCfg();

  // Initial discovery
  assert.equal(svc.needsDiscoveryRefresh(cfg), true);
  await svc.ensureModelsDiscovered(cfg);
  assert.equal(calls, 1);
  assert.equal(svc.needsDiscoveryRefresh(cfg), false);
  const freshSnap = svc.getReadinessSnapshot(cfg, makeUsage());
  assert.equal(freshSnap.discoveryVerified, true);
  assert.equal(freshSnap.cacheExpired, false);
  assert.equal(freshSnap.resolvedModel, 'llama-3.1-8b-instant');

  // Advance past TTL: cache is expired so refresh MUST trigger even though model string exists
  nowMs += 61_000;
  const expiredSnap = svc.getReadinessSnapshot(cfg, makeUsage());
  assert.equal(expiredSnap.cacheExpired, true);
  assert.equal(expiredSnap.discoveryVerified, false);
  assert.equal(expiredSnap.needsDiscoveryRefresh, true);

  // Concurrent refresh attempts share ONE fetch call
  await Promise.all([
    svc.ensureModelsDiscovered(cfg),
    svc.ensureModelsDiscovered(cfg),
    svc.ensureModelsDiscovered(cfg),
  ]);
  assert.equal(calls, 2);
  const refreshedSnap = svc.getReadinessSnapshot(cfg, makeUsage());
  assert.equal(refreshedSnap.discoveryVerified, true);
  assert.equal(refreshedSnap.cacheExpired, false);
  assert.equal(refreshedSnap.resolvedModel, 'llama-3.3-70b-versatile');
});

test('ProviderReadinessService respects explicit GROQ_MODEL without cold-start discovery and never switches models', async () => {
  let calls = 0;
  let nowMs = 1_000_000;
  const mockFetch: typeof fetch = async () => {
    calls += 1;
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
  const cfg = makeCfg({
    groqConfiguredModel: 'llama-3.3-70b-versatile',
    singleModelMode: true,
  });

  // Cold start with explicit model: does not force discovery
  assert.equal(svc.needsDiscoveryRefresh(cfg), false);
  assert.equal(svc.resolveModel(cfg).resolvedModel, 'llama-3.3-70b-versatile');
  assert.equal(calls, 0);

  // Once a cache exists and expires, refresh becomes eligible
  await svc.ensureModelsDiscovered(cfg);
  assert.equal(calls, 1);
  nowMs += 61_000;
  assert.equal(svc.needsDiscoveryRefresh(cfg), true);
  assert.equal(svc.resolveModel(cfg).resolvedModel, 'llama-3.3-70b-versatile');
});

test('Multilingual prompt preservation: pure Tamil and mixed Tamil-English retain Unicode verbatim without translation', () => {
  const tamilPrompt =
    'வாடிக்கையாளருக்கு புதிய திட்டம் பற்றி ஒரு சுருக்கமான மின்னஞ்சல் எழுது.\nஉள் பெயர்களை சேர்க்க வேண்டாம்.';
  const mixedPrompt =
    'React API error-ஐ debug செய்ய step by step உதவி செய்.\nDo not expose API keys.';

  const tamilScript = detectScriptInfo(tamilPrompt);
  assert.equal(tamilScript.script, 'ta');
  assert.equal(tamilScript.hasTamil, true);
  assert.equal(tamilScript.preservesOriginalLanguage, true);

  const mixedScript = detectScriptInfo(mixedPrompt);
  assert.equal(mixedScript.script, 'mixed_ta_en');
  assert.equal(mixedScript.hasTamil, true);
  assert.equal(mixedScript.hasLatin, true);

  const tamilRefined = refinePromptLocally(tamilPrompt);
  assert.equal(tamilRefined.provenanceLabel, 'Local refinement — no AI model called.');
  assert.ok(tamilRefined.improvedPrompt.includes(tamilPrompt));
  assert.ok(tamilRefined.improvedPrompt.includes('உள் பெயர்களை சேர்க்க வேண்டாம்.'));
  assert.equal(tamilRefined.tokenEstimate.estimationMethod, 'approx_unicode_chars');
  assert.equal(tamilRefined.strategy, 'content');
  assert.equal(tamilRefined.refinementDepth, 'light');

  const mixedRefined = refinePromptLocally(mixedPrompt);
  assert.ok(mixedRefined.improvedPrompt.includes(mixedPrompt));
  assert.ok(mixedRefined.improvedPrompt.includes('Do not expose API keys.'));
  assert.equal(selectRefinementStrategy(mixedPrompt).strategy, 'coding');
});

test('Result card editing recalculates estimated tokens and policy staleness detects target provider switch', () => {
  const orig = 'Draft a concise summary of customer feedback.';
  const edited = `${orig} Organize into three clear headings with bullet points and action owners.`;
  const tokensBefore = computeTokenEstimateSummary(orig, orig);
  const tokensAfter = computeTokenEstimateSummary(orig, edited);
  assert.ok(tokensAfter.refinedEstimatedTokens > tokensBefore.refinedEstimatedTokens);

  const fp = computePromptFingerprint(orig);
  // Same prompt + same provider => fresh
  assert.equal(
    isPolicyResultStale({
      resultId: 'p-1',
      resultPrompt: orig,
      resultProvider: 'openai',
      resultPromptStored: false,
      sourcePromptFingerprint: fp,
      editorPrompt: orig,
      editorProvider: 'openai',
    }),
    false
  );
  // Target AI switched from OpenAI to Anthropic => stale!
  assert.equal(
    isPolicyResultStale({
      resultId: 'p-1',
      resultPrompt: orig,
      resultProvider: 'openai',
      resultPromptStored: false,
      sourcePromptFingerprint: fp,
      editorPrompt: orig,
      editorProvider: 'anthropic',
    }),
    true
  );
});

test('RefinementResultCard clipboard failure guard never claims success on rejected writeText', () => {
  const source = fs.readFileSync('src/components/intelligence/RefinementResultCard.tsx', 'utf8');
  // Confirms setCopied(true) only follows await navigator.clipboard.writeText(text) inside try block
  assert.match(source, /await navigator\.clipboard\.writeText\(text\);\s*setCopied\(true\);/);
  // Confirms manual-copy fallback textarea is rendered when copyFailed is true
  assert.match(source, /copyFailed && \(/);
  assert.match(source, /aria-label="Manual copy text"/);
  assert.match(source, /onCopyError\?\.\(\)/);
});

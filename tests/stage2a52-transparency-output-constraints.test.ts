// Stage 2A.5.2 Regression Suite: Provider Transparency, Groq Structured Output
// Reliability, Error Sanitization, and English/Tamil Local Constraint Preservation.
// ZERO live external AI calls.

import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryDurableAccountingStore } from '../src/server/ai/durableAccounting.ts';

import {
  DEFAULT_GROQ_FREE_TIER_ALLOWLIST,
  getManagedAiConfig,
  isGroqGptOssModel,
  refineWithGroq,
} from '../src/server/managedAi.ts';
import { refineWithGroqAdapter } from '../src/server/ai/providers/groq.ts';
import {
  DEFAULT_CLOUDFLARE_MODEL,
  getMultiProviderConfig,
} from '../src/server/ai/providerRegistry.ts';
import {
  computeAdaptiveMaxOutputTokens,
  routeManagedRefinement,
} from '../src/server/ai/providerRouter.ts';
import { MultiProviderHealthTracker } from '../src/server/ai/providerHealth.ts';
import { MultiProviderQuotaManager } from '../src/server/ai/quotaManager.ts';
import { refinePromptLocally } from '../src/shared/intelligence/localRefiner.ts';
import { executePromptSubmission } from '../src/shared/intelligence/submissionRunner.ts';

const FAKE_GROQ_KEY = 'gsk_test_stage2a52_never_leak_99999';
const FAKE_CF_TOKEN = 'cf_test_stage2a52_never_leak_11111';
const VALID_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';

function mockJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

test('1. Groq GPT-OSS 120B uses max_completion_tokens, reasoning_effort=low, no raw reasoning_format, and preserves Tamil JSON', async () => {
  assert.equal(isGroqGptOssModel('openai/gpt-oss-120b'), true);
  assert.equal(isGroqGptOssModel('openai/gpt-oss-20b'), true);
  assert.equal(isGroqGptOssModel('llama-3.1-8b-instant'), false);

  let seenBody: Record<string, unknown> | null = null;
  let calls = 0;
  const tamilImproved = '12 வயது மாணவருக்கு ஒளிச்சேர்க்கையை இரண்டு அன்றாட உதாரணங்களுடன் எளிய தமிழில் விளக்கவும்.';

  const res = await refineWithGroq({
    apiKey: FAKE_GROQ_KEY,
    model: 'openai/gpt-oss-120b',
    allowlist: DEFAULT_GROQ_FREE_TIER_ALLOWLIST,
    primaryModel: 'openai/gpt-oss-120b',
    systemInstruction: 'Refine the prompt.',
    userInput: tamilImproved,
    maxOutputTokens: 720,
    fetchImpl: (async (_url, init) => {
      calls++;
      seenBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return mockJson({
        model: 'openai/gpt-oss-120b',
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                improvedPrompt: tamilImproved,
                explanation: 'இரண்டு உதாரணங்களும் எளிய தமிழ் நடையும் பாதுகாக்கப்பட்டன.',
                keyChanges: ['இரண்டு உதாரண எண்ணிக்கை பாதுகாக்கப்பட்டது'],
                targetedAspects: ['Language', 'Constraints'],
              }),
            },
          },
        ],
        usage: {
          prompt_tokens: 410,
          completion_tokens: 280,
          completion_tokens_details: { reasoning_tokens: 95 },
        },
      });
    }) as typeof fetch,
  });

  assert.equal(calls, 1);
  assert.equal(seenBody?.['max_completion_tokens'], 720);
  assert.equal(seenBody?.['max_tokens'], undefined);
  assert.equal(seenBody?.['reasoning_effort'], 'low');
  assert.equal(seenBody?.['reasoning_format'], undefined);
  assert.deepEqual(seenBody?.['response_format'], { type: 'json_object' });
  assert.equal(res.finishReason, 'stop');
  assert.equal(res.reasoningTokens, 95);
  assert.equal(res.data.improvedPrompt, tamilImproved);
});

test('2. Groq json_validate_failed with failed_generation never leaks raw JSON and is classified as invalid_output', async () => {
  const cfg = getManagedAiConfig({
    MANAGED_AI_PROVIDER: 'groq',
    GROQ_API_KEY: FAKE_GROQ_KEY,
    GROQ_MODEL: 'openai/gpt-oss-120b',
  });
  let calls = 0;
  const leakedMarker = 'PRIVATE_FAILED_GENERATION_FRAGMENT_7766';

  const res = await refineWithGroqAdapter({
    groqConfig: cfg,
    model: 'openai/gpt-oss-120b',
    systemInstruction: 'Refine the prompt.',
    userInput: 'Test prompt',
    maxOutputTokens: 720,
    fetchImpl: (async () => {
      calls++;
      return mockJson(
        {
          error: {
            message: `Failed to validate JSON. Please adjust your prompt. See 'failed_generation' for more details.`,
            type: 'invalid_request_error',
            code: 'json_validate_failed',
            failed_generation: `{"improvedPrompt":"${leakedMarker}`,
          },
        },
        400
      );
    }) as typeof fetch,
  });

  assert.equal(calls, 1);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.errorKind, 'invalid_output');
    assert.equal(res.errorCode, 'json_validate_failed');
    assert.notEqual(res.errorKind, 'quota_exhausted');
    assert.equal(res.message.includes(leakedMarker), false);
    assert.equal(res.message.includes('failed_generation'), false);
    assert.equal(res.message.includes('{'), false);
  }
});

test('3. Groq finish_reason=length classified as output_truncated with zero retries and bounded reasoning headroom', async () => {
  assert.equal(computeAdaptiveMaxOutputTokens('Short prompt', 700), 480);
  assert.equal(computeAdaptiveMaxOutputTokens('Short prompt', 900, { isGroqGptOss: true }), 720);
  assert.equal(computeAdaptiveMaxOutputTokens('word '.repeat(500), 900, { isGroqGptOss: true }), 900);

  const cfg = getManagedAiConfig({
    MANAGED_AI_PROVIDER: 'groq',
    GROQ_API_KEY: FAKE_GROQ_KEY,
    GROQ_MODEL: 'openai/gpt-oss-120b',
  });
  let calls = 0;

  const res = await refineWithGroqAdapter({
    groqConfig: cfg,
    model: 'openai/gpt-oss-120b',
    systemInstruction: 'Refine the prompt.',
    userInput: 'Test prompt',
    maxOutputTokens: 720,
    fetchImpl: (async () => {
      calls++;
      return mockJson({
        model: 'openai/gpt-oss-120b',
        choices: [{ finish_reason: 'length', message: { content: '' } }],
        usage: {
          prompt_tokens: 450,
          completion_tokens: 720,
          completion_tokens_details: { reasoning_tokens: 720 },
        },
      });
    }) as typeof fetch,
  });

  assert.equal(calls, 1);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.errorKind, 'output_truncated');
    assert.equal(res.errorCode, 'finish_reason_length');
    assert.equal(res.finishReason, 'length');
    assert.equal(res.outputTokensHint, 720);
  }
});

test('4. Groq malformed JSON and schema validation errors are distinguished cleanly', async () => {
  const cfg = getManagedAiConfig({
    MANAGED_AI_PROVIDER: 'groq',
    GROQ_API_KEY: FAKE_GROQ_KEY,
    GROQ_MODEL: 'openai/gpt-oss-120b',
  });

  const malformed = await refineWithGroqAdapter({
    groqConfig: cfg,
    model: 'openai/gpt-oss-120b',
    systemInstruction: 'Refine.',
    userInput: 'Hi',
    maxOutputTokens: 720,
    fetchImpl: (async () =>
      mockJson({
        model: 'openai/gpt-oss-120b',
        choices: [{ finish_reason: 'stop', message: { content: 'not valid json' } }],
      })) as typeof fetch,
  });
  assert.equal(malformed.ok, false);
  if (!malformed.ok) assert.equal(malformed.errorCode, 'malformed_json');

  const schemaFail = await refineWithGroqAdapter({
    groqConfig: cfg,
    model: 'openai/gpt-oss-120b',
    systemInstruction: 'Refine.',
    userInput: 'Hi',
    maxOutputTokens: 720,
    fetchImpl: (async () =>
      mockJson({
        model: 'openai/gpt-oss-120b',
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify({ improvedPrompt: 'Missing other required fields' }) },
          },
        ],
      })) as typeof fetch,
  });
  assert.equal(schemaFail.ok, false);
  if (!schemaFail.ok) assert.equal(schemaFail.errorCode, 'schema_validation_failed');
});

test('5. Router sanitizes raw provider errors across attempts and fallbackReason before returning', async () => {
  const cfg = getMultiProviderConfig({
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

  const rawLeak = `{"error":{"code":"json_validate_failed","failed_generation":"secret_payload"}}`;
  const res = await routeManagedRefinement(
    {
      prompt: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
      systemInstruction: 'Refine.',
      userInput: 'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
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
        errorKind: 'quota_exhausted',
        isDailyExhaustion: true,
        statusCode: 429,
        message: 'Cloudflare daily quota exhausted.',
        durationMs: 120,
      }),
      groqCall: async () => ({
        ok: false,
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        errorKind: 'invalid_output',
        errorCode: 'json_validate_failed',
        statusCode: 502,
        message: rawLeak,
        durationMs: 85,
      }),
    }
  );

  assert.equal(res.outcome, 'success');
  if (res.outcome === 'success') {
    assert.equal(res.provider, 'local');
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.attempts.length, 2);
    assert.equal(res.attempts[0].provider, 'cloudflare');
    assert.equal(res.attempts[1].provider, 'groq');
    assert.equal(JSON.stringify(res.attempts).includes('failed_generation'), false);
    assert.equal((res.fallbackReason ?? '').includes('failed_generation'), false);
    assert.equal((res.fallbackReason ?? '').includes('{'), false);
  }
});

test('6. submissionRunner exposes exact provenance-backed labels and sanitized ordered attempts', async () => {
  const cfOut = await executePromptSubmission({
    promptText: 'Explain osmosis clearly.',
    preference: 'ai_only',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
    targetAi: 'gemini',
    strategyOverride: 'auto',
    policyCheckEnabled: false,
    signal: new AbortController().signal,
    executeExternalRefine: async () => ({
      ok: true,
      status: 200,
      refinementProvider: 'cloudflare',
      refinementModel: DEFAULT_CLOUDFLARE_MODEL,
      improvedPrompt: 'Explain osmosis simply for a beginner.',
      explanation: 'Clarified audience.',
      keyChanges: ['Added clarity'],
      attempts: [{ provider: 'cloudflare', model: DEFAULT_CLOUDFLARE_MODEL, status: 'success', durationMs: 420 }],
    }),
    executeServerPolicyCheck: async () => null,
  });
  assert.equal(cfOut.outcome, 'result');
  if (cfOut.outcome === 'result') {
    assert.equal(cfOut.result.refinementEngineLabel, 'Gemma 4 / Cloudflare');
    assert.equal(cfOut.result.targetProfile.id, 'gemini');
    assert.equal(cfOut.result.providerAttempts?.[0]?.provider, 'cloudflare');
  }

  const groqOut = await executePromptSubmission({
    promptText: 'Explain osmosis clearly.',
    preference: 'ai_only',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
    targetAi: 'openai',
    strategyOverride: 'auto',
    policyCheckEnabled: false,
    signal: new AbortController().signal,
    executeExternalRefine: async () => ({
      ok: true,
      status: 200,
      refinementProvider: 'groq',
      refinementModel: 'openai/gpt-oss-120b',
      fallbackUsed: true,
      fallbackReason: 'Primary timed out.',
      improvedPrompt: 'Explain osmosis simply for a beginner.',
      explanation: 'Clarified audience.',
      keyChanges: ['Added clarity'],
      attempts: [
        { provider: 'cloudflare', model: DEFAULT_CLOUDFLARE_MODEL, status: 'failed', reason: '{"failed_generation":"secret"}' },
        { provider: 'groq', model: 'openai/gpt-oss-120b', status: 'success', durationMs: 310 },
      ],
    }),
    executeServerPolicyCheck: async () => null,
  });
  assert.equal(groqOut.outcome, 'result');
  if (groqOut.outcome === 'result') {
    assert.equal(groqOut.result.refinementEngineLabel, 'GPT-OSS 120B / Groq');
    assert.equal(groqOut.result.providerAttempts?.length, 2);
    assert.equal(groqOut.result.providerAttempts?.[0]?.reason?.includes('failed_generation'), false);
  }
});

test('7. Local constraint preservation: Tamil two everyday examples NEVER downgraded to one example', () => {
  const prompt = '12 வயது மாணவருக்கு ஒளிச்சேர்க்கையை இரண்டு அன்றாட உதாரணங்கள் கொடுத்து எளிய தமிழில் விளக்கவும்.';
  const res = refinePromptLocally(prompt);
  assert.equal(res.improvedPrompt.includes('இரண்டு அன்றாட உதாரணங்கள்'), true);
  assert.equal(res.improvedPrompt.includes('ஒரு உதாரணத்துடன்'), false);
  assert.equal(res.improvedPrompt.includes('ஒரு அன்றாட உதாரணத்துடன்'), false);

  const introPrompt = 'ஒளிச்சேர்க்கை என்றால் என்ன? இரண்டு அன்றாட உதாரணங்களுடன் எளிய தமிழில் விளக்கவும்.';
  const introRes = refinePromptLocally(introPrompt);
  assert.equal(introRes.improvedPrompt.includes('இரண்டு அன்றாட உதாரணங்களுடன்'), true);
  assert.equal(introRes.improvedPrompt.includes('ஒரு உதாரணத்துடன்'), false);
});

test('8. Local constraint preservation: English example counts, exclusions, limits, audience, language, budget, and free tools', () => {
  const twoExamples = refinePromptLocally('Explain gravity to a 10-year-old using exactly two everyday examples.');
  assert.equal(twoExamples.improvedPrompt.includes('two everyday examples'), true);
  assert.equal(twoExamples.improvedPrompt.includes('one relatable everyday example'), false);
  assert.equal(twoExamples.improvedPrompt.includes('one clear, relatable example'), false);

  const noExamples = refinePromptLocally('Explain recursion for a beginner with no examples.');
  assert.equal(noExamples.improvedPrompt.includes('no examples'), true);
  assert.equal(noExamples.improvedPrompt.includes('one relatable everyday example'), false);
  assert.equal(noExamples.improvedPrompt.includes('a clear everyday example'), false);

  const wordCap = refinePromptLocally('Explain inflation to students in at most 60 words without jargon in English.');
  assert.equal(wordCap.improvedPrompt.includes('at most 60 words'), true);
  assert.equal(wordCap.improvedPrompt.includes('without jargon'), true);

  const sentenceCap = refinePromptLocally('Explain DNA in two sentences for a high-school student.');
  assert.equal(sentenceCap.improvedPrompt.includes('two sentences'), true);

  const freeToolsApp = refinePromptLocally('Help me build a personal productivity app using only free tools under ₹0 budget with no external dependencies.');
  assert.equal(freeToolsApp.improvedPrompt.includes('free tools'), true);
  assert.equal(freeToolsApp.improvedPrompt.includes('₹0'), true);
  assert.equal(/open[-\s]?source/i.test(freeToolsApp.improvedPrompt), false);

  const tamilFreeTools = refinePromptLocally('மாணவர்களுக்கான ஒரு செயலியை இலவச கருவிகள் மட்டும் பயன்படுத்தி பட்ஜெட் இல்லை என்ற நிபந்தனையுடன் உருவாக்க உதவவும்.');
  assert.equal(tamilFreeTools.improvedPrompt.includes('இலவச கருவிகள்'), true);
  assert.equal(/open[-\s]?source|திறந்த மூல/i.test(tamilFreeTools.improvedPrompt), false);
});

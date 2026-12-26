import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { buildKnowledgeGuidedRefinementInstructions } from '../src/server/providers.ts';
import {
  analyzePromptIntent,
  buildRecommendedAiHint,
  executePromptSubmission,
  refinePromptLocally,
} from '../src/shared/intelligence/index.ts';

const REGRESSION_PROMPTS = [
  'Who is Kanchi Mahaswamigal?',
  'Explain Advaita Vedanta to a 10-year-old.',
  'Help me understand maths.',
  'Build a personal finance app for Indian users. I have no coding experience and a zero budget.',
  'அத்வைதம் என்றால் என்ன? எளிமையாக விளக்கவும்.',
  'தமிழில் ஒரு சிறுகதை எழுத வேண்டும். குழந்தைகளுக்கு புரியும் வகையில் இருக்க வேண்டும்.',
  'Translate this sentence into Tamil: Knowledge is power.',
  'Fix my React login error without changing the database.',
  'React application-ல் login error வருகிறது. Database-ஐ மாற்ற வேண்டாம்.',
  'Summarize the following text in exactly three bullet points.',
] as const;

test('Stage 2A.3: No regression test prompts are hardcoded inside production intelligence files', () => {
  for (const file of [
    'src/shared/intelligence/intentAnalyzer.ts',
    'src/shared/intelligence/localRefiner.ts',
    'src/shared/intelligence/strategySelector.ts',
    'src/shared/intelligence/multilingual.ts',
  ]) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /Kanchi|Mahaswamigal|Advaita Vedanta|Knowledge is power|personal finance app|அத்வைதம் என்றால் என்ன/i, `Found hardcoded prompt string in ${file}`);
  }
});

test('Stage 2A.3: All 10 regression prompts — meaningful refinement, Tamil naturalness, constraints, translation, no-change, and honest uncertainty', () => {
  // 1) Concise respectful introduction, zero controversies
  const p1 = refinePromptLocally(REGRESSION_PROMPTS[0]);
  assert.equal(p1.refinementDepth, 'light');
  assert.match(p1.improvedPrompt, /Kanchi Mahaswamigal/);
  assert.match(p1.improvedPrompt, /concise, respectful introduction/i);
  assert.doesNotMatch(p1.improvedPrompt, /controvers|specify if applicable/i);

  // 2) Child-friendly philosophy explanation, zero controversies
  const p2 = refinePromptLocally(REGRESSION_PROMPTS[1]);
  assert.equal(p2.refinementDepth, 'light');
  assert.ok(p2.detectedTasks?.includes('spiritual_philosophical_cultural'));
  assert.match(p2.improvedPrompt, /age-appropriate|example/i);
  assert.doesNotMatch(p2.improvedPrompt, /controvers|specify if applicable/i);

  // 3) Broad learning request shaped into actionable beginner structure
  const p3 = refinePromptLocally(REGRESSION_PROMPTS[2]);
  assert.ok(p3.detectedTasks?.includes('learning_education'));
  assert.notEqual(p3.improvedPrompt, REGRESSION_PROMPTS[2]);
  assert.match(p3.improvedPrompt, /plain language/i);
  assert.match(p3.improvedPrompt, /practice questions/i);

  // 4) Complex app-building prompt preserves Indian users, no coding experience, zero budget
  const p4 = refinePromptLocally(REGRESSION_PROMPTS[3]);
  assert.equal(p4.refinementDepth, 'detailed');
  assert.ok(p4.detectedTasks?.includes('coding_debugging'));
  assert.match(p4.improvedPrompt, /Indian users/i);
  assert.match(p4.improvedPrompt, /no coding experience/i);
  assert.match(p4.improvedPrompt, /zero-budget|free/i);
  assert.doesNotMatch(p4.improvedPrompt, /specify if applicable/i);

  // 5) Multi-sentence Tamil concept question — meaningfully refined in NATURAL Tamil, NO English boilerplate
  const p5 = refinePromptLocally(REGRESSION_PROMPTS[4]);
  assert.equal(p5.isNoChange, false);
  assert.notEqual(p5.improvedPrompt, REGRESSION_PROMPTS[4], 'Tamil multi-sentence prompt must be meaningfully refined');
  assert.ok(p5.detectedTasks?.includes('spiritual_philosophical_cultural'));
  assert.match(p5.improvedPrompt, /அத்வைதம் என்றால் என்ன/);
  assert.match(p5.improvedPrompt, /எளிய தமிழில்/);
  assert.match(p5.improvedPrompt, /உதாரணத்துடன்/);
  // Must NOT append English boilerplate to a pure Tamil prompt
  assert.doesNotMatch(p5.improvedPrompt, /[A-Za-z]{4,}/, 'Pure Tamil prompt must not contain English boilerplate words');
  assert.match(p5.explanation, /[\u0B80-\u0BFF]/, 'Explanation for pure Tamil prompt must be in Tamil');

  // 6) Tamil creative children's story — NOT misclassified as translation, refined in natural Tamil
  const p6 = refinePromptLocally(REGRESSION_PROMPTS[5]);
  assert.ok(!p6.detectedTasks?.includes('translation'), '“தமிழில்” story request must NOT be classified as translation');
  assert.ok(p6.detectedTasks?.includes('creative_work'));
  assert.notEqual(p6.improvedPrompt, REGRESSION_PROMPTS[5]);
  assert.match(p6.improvedPrompt, /குழந்தைகள்/);
  assert.match(p6.improvedPrompt, /சிறுகதை/);
  assert.doesNotMatch(p6.improvedPrompt, /[A-Za-z]{4,}/, 'Pure Tamil creative prompt must not contain English boilerplate');
  assert.match(p6.explanation, /[\u0B80-\u0BFF]/);

  // 7) Clear complete translation prompt -> honest no_change message
  const p7 = refinePromptLocally(REGRESSION_PROMPTS[6]);
  assert.ok(p7.detectedTasks?.includes('translation'));
  assert.equal(p7.refinementDepth, 'no_change');
  assert.equal(p7.isNoChange, true);
  assert.equal(p7.improvedPrompt, REGRESSION_PROMPTS[6]);
  assert.equal(p7.explanation, 'Your prompt is already clear. No changes needed.');

  // 8) English React debugging preserving database exclusion without duplicate fragments
  const p8 = refinePromptLocally(REGRESSION_PROMPTS[7]);
  assert.ok(p8.detectedTasks?.includes('coding_debugging'));
  assert.match(p8.improvedPrompt, /without changing the database/i);
  assert.match(p8.improvedPrompt, /root causes|debugging/i);

  // 9) Mixed Tamil-English debugging — keeps technical terms in English, preserves Database constraint, natural mixed refinement
  const p9 = refinePromptLocally(REGRESSION_PROMPTS[8]);
  assert.ok(p9.detectedTasks?.includes('coding_debugging'));
  assert.equal(p9.scriptInfo.script, 'mixed_ta_en');
  assert.match(p9.improvedPrompt, /React/);
  assert.match(p9.improvedPrompt, /login error/);
  assert.match(p9.improvedPrompt, /Database-ஐ மாற்ற வேண்டாம்/);
  assert.match(p9.improvedPrompt, /[\u0B80-\u0BFF]/);
  assert.doesNotMatch(p9.improvedPrompt, /Provide clean, working guidance/i, 'Must not append English boilerplate block');
  assert.match(p9.explanation, /[\u0B80-\u0BFF]/);

  // 10) Summarize missing source text -> clarification_needed, preserves "three bullet points", never invents text
  const p10 = refinePromptLocally(REGRESSION_PROMPTS[9]);
  assert.ok(p10.detectedTasks?.includes('summarisation'));
  assert.equal(p10.refinementDepth, 'clarification_needed');
  assert.ok(p10.clarificationQuestions && p10.clarificationQuestions.length > 0);
  const a10 = analyzePromptIntent(REGRESSION_PROMPTS[9]);
  assert.ok(a10.constraints.some((c) => /three bullet points/i.test(c)), 'Word-number constraint must be preserved');
  assert.equal(p10.improvedPrompt, REGRESSION_PROMPTS[9]);
});

test('Stage 2A.3: Transparent task-based recommendations include alternative AI, approx tokens, and honest disclaimer (zero invented prices)', () => {
  const codingRec = buildRecommendedAiHint('auto', 'coding', {
    primaryTask: 'coding_debugging',
    approxPromptTokens: 42,
    hasTamil: false,
  });
  assert.equal(codingRec.label, 'Claude');
  assert.equal(codingRec.alternativeLabel, 'ChatGPT / GPT');
  assert.equal(codingRec.approxPromptTokens, 42);
  assert.match(codingRec.dataNote ?? '', /not a verified model benchmark/i);

  const taRec = buildRecommendedAiHint('auto', 'concise', {
    primaryTask: 'spiritual_philosophical_cultural',
    approxPromptTokens: 30,
    hasTamil: true,
  });
  assert.ok(taRec.alternativeLabel);
  assert.match(taRec.reason, /varies by exact model version/i);
});

test('Stage 2A.3: Mocked AI refinement receives language-matched instructions and forwards recommendations across all 10 prompts', async () => {
  for (const prompt of REGRESSION_PROMPTS) {
    const guided = buildKnowledgeGuidedRefinementInstructions({
      prompt,
      action: 'improve',
      style: 'structured',
      targetProvider: 'generic',
      targetModel: 'general-chat',
      targetMode: 'profile',
    });

    assert.match(guided.systemInstruction, /NEVER answer[/]perform the task/i);
    assert.match(guided.systemInstruction, /Preserve intent, explicit constraints/i);
    const language = analyzePromptIntent(prompt).language.script;
    const languageLabel = language === 'ta' ? 'Tamil' : language === 'mixed_ta_en' ? 'Mixed Ta+En' : 'English';
    assert.ok(guided.systemInstruction.includes('Lang:' + languageLabel));

    const outcome = await executePromptSubmission({
      promptText: prompt,
      preference: 'ai_only',
      externalAvailable: true,
      externalStateLabel: 'Available',
      consentGrantedForScope: true,
      targetAi: 'auto',
      strategyOverride: 'auto',
      policyCheckEnabled: false,
      signal: new AbortController().signal,
      executeExternalRefine: async () => ({
        ok: true,
        status: 200,
        improvedPrompt: prompt,
        explanation:
          guided.refinementDepth === 'no_change'
            ? 'Your prompt is already clear. No changes needed.'
            : 'Mocked AI refinement.',
        keyChanges: ['Preserved intent and constraints.'],
        refinementModel: 'mock-model',
        detectedTasks: guided.detectedTasks,
        refinementDepth: guided.refinementDepth,
        knowledgeBaseVersion: guided.knowledgeBaseVersion,
        detectionMethod: guided.detectionMethod,
      }),
      executeServerPolicyCheck: async () => null,
    });

    assert.equal(outcome.outcome, 'result');
    if (outcome.outcome === 'result') {
      assert.equal(outcome.result.provenance, 'ai_refined');
      assert.equal(outcome.result.knowledgeBaseVersion, guided.knowledgeBaseVersion);
      assert.ok(outcome.result.recommendedAi?.label);
      assert.ok(outcome.result.recommendedAi?.alternativeLabel);
      assert.ok((outcome.result.recommendedAi?.approxPromptTokens ?? 0) > 0);
      assert.match(outcome.result.recommendedAi?.dataNote ?? '', /not a verified/i);
    }
  }
});

test('Stage 2A.3: Shared intelligence modules remain zero-dependency and Chrome-extension compatible', () => {
  for (const file of [
    'src/shared/intelligence/multilingual.ts',
    'src/shared/intelligence/intentAnalyzer.ts',
    'src/shared/intelligence/localRefiner.ts',
    'src/shared/intelligence/strategySelector.ts',
    'src/shared/intelligence/submissionRunner.ts',
  ]) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      content,
      /from ['"](react|express|firebase|firebase-admin|pg|drizzle-orm|zod|node:)/,
      `Disallowed dependency in ${file}`
    );
  }
});

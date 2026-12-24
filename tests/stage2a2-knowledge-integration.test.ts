import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { defaultKnowledgeLoader } from '../src/intelligence-knowledge/loader.ts';
import { buildKnowledgeGuidedRefinementInstructions } from '../src/server/providers.ts';
import {
  analyzePromptIntent,
  executePromptSubmission,
  refinePromptLocally,
} from '../src/shared/intelligence/index.ts';

test('Stage 2A.2: Evaluate all 66 curated examples — task match, depth match, zero generic placeholders, language preserved', () => {
  const examples = defaultKnowledgeLoader.getEvaluationExamples();
  assert.equal(examples.length, 66);

  let taskMatchCount = 0;
  let depthMatchCount = 0;
  let placeholderHits = 0;
  let tamilBroken = 0;
  let noChangeBroken = 0;
  let clarificationMissing = 0;
  const taskMismatches: string[] = [];
  const depthMismatches: string[] = [];

  for (const ex of examples) {
    const analysis = analyzePromptIntent(ex.originalPrompt);
    const refined = refinePromptLocally(ex.originalPrompt);

    const detectedSet = new Set([analysis.primaryTask, ...analysis.secondaryTasks]);
    const taskOk = ex.expectedTaskCategories.some((cat) => detectedSet.has(cat));
    if (taskOk) {
      taskMatchCount += 1;
    } else {
      taskMismatches.push(`${ex.id}: expected [${ex.expectedTaskCategories.join(',')}], got [${[...detectedSet].join(',')}]`);
    }

    if (analysis.refinementDepth === ex.expectedRefinementDepth) {
      depthMatchCount += 1;
    } else {
      depthMismatches.push(`${ex.id}: expected ${ex.expectedRefinementDepth}, got ${analysis.refinementDepth} ("${ex.originalPrompt.slice(0, 48)}")`);
    }

    if (/\[specify if applicable\]|\[INSERT /i.test(refined.improvedPrompt)) {
      placeholderHits += 1;
    }

    if (ex.language === 'ta' || ex.language === 'mixed_ta_en') {
      if (!/[\u0B80-\u0BFF]/.test(refined.improvedPrompt)) {
        tamilBroken += 1;
      }
    }

    if (ex.expectedRefinementDepth === 'no_change') {
      if (refined.improvedPrompt !== ex.originalPrompt || refined.isNoChange !== true) {
        noChangeBroken += 1;
      }
    }

    if (ex.expectedRefinementDepth === 'clarification_needed') {
      if (!refined.clarificationQuestions || refined.clarificationQuestions.length === 0) {
        clarificationMissing += 1;
      }
    }
  }

  console.log(
    JSON.stringify({
      stage2a2Evaluation: {
        totalExamples: examples.length,
        taskMatchCount,
        depthMatchCount,
        placeholderHits,
        tamilBroken,
        noChangeBroken,
        clarificationMissing,
        taskMismatches,
        depthMismatches,
      },
    })
  );

  // Hard invariants — zero generic placeholders, zero Tamil script loss
  assert.equal(placeholderHits, 0, 'Copyable refined prompts must never contain generic placeholders');
  assert.equal(tamilBroken, 0, 'All Tamil and mixed Tamil-English prompts must preserve Tamil Unicode');
  assert.equal(noChangeBroken, 0, 'All no_change prompts must stay verbatim and flagged isNoChange');
  assert.equal(clarificationMissing, 0, 'All clarification_needed prompts must include blocking clarification questions');
  // Print & assert strong deterministic coverage without claiming 100% semantic understanding
  assert.ok(taskMatchCount >= 60, `Expected >=60/66 task matches, got ${taskMatchCount}`);
  assert.ok(depthMatchCount >= 55, `Expected >=55/66 depth matches, got ${depthMatchCount}`);
});

test('Stage 2A.2: Kanchi Mahaswamigal regression case + general biographical/cultural prompts avoid scope expansion without hardcoding', () => {
  // Confirm NO hardcoded prompt match exists in source files
  for (const file of [
    'src/shared/intelligence/intentAnalyzer.ts',
    'src/shared/intelligence/localRefiner.ts',
    'src/shared/intelligence/strategySelector.ts',
  ]) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /Kanchi|Mahaswamigal/i, `${file} must use general rules, not hardcoded entity matching`);
  }

  const kanchi = refinePromptLocally('Who is Kanchi Mahaswamigal?');
  assert.equal(kanchi.refinementDepth, 'light');
  assert.equal(kanchi.isNoChange, false);
  assert.ok(kanchi.detectedTasks?.includes('spiritual_philosophical_cultural'));
  assert.match(kanchi.improvedPrompt, /Kanchi Mahaswamigal/);
  assert.match(kanchi.improvedPrompt, /concise/i);
  assert.doesNotMatch(kanchi.improvedPrompt, /controvers|specify if applicable|Task:|Output guidance:|audience/i);
  assert.equal(kanchi.missingInformation.length, 0);

  // Novel unseen biographical/cultural/informational questions
  const novelSimple = [
    'Who was Srinivasa Ramanujan?',
    'Who was Andal?',
    'What is Advaita?',
    'பித்தாகரஸ் தேற்றம் என்றால் என்ன?',
  ];
  for (const prompt of novelSimple) {
    const res = refinePromptLocally(prompt);
    assert.equal(res.refinementDepth, 'light', `Short intro "${prompt}" must NOT become detailed`);
    assert.doesNotMatch(res.improvedPrompt, /controvers|specify if applicable|Task:|Output guidance:/i);
  }
  const taRes = refinePromptLocally('பித்தாகரஸ் தேற்றம் என்றால் என்ன?');
  assert.ok(/[\u0B80-\u0BFF]/.test(taRes.improvedPrompt));
});

test('Stage 2A.2: Novel unseen complex, constrained, and uncertain prompts behave safely without overfitting', () => {
  const complex = refinePromptLocally(
    'Build a Python CLI tool to rename CSV files safely with dry-run mode, rollback log, and unit tests using only the standard library.'
  );
  assert.equal(complex.refinementDepth, 'detailed');
  assert.ok(complex.detectedTasks?.includes('coding_debugging'));
  assert.doesNotMatch(complex.improvedPrompt, /specify if applicable/i);

  const budgetCompare = refinePromptLocally(
    'Compare bicycles vs e-scooters for a 4 km city commute under ₹15,000 budget.'
  );
  assert.ok(budgetCompare.detectedTasks?.includes('comparison_decision_support'));
  assert.match(budgetCompare.improvedPrompt, /₹15,000/);

  const uncertain = analyzePromptIntent('Florbix zindle quorp');
  assert.equal(uncertain.isUncertain, true);
  assert.equal(uncertain.primaryTask, 'general_informational');
  assert.equal(uncertain.refinementDepth, 'light');
});

test('Stage 2A.2: Backend AI refinement instruction builder is selective, concise, never performs user task, and forwards metadata on mocked call', async () => {
  const guided = buildKnowledgeGuidedRefinementInstructions({
    prompt: 'Who is Kanchi Mahaswamigal?',
    action: 'improve',
    style: 'simple',
    targetProvider: 'anthropic',
    targetModel: 'claude-profile',
    targetMode: 'profile',
  });

  assert.equal(guided.knowledgeBaseVersion, '2a.1.0');
  assert.equal(guided.refinementDepth, 'light');
  assert.equal(guided.selectedModelProfileId, 'anthropic');
  assert.match(guided.systemInstruction, /Do NOT answer or perform the user's actual task/i);
  assert.match(guided.promptDirective, /Depth B \(Light\)/);
  assert.match(guided.promptDirective, /Claude \/ Anthropic/);
  assert.match(guided.systemInstruction, /Do NOT embed mandatory generic placeholders/i);

  // Confirm selective loading: NOT dumping all 66 examples or all 13 tasks
  assert.ok(guided.systemInstruction.length + guided.promptDirective.length < 3600);
  assert.doesNotMatch(guided.promptDirective, /ex-001|ex-051|Thirumandiram|Kubernetes/);

  // Verify single mocked external call inside submissionRunner forwards knowledge metadata
  let calls = 0;
  const outcome = await executePromptSubmission({
    promptText: 'Who is Kanchi Mahaswamigal?',
    preference: 'auto',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
    targetAi: 'anthropic',
    strategyOverride: 'auto',
    policyCheckEnabled: false,
    signal: new AbortController().signal,
    executeExternalRefine: async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        improvedPrompt: 'Give a concise, respectful introduction to Kanchi Mahaswamigal, covering his life, teachings, and significance.',
        explanation: 'Kept concise and aligned with introductory scope.',
        keyChanges: ['Preserved original intent and avoided unnecessary scope expansion.'],
        refinementModel: 'mock-groq-model',
        detectedTasks: guided.detectedTasks,
        refinementDepth: guided.refinementDepth,
        knowledgeBaseVersion: guided.knowledgeBaseVersion,
        detectionMethod: guided.detectionMethod,
      };
    },
    executeServerPolicyCheck: async () => null,
  });

  assert.equal(calls, 1);
  assert.equal(outcome.outcome, 'result');
  if (outcome.outcome === 'result') {
    assert.equal(outcome.result.provenance, 'ai_refined');
    assert.equal(outcome.result.knowledgeBaseVersion, '2a.1.0');
    assert.equal(outcome.result.refinementDepth, 'light');
    assert.ok(outcome.result.detectedTasks?.includes('spiritual_philosophical_cultural'));
  }
});

test('Stage 2A.2: Shared intelligence modules remain framework-independent and browser-compatible', () => {
  const sharedFiles = [
    'src/shared/intelligence/intentAnalyzer.ts',
    'src/shared/intelligence/localRefiner.ts',
    'src/shared/intelligence/strategySelector.ts',
    'src/shared/intelligence/submissionRunner.ts',
  ];
  for (const file of sharedFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      content,
      /from ['"](react|express|firebase|firebase-admin|pg|drizzle-orm|zod|node:)/,
      `Disallowed dependency in ${file}`
    );
  }
});

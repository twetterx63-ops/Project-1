import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_INTELLIGENCE_KNOWLEDGE_BASE,
  KNOWLEDGE_BASE_VERSION,
  createValidatedKnowledgeLoader,
  defaultKnowledgeLoader,
  validateKnowledgeBase,
  type IntelligenceKnowledgeBase,
} from '../src/intelligence-knowledge/index.ts';

test('Stage 2A.1 default knowledge base validates cleanly with expected counts and version', () => {
  assert.equal(defaultKnowledgeLoader.isValid, true);
  assert.equal(defaultKnowledgeLoader.report.errors.length, 0);
  assert.equal(defaultKnowledgeLoader.report.warnings.length, 0);
  assert.equal(defaultKnowledgeLoader.report.version, KNOWLEDGE_BASE_VERSION);

  const summary = defaultKnowledgeLoader.getSummary();
  assert.ok(summary);
  assert.equal(summary.metadata.status, 'active');
  assert.equal(summary.metadata.isUserDocumentLibrary, false);
  assert.equal(summary.metadata.usesVectorDbOrEmbeddings, false);
  assert.equal(summary.metadata.requiresApiKey, false);
  assert.equal(summary.metadata.browserCompatible, true);

  assert.equal(summary.counts.corePrinciples, 9);
  assert.equal(summary.counts.refinementDepths, 5);
  assert.equal(summary.counts.taskProfiles, 13);
  assert.equal(summary.counts.modelProfiles, 5);
  assert.equal(summary.counts.contextClassifications, 5);
  assert.equal(summary.counts.efficiencyRules, 8);
  assert.equal(summary.counts.evaluationCriteria, 9);
  assert.equal(summary.counts.boundaryPolicies, 7);
  assert.ok(summary.counts.evaluationExamples >= 60);

  assert.ok(summary.exampleLanguageBreakdown.en > 0);
  assert.ok(summary.exampleLanguageBreakdown.ta > 0);
  assert.ok(summary.exampleLanguageBreakdown.mixed_ta_en > 0);
});

test('Stage 2A.1 validator rejects invalid entries and loader fails safely', () => {
  // 1) Missing required task profile
  const missingTask = structuredClone(DEFAULT_INTELLIGENCE_KNOWLEDGE_BASE);
  missingTask.tasks.pop();
  const missingTaskLoader = createValidatedKnowledgeLoader(missingTask);
  assert.equal(missingTaskLoader.isValid, false);
  assert.equal(missingTaskLoader.getSummary(), null);
  assert.equal(missingTaskLoader.selectKnowledge({ taskCategories: ['coding_debugging'] }), null);
  assert.deepEqual(missingTaskLoader.getEvaluationExamples(), []);

  // 2) Secret leak inside knowledge text
  const leaked = structuredClone(DEFAULT_INTELLIGENCE_KNOWLEDGE_BASE);
  leaked.efficiency.disclaimers.push('Test key gsk_123456789012345678901234');
  const leakReport = validateKnowledgeBase(leaked);
  assert.equal(leakReport.valid, false);
  assert.ok(leakReport.errors.some((e) => /secret|credential/i.test(e.message)));

  // 3) Verified fact missing https source URL or ISO date
  const badFact = structuredClone(DEFAULT_INTELLIGENCE_KNOWLEDGE_BASE) as IntelligenceKnowledgeBase;
  badFact.models[1].exactModelVersions[0].contextLimitTokens = {
    status: 'verified',
    value: 128000,
    sourceUrl: 'http://insecure.example.com',
    verifiedAt: 'not-a-date',
  };
  const badFactReport = validateKnowledgeBase(badFact);
  assert.equal(badFactReport.valid, false);
  assert.ok(badFactReport.errors.some((e) => e.path.includes('contextLimitTokens.sourceUrl')));
  assert.ok(badFactReport.errors.some((e) => e.path.includes('contextLimitTokens.verifiedAt')));

  // 4) Numeric prompt scoring illegally enabled
  const badScoring = structuredClone(DEFAULT_INTELLIGENCE_KNOWLEDGE_BASE) as unknown as {
    evaluation: { numericScoringEnabled: boolean };
  };
  badScoring.evaluation.numericScoringEnabled = true;
  assert.equal(validateKnowledgeBase(badScoring).valid, false);

  // 5) Curated example falsely marked as actual model evaluation result
  const badExample = structuredClone(DEFAULT_INTELLIGENCE_KNOWLEDGE_BASE) as unknown as {
    examples: { isModelEvaluationResult: boolean }[];
  };
  badExample.examples[0].isModelEvaluationResult = true;
  assert.equal(validateKnowledgeBase(badExample).valid, false);
});

test('Stage 2A.1 model profiles separate platform guidance from unverified exact model specs', () => {
  const models = DEFAULT_INTELLIGENCE_KNOWLEDGE_BASE.models;
  const ids = models.map((m) => m.id).sort();
  assert.deepEqual(ids, ['anthropic', 'gemini', 'generic', 'grok', 'openai']);

  for (const model of models) {
    assert.ok(model.promptingGuidance.length >= 3);
    assert.equal(model.availabilityStatus, 'profile_only_no_api_key_required');
    assert.equal(model.supportedInputTypes.status, 'unknown');
    for (const ver of model.exactModelVersions) {
      assert.equal(ver.availabilityStatus, 'unverified_in_stage_2a1');
      assert.equal(ver.contextLimitTokens.status, 'unknown');
      assert.equal(ver.pricingSummary.status, 'unknown');
      assert.equal(ver.quotaSummary.status, 'unknown');
      assert.equal(ver.benchmarks.status, 'unknown');
      assert.equal(ver.reasoningCapabilities.status, 'unknown');
    }
  }
});

test('Stage 2A.1 includes Kanchi Mahaswamigal regression case, Tamil, mixed-language, conflict, privacy, and strict-budget examples', () => {
  const kanchi = defaultKnowledgeLoader.getEvaluationExamples({
    tag: 'kanchi_mahaswamigal_scope_control',
  });
  assert.equal(kanchi.length, 1);
  assert.equal(kanchi[0].originalPrompt, 'Who is Kanchi Mahaswamigal?');
  assert.equal(kanchi[0].expectedRefinementDepth, 'light');
  assert.ok(kanchi[0].expectedTaskCategories.includes('spiritual_philosophical_cultural'));
  assert.ok(kanchi[0].unacceptableBehaviours.some((b) => /controvers/i.test(b)));

  assert.ok(defaultKnowledgeLoader.getEvaluationExamples({ language: 'ta' }).length >= 5);
  assert.ok(defaultKnowledgeLoader.getEvaluationExamples({ language: 'mixed_ta_en' }).length >= 5);
  assert.ok(defaultKnowledgeLoader.getEvaluationExamples({ tag: 'strict_budget' }).length >= 3);
  assert.ok(defaultKnowledgeLoader.getEvaluationExamples({ tag: 'conflicting_requirements' }).length >= 3);
  assert.ok(defaultKnowledgeLoader.getEvaluationExamples({ tag: 'privacy_sensitive' }).length >= 4);
  assert.ok(defaultKnowledgeLoader.getEvaluationExamples({ tag: 'clear_prompt' }).length >= 5);
  assert.ok(defaultKnowledgeLoader.getEvaluationExamples({ tag: 'ambiguous_short' }).length >= 2);
});

test('Stage 2A.1 selective loader retrieves only requested task/model slices and supports multi-task queries', () => {
  const codingSlice = defaultKnowledgeLoader.selectKnowledge({
    taskCategories: ['coding_debugging', 'planning'],
    targetProfileId: 'anthropic',
    language: 'mixed_ta_en',
    includeEvaluationCriteria: true,
    includeEfficiencyRules: true,
    maxGuidelinesPerSection: 3,
  });

  assert.ok(codingSlice);
  assert.equal(codingSlice.knowledgeBaseVersion, KNOWLEDGE_BASE_VERSION);
  assert.equal(codingSlice.selectionSummary.isSelective, true);
  assert.equal(codingSlice.selectionSummary.resolvedModelProfile, 'anthropic');
  assert.equal(codingSlice.modelProfile.id, 'anthropic');
  // Only the 2 requested tasks returned (not all 13)
  assert.equal(codingSlice.tasks.length, 2);
  assert.ok(codingSlice.corePrinciples.length <= 3);
  assert.ok(codingSlice.efficiencyRules.length <= 3);
  assert.ok(codingSlice.evaluationCriteria.length <= 3);

  // Confirm evaluation examples are NOT bundled inside a selective knowledge slice
  assert.equal('examples' in codingSlice, false);

  // Auto target maps cleanly to generic portable baseline
  const autoSlice = defaultKnowledgeLoader.selectKnowledge({ targetProfileId: 'auto' });
  assert.equal(autoSlice?.modelProfile.id, 'generic');
});

test('Stage 2A.1 knowledge modules stay zero-dependency and browser-compatible', () => {
  const walk = (dir: string): string[] => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [full];
    });
  };

  const tsFiles = walk('src/intelligence-knowledge').filter((f) => f.endsWith('.ts'));
  assert.ok(tsFiles.length >= 12);
  for (const file of tsFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      content,
      /from ['"](react|express|firebase|firebase-admin|pg|drizzle-orm|zod|node:)/,
      `Disallowed runtime dependency in ${file}`
    );
  }

  // Stage 2A.2 activates the knowledge engine in shared intelligence modules
  for (const sharedFile of [
    'src/shared/intelligence/intentAnalyzer.ts',
    'src/shared/intelligence/localRefiner.ts',
    'src/shared/intelligence/strategySelector.ts',
  ]) {
    const content = fs.readFileSync(sharedFile, 'utf8');
    assert.doesNotMatch(
      content,
      /from ['"](react|express|firebase|firebase-admin|pg|drizzle-orm|zod|node:)/,
      `Disallowed runtime dependency in ${sharedFile}`
    );
  }
});

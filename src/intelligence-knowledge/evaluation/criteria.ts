import type { EvaluationIntelligenceKnowledge } from '../schemas';

export const EVALUATION_INTELLIGENCE_KNOWLEDGE: EvaluationIntelligenceKnowledge = {
  version: '2a.1.0',
  numericScoringEnabled: false,
  scoringPolicyNote:
    'Stage 2A.1 defines qualitative pass/fail evaluation criteria only. Numeric prompt-quality scores are intentionally disabled until a documented, reproducible evaluation methodology is approved and validated.',
  criteria: [
    {
      id: 'intent_preservation',
      name: 'Intent preservation',
      description: 'The refined prompt targets the exact goal the user asked for.',
      passCondition: 'Core question or deliverable matches the original request without shifting purpose.',
      failCondition: 'Refinement turns an overview into a debate, critique, or unrelated task.',
    },
    {
      id: 'constraint_preservation',
      name: 'Constraint preservation',
      description: 'Explicit limits (length, budget, language, format, exclusions, deadlines) stay intact.',
      passCondition: 'Every explicit requirement from the original prompt is clearly preserved.',
      failCondition: 'Any explicit constraint is dropped, softened, or contradicted.',
    },
    {
      id: 'relevance',
      name: 'Relevance',
      description: 'Added guidance directly supports the specific task category.',
      passCondition: 'Every sentence in the refinement serves the user’s task.',
      failCondition: 'Generic or off-topic checklist items appear.',
    },
    {
      id: 'clarity',
      name: 'Clarity',
      description: 'Instructions are direct, unambiguous, and easy to scan.',
      passCondition: 'Another AI assistant can follow the prompt without guessing what the user wants.',
      failCondition: 'Wordy, vague, repetitive, or self-contradictory phrasing obscures the request.',
    },
    {
      id: 'scope_control',
      name: 'Scope control',
      description: 'Breadth stays proportional to what the user actually asked.',
      passCondition: 'No unrequested sections, controversies, frameworks, or bonus deliverables.',
      failCondition: 'Simple query is inflated into an exhaustive research/analytics brief.',
    },
    {
      id: 'non_fabrication',
      name: 'Avoidance of invented facts',
      description: 'No made-up metrics, context, beliefs, stacks, citations, prices, or benchmarks.',
      passCondition: 'Unstated details remain unstated or are explicitly flagged as optional/unknown.',
      failCondition: 'Refinement inserts invented assumptions as if the user stated them.',
    },
    {
      id: 'language_preservation',
      name: 'Language preservation',
      description: 'Original language/script (English, Tamil, mixed Tamil-English) and explicit output-language instructions are respected.',
      passCondition: 'User language and Unicode text are retained faithfully unless translation was requested.',
      failCondition: 'Silent translation, transliteration, or script loss occurs.',
    },
    {
      id: 'ready_to_use',
      name: 'Readiness for immediate use',
      description: 'Prompt can be pasted straight into an AI assistant without mandatory placeholder cleanup.',
      passCondition: 'No blocking "[INSERT X]" blanks; optional tips stay outside the prompt body.',
      failCondition: 'User must delete or fill generic placeholders before pasting.',
    },
    {
      id: 'proportionate_expansion',
      name: 'Necessary vs unnecessary prompt expansion',
      description: 'Length change is justified by genuine task complexity.',
      passCondition: 'Depth matches A–E rules; concise tasks stay concise.',
      failCondition: 'Short clear prompts are automatically expanded into verbose templates.',
    },
  ],
};

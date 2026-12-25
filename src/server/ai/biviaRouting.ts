// Optional post-deterministic BIVIA decision routing helper (Stage 2A.6.4).
//
// Core architectural guarantees:
// 1. Deterministic local analysis (`evaluateRefinementRouting`) ALWAYS runs first.
// 2. Simple, already-clear, local-only, prompt-injection, or policy-restricted prompts NEVER call BIVIA.
// 3. Uses ONE shared-context batch call (`decideBatch`) with compact instructions and bounded context
//    (never full conversation history) to respect the 1,000 billable-token floor per request.
// 4. BIVIA is NOT in the Cloudflare/Groq generative fallback chain. Failure, abstention, or low
//    confidence gracefully returns control to the existing workflow.
// 5. BIVIA NEVER overrides explicit user requirements, privacy choices, or policy rules.
// 6. Customer traffic remains disabled until persistent quota accounting (Stage 2A.7) is ready.

import {
  evaluateRefinementRouting,
  type RefinementRoutingDecision,
} from '../../shared/intelligence/routingDecision.ts';
import type { RefinementStrategyId } from '../../shared/intelligence/types.ts';
import {
  defaultBiviaAdapter,
  type BiviaAdapter,
  type BiviaBatchQuestion,
  type BiviaNormalizedDecision,
} from './biviaAdapter.ts';

export const BIVIA_MAX_PROMPT_CONTEXT_CHARS = 1800;

export const BIVIA_STRATEGY_OPTIONS: RefinementStrategyId[] = [
  'improve',
  'concise',
  'detailed',
  'structured',
  'coding',
  'research',
  'reasoning',
  'content',
];

export interface BiviaAdvisoryResult {
  used: boolean;
  fallbackToExistingWorkflow: boolean;
  skipReason?: string;
  model: string | null;
  billableTokensEffective: number;
  inputTokensReported: number | null;
  billableTokensReported: number | null;
  durationMs: number;
  /** Strictly advisory signals — NEVER overwrite explicit user constraints or privacy choices. */
  advisory: {
    intentType: string | null;
    complexityScore: number | null;
    missingContext: boolean | null;
    hasConflictingInstructions: boolean | null;
    languagePreservationNeeded: boolean | null;
    constraintIssues: string[] | null;
    recommendedStrategy: string | null;
    generativeAiRequired: boolean | null;
  } | null;
  /** Preserves original deterministic constraints so downstream callers cannot lose them. */
  preservedUserConstraints: string[];
  preservedLanguage: string;
  deterministicDecision: RefinementRoutingDecision;
}

/**
 * Compact shared-context batch covering the core Stage 2A.6.4 decision tasks
 * in a single HTTP request (avoiding N separate 1,000-token minimum charges).
 */
export function buildPromptAnalysisBatchQuestions(): BiviaBatchQuestion[] {
  return [
    {
      id: 'intent',
      type: 'choice',
      question: 'Primary user goal?',
      options: ['writing', 'coding', 'analysis', 'research', 'translation', 'general'],
      allowAbstain: true,
    },
    {
      id: 'complexity',
      type: 'score',
      question: 'Prompt complexity (0=simple, 1=complex)?',
      min: 0,
      max: 1,
      allowAbstain: true,
    },
    {
      id: 'missing_context',
      type: 'boolean',
      question: 'Is essential user context missing?',
      allowAbstain: true,
    },
    {
      id: 'conflicting_instructions',
      type: 'boolean',
      question: 'Do explicit instructions contradict each other?',
      allowAbstain: true,
    },
    {
      id: 'preserve_language',
      type: 'boolean',
      question: 'Must original script/language (incl. Tamil/mixed) be preserved?',
      allowAbstain: true,
    },
    {
      id: 'constraint_risks',
      type: 'multi_select',
      question: 'Which constraints must be guarded?',
      options: ['language_script', 'numeric_limits', 'format', 'negations', 'tone', 'length'],
      allowAbstain: true,
    },
    {
      id: 'strategy',
      type: 'choice',
      question: 'Best refinement strategy?',
      options: BIVIA_STRATEGY_OPTIONS,
      allowAbstain: true,
    },
    {
      id: 'needs_generative_ai',
      type: 'boolean',
      question: 'Is generative AI refinement genuinely needed beyond local rules?',
      allowAbstain: true,
    },
  ];
}

/**
 * Determines if BIVIA adds value after deterministic local analysis.
 * Keeps simple/clear prompts local and protects privacy/injection/local-only boundaries.
 */
export function shouldConsultBivia(params: {
  deterministic: RefinementRoutingDecision;
  localOnlyMode?: boolean;
  policyRestricted?: boolean;
  explicitBiviaConsent?: boolean;
  /** Existing Cloudflare/Groq consent must never authorize BIVIA. */
  cloudflareOrGroqConsent?: boolean;
}): { consult: boolean; reason: string } {
  if (params.localOnlyMode) {
    return { consult: false, reason: 'local_only_mode' };
  }
  if (params.policyRestricted) {
    return { consult: false, reason: 'policy_restricted' };
  }
  if (params.deterministic.signals.promptInjectionDetected) {
    return { consult: false, reason: 'prompt_injection_detected' };
  }
  if (!params.explicitBiviaConsent) {
    return { consult: false, reason: 'missing_bivia_consent' };
  }
  if (
    params.deterministic.decision === 'NO_CHANGE_REQUIRED' ||
    (params.deterministic.signals.complexity === 'simple' &&
      params.deterministic.signals.contradictionCount === 0 &&
      !params.deterministic.signals.isUncertainIntent)
  ) {
    return { consult: false, reason: 'simple_prompt_handled_locally' };
  }
  return { consult: true, reason: 'complex_or_ambiguous_prompt_eligible' };
}

function getAnsweredValue<T>(
  map: Record<string, BiviaNormalizedDecision>,
  key: string
): T | null {
  const entry = map[key];
  if (!entry || entry.status !== 'answered') return null;
  return entry.value as T;
}

/**
 * Evaluates a bounded single prompt via BIVIA after local deterministic analysis.
 * Never includes conversation history. Never overrides user constraints or privacy choices.
 */
export async function evaluatePromptWithBiviaAdvisory(params: {
  promptText: string;
  isAdmin: boolean;
  explicitBiviaConsent: boolean;
  isCustomerTraffic?: boolean;
  localOnlyMode?: boolean;
  policyRestricted?: boolean;
  persistentAccountingReady?: boolean;
  requireDurablePostgres?: boolean;
  allocationKey?: string;
  attemptId?: string;
  userId?: number | null;
  adapter?: BiviaAdapter;
  now?: Date;
}): Promise<BiviaAdvisoryResult> {
  const deterministic = evaluateRefinementRouting(params.promptText);
  const preservedUserConstraints = [...deterministic.signals.explicitConstraints];
  const preservedLanguage = deterministic.signals.language;

  const gate = shouldConsultBivia({
    deterministic,
    localOnlyMode: params.localOnlyMode,
    policyRestricted: params.policyRestricted,
    explicitBiviaConsent: params.explicitBiviaConsent,
  });

  if (!gate.consult) {
    return {
      used: false,
      fallbackToExistingWorkflow: true,
      skipReason: gate.reason,
      model: null,
      billableTokensEffective: 0,
      inputTokensReported: null,
      billableTokensReported: null,
      durationMs: 0,
      advisory: null,
      preservedUserConstraints,
      preservedLanguage,
      deterministicDecision: deterministic,
    };
  }

  // Strictly bounded prompt context (never full conversation history).
  const boundedPrompt = params.promptText.trim().slice(0, BIVIA_MAX_PROMPT_CONTEXT_CHARS);
  const compactState = [
    `lang=${preservedLanguage}`,
    `constraints=${preservedUserConstraints.length}`,
    `prompt=${boundedPrompt}`,
  ].join('\n');

  const adapter = params.adapter ?? defaultBiviaAdapter;
  const result = await adapter.decideBatch(
    {
      state: compactState,
      questions: buildPromptAnalysisBatchQuestions(),
    },
    {
      isAdmin: params.isAdmin,
      explicitBiviaConsent: params.explicitBiviaConsent,
      isCustomerTraffic: params.isCustomerTraffic,
      localOnlyMode: params.localOnlyMode,
      persistentAccountingReady: params.persistentAccountingReady,
      requireDurablePostgres: params.requireDurablePostgres,
      allocationKey: params.allocationKey,
      attemptId: params.attemptId,
      userId: params.userId,
      now: params.now,
    }
  );

  if (!result.ok || !result.data) {
    return {
      used: false,
      fallbackToExistingWorkflow: true,
      skipReason: result.guardrailReason ?? result.failureCategory ?? 'bivia_unavailable',
      model: result.model,
      billableTokensEffective: result.billableTokensEffective,
      inputTokensReported: result.inputTokensReported,
      billableTokensReported: result.billableTokensReported,
      durationMs: result.durationMs,
      advisory: null,
      preservedUserConstraints,
      preservedLanguage,
      deterministicDecision: deterministic,
    };
  }

  // If every question abstained or fell below confidence threshold, fall back cleanly.
  const anyAnswered = Object.values(result.data).some((d) => d.status === 'answered');
  if (!anyAnswered) {
    return {
      used: false,
      fallbackToExistingWorkflow: true,
      skipReason: result.status === 'abstained' ? 'bivia_abstained' : 'bivia_low_confidence',
      model: result.model,
      billableTokensEffective: result.billableTokensEffective,
      inputTokensReported: result.inputTokensReported,
      billableTokensReported: result.billableTokensReported,
      durationMs: result.durationMs,
      advisory: null,
      preservedUserConstraints,
      preservedLanguage,
      deterministicDecision: deterministic,
    };
  }

  const preserveLangAdvisory = getAnsweredValue<boolean>(result.data, 'preserve_language');
  const isNonEnglishOrMixed =
    preservedLanguage === 'ta' || preservedLanguage === 'mixed_ta_en' || preservedLanguage === 'other';

  return {
    used: true,
    fallbackToExistingWorkflow: false,
    model: result.model,
    billableTokensEffective: result.billableTokensEffective,
    inputTokensReported: result.inputTokensReported,
    billableTokensReported: result.billableTokensReported,
    durationMs: result.durationMs,
    advisory: {
      intentType: getAnsweredValue<string>(result.data, 'intent'),
      complexityScore: getAnsweredValue<number>(result.data, 'complexity'),
      missingContext: getAnsweredValue<boolean>(result.data, 'missing_context'),
      hasConflictingInstructions: getAnsweredValue<boolean>(
        result.data,
        'conflicting_instructions'
      ),
      // Non-English/Tamil/mixed script preservation is NEVER downgraded by BIVIA.
      languagePreservationNeeded: isNonEnglishOrMixed ? true : preserveLangAdvisory,
      constraintIssues: getAnsweredValue<string[]>(result.data, 'constraint_risks'),
      recommendedStrategy: getAnsweredValue<string>(result.data, 'strategy'),
      generativeAiRequired: getAnsweredValue<boolean>(result.data, 'needs_generative_ai'),
    },
    preservedUserConstraints,
    preservedLanguage,
    deterministicDecision: deterministic,
  };
}

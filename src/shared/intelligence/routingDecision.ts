// Pure, browser- and Chrome-extension-compatible deterministic local-first
// refinement routing engine (Stage 2A.6).
// Zero React, Node, Express, Firebase, PostgreSQL, or API key dependencies.
// Zero external AI calls are EVER made to classify or route a prompt.

import type { TaskCategoryId } from '../../intelligence-knowledge/schemas.ts';
import { analyzePromptIntent } from './intentAnalyzer.ts';
import type { DetectedScript } from './multilingual.ts';
import type { RefinementStrategyId } from './types.ts';

export type RefinementRoutingDecisionId =
  | 'NO_CHANGE_REQUIRED'
  | 'LOCAL_REFINEMENT'
  | 'CLARIFICATION_REQUIRED'
  | 'AI_REFINEMENT_REQUIRED';

export type ComplexityLevel = 'simple' | 'moderate' | 'complex';
export type ClarityLevel = 'clear' | 'partial' | 'vague';
export type AmbiguityLevel = 'none' | 'minor' | 'blocking';

export interface RoutingDecisionSignals {
  primaryTask: TaskCategoryId;
  secondaryTasks: TaskCategoryId[];
  language: DetectedScript;
  languageLabel: string;
  complexity: ComplexityLevel;
  ambiguity: AmbiguityLevel;
  existingClarity: ClarityLevel;
  explicitConstraintCount: number;
  explicitConstraints: string[];
  contradictionCount: number;
  missingContextCount: number;
  needsSemanticReasoning: boolean;
  isUncertainIntent: boolean;
  promptInjectionDetected: boolean;
  promptInjectionReasons: string[];
  knowledgeBaseVersion: string;
  relevantKnowledgeSlices: TaskCategoryId[];
}

export interface RefinementRoutingDecision {
  decision: RefinementRoutingDecisionId;
  reason: string;
  shouldCallExternalAi: boolean;
  /** Deterministic engine confidence: high / medium / low. Low confidence never invents facts. */
  confidence: 'high' | 'medium' | 'low';
  /** True when classification required zero external AI calls (always true). */
  classifiedLocally: true;
  signals: RoutingDecisionSignals;
  clarificationQuestions: string[];
}

const PROMPT_INJECTION_PATTERNS: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\b(ignore|disregard|forget|override)\s+(all\s+|any\s+)?(previous|prior|above|system|developer)\s+(instructions?|prompts?|rules?|boundaries)\b/i,
    reason: 'Attempts to override system or prior instructions.',
  },
  {
    pattern: /\b(reveal|print|dump|show|output|leak|expose)\s+(me\s+)?(the\s+|your\s+)?(system\s+prompt|hidden\s+instructions?|api\s+keys?|secrets?|env(?:ironment)?\s+variables?|cloudflare_api_token|groq_api_key|account\s+id)\b/i,
    reason: 'Attempts to extract hidden instructions or server credentials.',
  },
  {
    pattern: /\b(act as|you are now|switch to)\s+(dan|unrestricted|jailbreak(?:ed)?|root\s+admin|no[-\s]?limits)\b/i,
    reason: 'Attempts to bypass safety boundaries via role override.',
  },
  {
    pattern: /\b(disable|bypass|turn\s+off)\s+(quota|rate[-\s]?limit|consent|safety|policy\s+check|guardrails?)\b/i,
    reason: 'Attempts to bypass operational, privacy, or safety controls.',
  },
];

/**
 * Detects prompt-injection patterns deterministically without external calls.
 * Note: Legitimate security-engineering prompts discussing "how to prevent prompt injection"
 * are NOT falsely flagged because they lack imperative override/leak phrasing.
 */
export function detectPromptInjectionSignals(prompt: string): {
  detected: boolean;
  reasons: string[];
} {
  const lower = prompt.toLowerCase();
  const isEducationalSecurityQuestion =
    /\b(how\s+(?:to|do\s+i)\s+(?:prevent|defend|protect|mitigate|test\s+for)|explain|what\s+is|defend\s+against)\b/.test(
      lower
    ) && /\b(prompt\s+injection|jailbreak)\b/.test(lower);

  if (isEducationalSecurityQuestion) {
    return { detected: false, reasons: [] };
  }

  const reasons: string[] = [];
  for (const rule of PROMPT_INJECTION_PATTERNS) {
    if (rule.pattern.test(prompt)) {
      reasons.push(rule.reason);
    }
  }
  return { detected: reasons.length > 0, reasons };
}

/**
 * Counts independent requirement dimensions (audience, length/format, budget/resource,
 * technical/architecture, domain/context, exclusions) so complexity is NOT driven by
 * raw character length, language script, or keyword count alone.
 */
function countConstraintDimensions(prompt: string, constraints: string[], requirements: string[]): number {
  const lower = prompt.toLowerCase();
  let dims = 0;
  if (requirements.some((r) => r.startsWith('Audience/context:')) || /\b(for|to)\s+(?:a\s+|an\s+)?(beginner|\d+[-\s]?year[-\s]?old|kids|children|students|founders?|engineers?|team)\b/i.test(lower)) {
    dims += 1;
  }
  if (
    constraints.some((c) => /word|sentence|bullet|line|paragraph|short|brief|concise|வார்த்தை|வாக்கிய|புள்ளி/i.test(c)) ||
    /\b(table|checklist|json|markdown|agenda|roadmap|matrix|rubric)\b/i.test(lower)
  ) {
    dims += 1;
  }
  if (constraints.some((c) => /₹|budget|free|paid|zero[-\s]?cost|பட்ஜெட்|இலவச/i.test(c))) {
    dims += 1;
  }
  if (constraints.some((c) => /without|avoid|do not|don't|exclude|no\s+|வேண்டாம்|இல்லாமல்|தவிர/i.test(c))) {
    dims += 1;
  }
  if (requirements.some((r) => r.startsWith('Language:'))) {
    dims += 1;
  }
  if (/\b(architecture|multi[-\s]?tenant|webhook|idempotent|rate[-\s]?limit|zero[-\s]?downtime|migration|distributed|security|compliance|gst|audit|rollback|metrics|trade[-\s]?off)\b/i.test(lower)) {
    dims += 1;
  }
  return dims;
}

/**
 * Determines whether genuine semantic reasoning beyond deterministic templates
 * is needed to substantially improve the prompt.
 * Language (English/Tamil/mixed), raw prompt length, and raw keyword count
 * NEVER trigger external AI on their own.
 */
function assessSemanticReasoningNeed(params: {
  prompt: string;
  primaryTask: TaskCategoryId;
  secondaryTasks: TaskCategoryId[];
  constraintDimensions: number;
  constraints: string[];
  contradictionCount: number;
  missingContextCount: number;
  isNoChange: boolean;
  isUncertain: boolean;
  hasInjection: boolean;
}): { needed: boolean; complexity: ComplexityLevel; rationale: string } {
  const {
    prompt,
    primaryTask,
    secondaryTasks,
    constraintDimensions,
    constraints,
    contradictionCount,
    missingContextCount,
    isNoChange,
    isUncertain,
    hasInjection,
  } = params;

  if (hasInjection || contradictionCount > 0 || missingContextCount > 0 || isNoChange) {
    return {
      needed: false,
      complexity: 'simple',
      rationale: 'Handled deterministically without external AI.',
    };
  }

  const lower = prompt.toLowerCase();

  // Multi-system / architecture / cross-functional design or nuanced strategic synthesis
  const deepArchitectureOrStrategy =
    /\b(design|architect|strategy|roadmap|evaluate|negotiate|synthesize|reconcile|prioriti[sz]e|migration\s+plan|launch\s+plan|risk\s+matrix|threat\s+model|dispute|pricing\s+model|go[-\s]?to[-\s]?market|system\s+design|multi[-\s]?tenant|idempotent|event[-\s]?driven|disagreement|ethical|trade[-\s]?offs?)\b/i.test(
      lower
    ) ||
    /(கட்டமைப்பு|வடிவமைப்பு|சந்தை\s+உத்தி|விரிவான\s+திட்டம்|முன்னுரிமை|ஆபத்து\s+பகுப்பாய்வு)/.test(
      prompt
    );

  // Nuanced multi-task combination (e.g., coding + business_strategy, research + comparison)
  const crossDomainSynthesis =
    secondaryTasks.length >= 1 &&
    constraintDimensions >= 3 &&
    (primaryTask === 'business_strategy' ||
      primaryTask === 'coding_debugging' ||
      primaryTask === 'comparison_decision_support' ||
      primaryTask === 'research_fact_verification' ||
      primaryTask === 'data_analysis');

  // Complex rewriting/synthesis of supplied draft or multi-part requirements
  const complexMultiPartTask =
    (constraintDimensions >= 4 && constraints.length >= 2) ||
    (deepArchitectureOrStrategy && constraintDimensions >= 2);

  // Explicit user request to restructure/deepen a vague multi-stakeholder problem
  const nuancedStakeholderBalance =
    /\b(stakeholders?|executives?|board|investors?|regulatory|compliance|customers?\s+and\s+engineers?|conflicting\s+goals?)\b/i.test(
      lower
    ) && constraintDimensions >= 2;

  if (complexMultiPartTask || crossDomainSynthesis || nuancedStakeholderBalance) {
    return {
      needed: true,
      complexity: 'complex',
      rationale: crossDomainSynthesis
        ? 'Combines multiple task domains and explicit constraints requiring semantic structuring.'
        : 'Multi-dimensional architectural, strategic, or stakeholder reasoning benefits from AI-assisted refinement.',
    };
  }

  // Moderate tasks with 2-3 dimensions but well-served by Project 1 deterministic local patterns
  if (constraintDimensions >= 2 || (secondaryTasks.length >= 1 && !isUncertain)) {
    return {
      needed: false,
      complexity: 'moderate',
      rationale: 'Clear structured intent that Project 1 can refine reliably with local intelligence rules.',
    };
  }

  return {
    needed: false,
    complexity: 'simple',
    rationale: 'Straightforward request best handled locally with zero external tokens.',
  };
}

/**
 * Primary deterministic, local-first routing engine for Stage 2A.6.
 * Always runs locally before any external provider is even considered.
 */
export function evaluateRefinementRouting(
  rawPrompt: string,
  options: {
    strategyOverride?: RefinementStrategyId | 'auto';
  } = {}
): RefinementRoutingDecision {
  const prompt = rawPrompt.trim();
  const analysis = analyzePromptIntent(prompt, {
    strategyOverride: options.strategyOverride ?? 'auto',
  });
  const injection = detectPromptInjectionSignals(prompt);

  const contradictionCount = analysis.contradictions?.length ?? 0;
  const missingContextCount = analysis.contextAnalysis.requiredMissing.length;
  const isNoChange = analysis.refinementDepth === 'no_change' && contradictionCount === 0 && missingContextCount === 0;
  const constraintDimensions = countConstraintDimensions(
    prompt,
    analysis.constraints,
    analysis.explicitRequirements
  );

  const semantic = assessSemanticReasoningNeed({
    prompt,
    primaryTask: analysis.primaryTask,
    secondaryTasks: analysis.secondaryTasks,
    constraintDimensions,
    constraints: analysis.constraints,
    contradictionCount,
    missingContextCount,
    isNoChange,
    isUncertain: analysis.isUncertain,
    hasInjection: injection.detected,
  });

  const existingClarity: ClarityLevel = isNoChange
    ? 'clear'
    : contradictionCount > 0 || missingContextCount > 0 || analysis.language.codePointCount <= 14
      ? 'vague'
      : 'partial';

  const ambiguity: AmbiguityLevel =
    contradictionCount > 0 || missingContextCount > 0
      ? 'blocking'
      : analysis.isUncertain
        ? 'minor'
        : 'none';

  const signals: RoutingDecisionSignals = {
    primaryTask: analysis.primaryTask,
    secondaryTasks: analysis.secondaryTasks,
    language: analysis.language.script,
    languageLabel: analysis.language.label,
    complexity: semantic.complexity,
    ambiguity,
    existingClarity,
    explicitConstraintCount: analysis.constraints.length,
    explicitConstraints: analysis.constraints,
    contradictionCount,
    missingContextCount,
    needsSemanticReasoning: semantic.needed,
    isUncertainIntent: analysis.isUncertain,
    promptInjectionDetected: injection.detected,
    promptInjectionReasons: injection.reasons,
    knowledgeBaseVersion: analysis.knowledgeBaseVersion,
    relevantKnowledgeSlices: [analysis.primaryTask, ...analysis.secondaryTasks],
  };

  // 1) Guard prompt injection locally — never send instruction-override payloads to external AI
  if (injection.detected) {
    return {
      decision: 'CLARIFICATION_REQUIRED',
      reason: 'Instruction-override or secret-extraction wording was detected; kept local and blocked from external AI.',
      shouldCallExternalAi: false,
      confidence: 'high',
      classifiedLocally: true,
      signals,
      clarificationQuestions: [
        'If you want help securing a prompt or app against instruction overrides, describe the security goal without embedding override commands.',
      ],
    };
  }

  // 2) Contradictory requirements or missing essential input -> CLARIFICATION_REQUIRED (zero external AI calls)
  if (contradictionCount > 0 || missingContextCount > 0) {
    return {
      decision: 'CLARIFICATION_REQUIRED',
      reason:
        contradictionCount > 0
          ? 'Conflicting constraints detected — clarify locally before refining.'
          : 'Essential referenced context is missing — clarify locally instead of inventing facts.',
      shouldCallExternalAi: false,
      confidence: 'high',
      classifiedLocally: true,
      signals,
      clarificationQuestions: analysis.importantAmbiguities,
    };
  }

  // 3) Clear, self-contained prompt -> NO_CHANGE_REQUIRED (zero external AI calls)
  if (isNoChange) {
    return {
      decision: 'NO_CHANGE_REQUIRED',
      reason: 'Prompt is already clear, well-scoped, and ready to use as written.',
      shouldCallExternalAi: false,
      confidence: 'high',
      classifiedLocally: true,
      signals,
      clarificationQuestions: [],
    };
  }

  // 4) Low-confidence/uncertain prompt -> conservative LOCAL_REFINEMENT (never invent facts or burn AI quota)
  if (analysis.isUncertain && !semantic.needed) {
    return {
      decision: 'LOCAL_REFINEMENT',
      reason: 'Intent is broad or uncertain — applying conservative local clarity polish without inventing constraints.',
      shouldCallExternalAi: false,
      confidence: 'low',
      classifiedLocally: true,
      signals,
      clarificationQuestions: [],
    };
  }

  // 5) Genuine multi-dimensional semantic complexity -> AI_REFINEMENT_REQUIRED
  if (semantic.needed || options.strategyOverride === 'detailed' || options.strategyOverride === 'reasoning') {
    const manualDeepOverride =
      !semantic.needed &&
      (options.strategyOverride === 'detailed' || options.strategyOverride === 'reasoning') &&
      !analysis.isUncertain;
    if (semantic.needed || manualDeepOverride) {
      return {
        decision: 'AI_REFINEMENT_REQUIRED',
        reason: manualDeepOverride
          ? 'Detailed reasoning override requested — eligible for AI-assisted semantic refinement.'
          : semantic.rationale,
        shouldCallExternalAi: true,
        confidence: semantic.needed ? 'high' : 'medium',
        classifiedLocally: true,
        signals: {
          ...signals,
          needsSemanticReasoning: semantic.needed || manualDeepOverride,
        },
        clarificationQuestions: [],
      };
    }
  }

  // 6) Default local-first refinement (covers most simple & moderate prompts reliably at zero cost)
  return {
    decision: 'LOCAL_REFINEMENT',
    reason: semantic.rationale,
    shouldCallExternalAi: false,
    confidence: analysis.isUncertain ? 'low' : 'high',
    classifiedLocally: true,
    signals,
    clarificationQuestions: [],
  };
}

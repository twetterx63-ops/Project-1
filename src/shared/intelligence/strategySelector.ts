import type {
  RecommendedAiSummary,
  RefinementStrategyId,
  StrategySelectionResult,
  TargetAiProfileId,
} from './types';
import { getTargetAiProfile } from './targetProfiles';
import { analyzePromptIntent } from './intentAnalyzer';

// Knowledge-aware deterministic selector for Auto Intelligence Mode.
// Uses Project 1's version-controlled task profiles and A–E refinement depth rules
// rather than assigning 'detailed' solely based on short prompt length.
// Clearly distinguished from semantic AI understanding.

export function selectRefinementStrategy(
  prompt: string,
  override?: RefinementStrategyId | 'auto'
): StrategySelectionResult {
  if (override && override !== 'auto') {
    return {
      strategy: override,
      reason: `Manual preference selected (${override}).`,
      method: 'user_override',
    };
  }

  const analysis = analyzePromptIntent(prompt);

  if (analysis.refinementDepth === 'no_change') {
    return {
      strategy: 'concise',
      reason: analysis.refinementDepthReason,
      method: 'deterministic_heuristic',
    };
  }

  if (analysis.primaryTask === 'coding_debugging') {
    return {
      strategy: analysis.refinementDepth === 'detailed' ? 'detailed' : 'coding',
      reason: analysis.refinementDepthReason,
      method: 'deterministic_heuristic',
    };
  }

  if (
    analysis.primaryTask === 'research_fact_verification' ||
    (analysis.primaryTask === 'comparison_decision_support' &&
      analysis.secondaryTasks.includes('research_fact_verification'))
  ) {
    return {
      strategy: 'research',
      reason: analysis.refinementDepthReason,
      method: 'deterministic_heuristic',
    };
  }

  if (analysis.primaryTask === 'comparison_decision_support') {
    return {
      strategy: 'reasoning',
      reason: analysis.refinementDepthReason,
      method: 'deterministic_heuristic',
    };
  }

  if (
    analysis.primaryTask === 'writing_content_creation' ||
    analysis.primaryTask === 'creative_work'
  ) {
    return {
      strategy: 'content',
      reason: analysis.refinementDepthReason,
      method: 'deterministic_heuristic',
    };
  }

  if (
    analysis.primaryTask === 'summarisation' ||
    analysis.primaryTask === 'translation' ||
    analysis.primaryTask === 'spiritual_philosophical_cultural' ||
    analysis.primaryTask === 'general_informational'
  ) {
    return {
      strategy: analysis.refinementDepth === 'light' ? 'concise' : 'improve',
      reason: analysis.refinementDepthReason,
      method: 'deterministic_heuristic',
    };
  }

  if (
    analysis.primaryTask === 'planning' ||
    analysis.primaryTask === 'data_analysis' ||
    analysis.primaryTask === 'business_strategy'
  ) {
    return {
      strategy: analysis.refinementDepth === 'detailed' ? 'detailed' : 'structured',
      reason: analysis.refinementDepthReason,
      method: 'deterministic_heuristic',
    };
  }

  return {
    strategy: 'improve',
    reason: analysis.refinementDepthReason,
    method: 'deterministic_heuristic',
  };
}

/**
 * Returns an honest, non-fabricated destination suggestion only when the user
 * chose Auto (or wants a hint). Does not invent model benchmarks or pricing.
 */
export function buildRecommendedAiHint(
  targetId: TargetAiProfileId,
  strategy: RefinementStrategyId
): RecommendedAiSummary {
  if (targetId !== 'auto') {
    const profile = getTargetAiProfile(targetId);
    return {
      targetId: profile.id,
      label: profile.label,
      reason: `Formatted using your selected destination profile (${profile.label}). No API key is needed.`,
      websiteUrl: profile.websiteUrl,
      isHeuristic: false,
    };
  }

  if (strategy === 'coding') {
    const profile = getTargetAiProfile('anthropic');
    return {
      targetId: profile.id,
      label: 'Claude or ChatGPT',
      reason: 'Prepared in a portable structured format that works well with coding assistants (general suggestion, not a benchmark claim).',
      websiteUrl: profile.websiteUrl,
      isHeuristic: true,
    };
  }

  if (strategy === 'research') {
    const profile = getTargetAiProfile('gemini');
    return {
      targetId: profile.id,
      label: 'Gemini or ChatGPT',
      reason: 'Prepared with explicit criteria and source placeholders suited for research workflows (general suggestion, not a benchmark claim).',
      websiteUrl: profile.websiteUrl,
      isHeuristic: true,
    };
  }

  return {
    targetId: 'generic',
    label: 'Any AI assistant',
    reason: 'Prepared as a clean, portable prompt ready to paste into ChatGPT, Claude, Gemini, or Grok.',
    isHeuristic: true,
  };
}

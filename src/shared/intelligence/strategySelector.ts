import type {
  RecommendedAiSummary,
  RefinementStrategyId,
  StrategySelectionResult,
  TargetAiProfileId,
} from './types';
import { getTargetAiProfile } from './targetProfiles';
import { analyzePromptIntent } from './intentAnalyzer';
import { defaultKnowledgeLoader } from '../../intelligence-knowledge/loader';
import type { TaskCategoryId } from '../../intelligence-knowledge/schemas';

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

const HONEST_RECOMMENDATION_NOTE =
  'Heuristic platform suggestion based on general prompting profiles — not a verified model benchmark, cost-saving claim, or live subscription availability check.';

/**
 * Returns an honest, transparent task-based destination recommendation using
 * Project 1's existing platform capability profiles. Zero extra AI calls.
 * Does not invent model capabilities, prices, subscription limits, or guaranteed savings.
 */
export function buildRecommendedAiHint(
  targetId: TargetAiProfileId,
  strategy: RefinementStrategyId,
  options?: {
    primaryTask?: TaskCategoryId;
    approxPromptTokens?: number;
    hasTamil?: boolean;
  }
): RecommendedAiSummary {
  const approxPromptTokens = options?.approxPromptTokens;
  const task = options?.primaryTask;

  if (targetId !== 'auto') {
    const profile = getTargetAiProfile(targetId);
    const kbProfile = defaultKnowledgeLoader.getModelProfile(targetId);
    const altId: TargetAiProfileId =
      targetId === 'anthropic' ? 'openai' : targetId === 'gemini' ? 'anthropic' : 'gemini';
    const altProfile = getTargetAiProfile(altId);
    return {
      targetId: profile.id,
      label: profile.label,
      reason: kbProfile?.promptingGuidance[0]
        ? `Formatted for your selected profile (${profile.label}): ${kbProfile.promptingGuidance[0]}`
        : `Formatted using your selected destination profile (${profile.label}). No API key is needed.`,
      websiteUrl: profile.websiteUrl,
      alternativeLabel: altProfile.label,
      alternativeWebsiteUrl: altProfile.websiteUrl,
      approxPromptTokens,
      dataNote: HONEST_RECOMMENDATION_NOTE,
      isHeuristic: false,
    };
  }

  const tamilCaveat = options?.hasTamil
    ? ' Multilingual output quality varies by exact model version.'
    : '';

  if (task === 'coding_debugging' || strategy === 'coding') {
    const primary = getTargetAiProfile('anthropic');
    const alt = getTargetAiProfile('openai');
    return {
      targetId: primary.id,
      label: primary.label,
      reason: `Well suited for structured coding, debugging, and constraint-preserving prompts using clear instructions.${tamilCaveat}`,
      websiteUrl: primary.websiteUrl,
      alternativeLabel: alt.label,
      alternativeWebsiteUrl: alt.websiteUrl,
      approxPromptTokens,
      dataNote: HONEST_RECOMMENDATION_NOTE,
      isHeuristic: true,
    };
  }

  if (
    task === 'research_fact_verification' ||
    task === 'data_analysis' ||
    strategy === 'research'
  ) {
    const primary = getTargetAiProfile('gemini');
    const alt = getTargetAiProfile('openai');
    return {
      targetId: primary.id,
      label: primary.label,
      reason: `Prepared with structured source and evidence guidance for research or document/data analysis (verify live web-search availability in your chosen tool).${tamilCaveat}`,
      websiteUrl: primary.websiteUrl,
      alternativeLabel: alt.label,
      alternativeWebsiteUrl: alt.websiteUrl,
      approxPromptTokens,
      dataNote: HONEST_RECOMMENDATION_NOTE,
      isHeuristic: true,
    };
  }

  if (
    task === 'writing_content_creation' ||
    task === 'creative_work' ||
    task === 'translation' ||
    task === 'spiritual_philosophical_cultural'
  ) {
    const primary = getTargetAiProfile('openai');
    const alt = getTargetAiProfile('anthropic');
    return {
      targetId: primary.id,
      label: primary.label,
      reason: `Prepared with clear tone, audience, and language-preservation framing suited for writing, creative, translation, or cultural explanations.${tamilCaveat}`,
      websiteUrl: primary.websiteUrl,
      alternativeLabel: alt.label,
      alternativeWebsiteUrl: alt.websiteUrl,
      approxPromptTokens,
      dataNote: HONEST_RECOMMENDATION_NOTE,
      isHeuristic: true,
    };
  }

  if (
    task === 'learning_education' ||
    task === 'business_strategy' ||
    task === 'planning' ||
    task === 'comparison_decision_support'
  ) {
    const primary = getTargetAiProfile('openai');
    const alt = getTargetAiProfile('gemini');
    return {
      targetId: primary.id,
      label: primary.label,
      reason: `Prepared for clear step-by-step explanations, trade-offs, and structured planning while respecting stated constraints.${tamilCaveat}`,
      websiteUrl: primary.websiteUrl,
      alternativeLabel: alt.label,
      alternativeWebsiteUrl: alt.websiteUrl,
      approxPromptTokens,
      dataNote: HONEST_RECOMMENDATION_NOTE,
      isHeuristic: true,
    };
  }

  const fallbackAlt = getTargetAiProfile('anthropic');
  return {
    targetId: 'generic',
    label: 'General AI',
    reason: `Portable, clear prompt ready to paste into ChatGPT, Claude, Gemini, or Grok.${tamilCaveat}`,
    alternativeLabel: fallbackAlt.label,
    alternativeWebsiteUrl: fallbackAlt.websiteUrl,
    approxPromptTokens,
    dataNote: HONEST_RECOMMENDATION_NOTE,
    isHeuristic: true,
  };
}

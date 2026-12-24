import type {
  RecommendedAiSummary,
  RefinementStrategyId,
  StrategySelectionResult,
  TargetAiProfileId,
} from './types';
import { getTargetAiProfile } from './targetProfiles';

// Honest deterministic heuristic selector for Auto Intelligence Mode.
// No semantic classifier or external model call is performed here.
// Stage 2A/2B can replace this behind StrategySelectionResult without changing callers.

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

  const lower = prompt.toLowerCase();

  if (
    /\b(code|bug|debug|function|typescript|javascript|python|react|api|sql|regex|script|refactor|error|stack trace|unit test|endpoint)\b/.test(
      lower
    )
  ) {
    return {
      strategy: 'coding',
      reason: 'Detected software development or debugging keywords.',
      method: 'deterministic_heuristic',
    };
  }

  if (
    /\b(research|compare|sources|evidence|literature|market analysis|evaluate options|pros and cons|benchmark|study|citations)\b/.test(
      lower
    )
  ) {
    return {
      strategy: 'research',
      reason: 'Detected research, comparison, or evaluation keywords.',
      method: 'deterministic_heuristic',
    };
  }

  if (
    /\b(shorten|concise|brief|tldr|tl;dr|one paragraph|compact|tighten|trim|summari[sz]e in \d+)\b/.test(
      lower
    )
  ) {
    return {
      strategy: 'concise',
      reason: 'Detected a request for shorter or more concise output.',
      method: 'deterministic_heuristic',
    };
  }

  if (
    /\b(step by step|reason through|think carefully|trade-?off|architecture|decision matrix|analyze|analyse|first principles)\b/.test(
      lower
    )
  ) {
    return {
      strategy: 'reasoning',
      reason: 'Detected structured reasoning or trade-off analysis intent.',
      method: 'deterministic_heuristic',
    };
  }

  if (
    /\b(write|email|blog|post|draft|announcement|newsletter|copy|essay|speech|proposal|letter|article)\b/.test(
      lower
    )
  ) {
    return {
      strategy: 'content',
      reason: 'Detected writing or communication drafting intent.',
      method: 'deterministic_heuristic',
    };
  }

  if (/\b(table|json|csv|checklist|template|outline|schema|bullet)\b/.test(lower)) {
    return {
      strategy: 'structured',
      reason: 'Detected a structured output format request.',
      method: 'deterministic_heuristic',
    };
  }

  if (prompt.trim().length > 350) {
    return {
      strategy: 'structured',
      reason: 'Longer prompt benefits from clear sectioning.',
      method: 'deterministic_heuristic',
    };
  }

  if (prompt.trim().length < 40) {
    return {
      strategy: 'detailed',
      reason: 'Short prompt benefits from explicit goal and output guidance.',
      method: 'deterministic_heuristic',
    };
  }

  return {
    strategy: 'improve',
    reason: 'General clarity and structure refinement.',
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

  // Honest lightweight workflow hints when Target AI is Auto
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

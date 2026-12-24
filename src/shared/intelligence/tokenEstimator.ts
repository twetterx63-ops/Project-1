import type { TokenEstimateSummary } from './types';

// Pure deterministic token approximation (~4 characters per token).
// Clearly labeled as approximate — never claims exact tokenizer billing or savings.

export function estimatePromptTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.ceil(trimmed.length / 4);
}

export function computeComplexityLabel(tokens: number): TokenEstimateSummary['complexityLabel'] {
  if (tokens <= 40) return 'Short';
  if (tokens <= 180) return 'Moderate';
  return 'Detailed';
}

export function computeTokenEstimateSummary(
  originalPrompt: string,
  refinedPrompt: string
): TokenEstimateSummary {
  const orig = estimatePromptTokens(originalPrompt);
  const refined = estimatePromptTokens(refinedPrompt);
  const delta = refined - orig;
  const deltaLabel =
    delta === 0
      ? 'No size change'
      : delta > 0
        ? `+${delta} est. tokens (added structure)`
        : `${delta} est. tokens (tightened)`;

  return {
    originalEstimatedTokens: orig,
    refinedEstimatedTokens: refined,
    deltaTokens: delta,
    deltaLabel,
    estimationMethod: 'approx_chars_div_4',
    complexityLabel: computeComplexityLabel(refined),
  };
}

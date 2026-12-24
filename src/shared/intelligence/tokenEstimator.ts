import type { TokenEstimateSummary } from './types';
import { countCodePoints, detectScriptInfo } from './multilingual';

// Pure deterministic token approximation.
// Uses Unicode code-point counting so Tamil and mixed-language prompts are not
// distorted by raw UTF-16 length. Clearly labeled as approximate — never exact billing.

export function estimatePromptTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const script = detectScriptInfo(trimmed);
  const codePoints = countCodePoints(trimmed);
  // Non-Latin scripts such as Tamil typically tokenize into more tokens per character than ASCII English.
  // Conservative rough factor without claiming exact provider tokenizer counts.
  if (script.hasTamil) {
    return Math.ceil(codePoints / 2);
  }
  return Math.ceil(codePoints / 4);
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
  const hasNonAscii = detectScriptInfo(originalPrompt).hasTamil || detectScriptInfo(refinedPrompt).hasTamil;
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
    estimationMethod: hasNonAscii ? 'approx_unicode_chars' : 'approx_chars_div_4',
    complexityLabel: computeComplexityLabel(refined),
  };
}

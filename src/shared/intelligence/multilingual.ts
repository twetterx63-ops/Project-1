// Pure Unicode-safe helpers for English, Tamil, and mixed-language prompts.
// Preserves original text verbatim — NEVER translates or strips combining marks.
// Does NOT claim semantic multilingual classification.

export type DetectedScript = 'en' | 'ta' | 'mixed_ta_en' | 'other';

export interface ScriptSummary {
  script: DetectedScript;
  label: string;
  hasTamil: boolean;
  hasLatin: boolean;
  codePointCount: number;
  preservesOriginalLanguage: true;
}

const TAMIL_CHAR_PATTERN = /[\u0B80-\u0BFF]/;
const LATIN_CHAR_PATTERN = /[A-Za-z]/;

/**
 * Counts Unicode code points instead of raw UTF-16 code units.
 * Safer for Tamil and other non-ASCII scripts.
 */
export function countCodePoints(text: string): number {
  return Array.from(text).length;
}

/**
 * Detects basic script presence for formatting/token estimation hints only.
 * Never mutates, normalizes destructively, or translates user text.
 */
export function detectScriptInfo(text: string): ScriptSummary {
  const trimmed = text.trim();
  const hasTamil = TAMIL_CHAR_PATTERN.test(trimmed);
  const hasLatin = LATIN_CHAR_PATTERN.test(trimmed);

  let script: DetectedScript;
  let label: string;
  if (hasTamil && hasLatin) {
    script = 'mixed_ta_en';
    label = 'Mixed Tamil & English';
  } else if (hasTamil) {
    script = 'ta';
    label = 'Tamil';
  } else if (hasLatin) {
    script = 'en';
    label = 'English / Latin';
  } else {
    script = 'other';
    label = 'Unicode text';
  }

  return {
    script,
    label,
    hasTamil,
    hasLatin,
    codePointCount: countCodePoints(trimmed),
    preservesOriginalLanguage: true,
  };
}

/**
 * Preserves Unicode text exactly as entered (only trimming outer whitespace
 * when requested, never stripping Tamil characters or diacritics).
 */
export function preserveMultilingualPrompt(text: string): string {
  return text.trim();
}

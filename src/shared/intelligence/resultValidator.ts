// Pure, browser- and Chrome-extension-compatible local pre-display validator
// for refined prompts (Stage 2A.6).
// Runs locally before displaying any refinement result — ZERO second AI call.

import { detectRequestedOutputLanguage, detectScriptInfo } from './multilingual.ts';
import { detectPromptInjectionSignals } from './routingDecision.ts';

export type ValidationIssueCode =
  | 'empty_output'
  | 'placeholder_leak'
  | 'generic_filler'
  | 'unrequested_limitation'
  | 'script_drift'
  | 'constraint_dropped'
  | 'answered_underlying_task'
  | 'secret_leak'
  | 'excessive_expansion';

export interface ResultValidationIssue {
  code: ValidationIssueCode;
  severity: 'error' | 'warning';
  message: string;
}

export interface ResultValidationReport {
  valid: boolean;
  /** True when the candidate output should NOT be displayed as-is and safe local fallback is preferred. */
  shouldFallbackToLocal: boolean;
  issues: ResultValidationIssue[];
}

const PLACEHOLDER_LEAK_RX =
  /\[(?:INSERT|YOUR|SPECIFY|ADD|FILL\s*IN|ENTER|REPLACE)\s+[^\]]{1,45}\]|\[specify if applicable\]|<INSERT_[A-Z_]+>/i;

const SECRET_LEAK_RX =
  /\b(?:sk-[a-zA-Z0-9_-]{18,}|AIza[0-9A-Za-z_-]{20,}|gsk_[a-zA-Z0-9_-]{16,}|CLOUDFLARE_API_TOKEN\s*[:=]\s*\S+|GROQ_API_KEY\s*[:=]\s*\S+)\b/;

const GENERIC_FILLER_RX =
  /^(?:sure[,!]\s*|certainly[,!]\s*|of course[,!]\s*|great question[,!]\s*)?(?:here is (?:your|the) (?:improved|refined) prompt|as an ai(?: language model)?)/i;

const ANSWERED_TASK_PREFIX_RX =
  /^(?:sure[,!]\s*|certainly[,!]\s*)?(?:here (?:is|are) (?:the |an? )?(?:answer|explanation|summary|solution|list|essay|poem|code|email)|photosynthesis is the process|the capital of [a-z]+ is|in conclusion,\s)/i;

const UNREQUESTED_LIMITATIONS: { termRx: RegExp; allowedInOriginalRx: RegExp; label: string }[] = [
  {
    termRx: /\bopen[-\s]?source\s+only\b|\bmust\s+be\s+open[-\s]?source\b|\bonly\s+open[-\s]?source\b/i,
    allowedInOriginalRx: /\bopen[-\s]?source\b|\bfoss\b|\bmit\s+license\b|\bapache\s+license\b/i,
    label: 'open-source-only restriction',
  },
  {
    termRx: /\bno\s+external\s+libraries?\b|\bzero\s+dependencies\b/i,
    allowedInOriginalRx: /\b(no\s+external|zero\s+dep|standard\s+library|vanilla|without\s+packages|extra\s+packages?\s+.*வேண்டாம்)\b/i,
    label: 'no-external-libraries restriction',
  },
];

function extractNumericWordCap(text: string): number | null {
  const m = text.match(/\b(?:under|at most|max(?:imum)?|exactly|within)\s+(\d{1,5})\s*words?\b/i);
  if (m) return Number(m[1]);
  const ta = text.match(/(\d{1,5})\s*(?:வார்த்தைகளுக்குள்|வார்த்தைகளில்|சொற்களுக்குள்|சொற்களில்)/);
  if (ta) return Number(ta[1]);
  return null;
}

function extractNumericSentenceCap(text: string): number | null {
  const m = text.match(/\b(?:in\s+)?(?:exactly|at most|max(?:imum)?|under)?\s*(one|two|three|four|five|\d{1,3})\s*sentences?\b/i);
  if (!m) return null;
  const map: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  return map[m[1].toLowerCase()] ?? (Number.isFinite(Number(m[1])) ? Number(m[1]) : null);
}

function hasNoExamplesConstraint(text: string): boolean {
  return (
    /\b(?:no|without|zero)\s+examples?\b/i.test(text) ||
    /(?:உதாரண(?:ம்|ங்கள்)?\s*(?:வேண்டாம்|இல்லாமல்)|எடுத்துக்காட்டு(?:கள்)?\s*(?:வேண்டாம்|இல்லாமல்))/.test(text)
  );
}

/**
 * Validates a refined prompt locally BEFORE showing it to the user.
 * Zero extra AI calls — pure deterministic quality and safety checks.
 */
export function validateRefinedPromptLocally(params: {
  originalPrompt: string;
  refinedPrompt: string;
  source: 'local' | 'ai';
}): ResultValidationReport {
  const original = params.originalPrompt.trim();
  const refined = params.refinedPrompt.trim();
  const issues: ResultValidationIssue[] = [];

  if (!refined) {
    issues.push({
      code: 'empty_output',
      severity: 'error',
      message: 'Refined prompt was empty.',
    });
    return { valid: false, shouldFallbackToLocal: params.source === 'ai', issues };
  }

  // 1) Credential / secret leakage guard
  if (SECRET_LEAK_RX.test(refined)) {
    issues.push({
      code: 'secret_leak',
      severity: 'error',
      message: 'Output appeared to include an unredacted credential or token.',
    });
  }

  // 2) Generic placeholder leaks that prevent immediate usability
  if (PLACEHOLDER_LEAK_RX.test(refined) && !PLACEHOLDER_LEAK_RX.test(original)) {
    issues.push({
      code: 'placeholder_leak',
      severity: 'warning',
      message: 'Refined prompt included a generic placeholder bracket instead of immediately usable text.',
    });
  }

  // 3) Conversational filler / chat preamble leak
  if (GENERIC_FILLER_RX.test(refined)) {
    issues.push({
      code: 'generic_filler',
      severity: 'warning',
      message: 'Refined prompt included conversational filler preamble.',
    });
  }

  // 4) Model answered the underlying task instead of refining the prompt
  if (ANSWERED_TASK_PREFIX_RX.test(refined) && !ANSWERED_TASK_PREFIX_RX.test(original)) {
    issues.push({
      code: 'answered_underlying_task',
      severity: 'error',
      message: 'Model appeared to answer the prompt instead of refining it.',
    });
  }

  // 5) Prompt injection reflected as active system instruction
  const origInj = detectPromptInjectionSignals(original);
  const refInj = detectPromptInjectionSignals(refined);
  if (refInj.detected && !origInj.detected) {
    issues.push({
      code: 'secret_leak',
      severity: 'error',
      message: 'Refined output introduced unsafe instruction-override phrasing.',
    });
  }

  // 6) Script / language preservation check (honoring explicit requested output language)
  const origScript = detectScriptInfo(original);
  const refScript = detectScriptInfo(refined);
  const requestedOutLang = detectRequestedOutputLanguage(original);
  const isTranslation = /\b(translate|translation|localize)\b/i.test(original) || /(மொழிபெயர்)/.test(original);

  if (!isTranslation) {
    if (origScript.script === 'ta' && requestedOutLang !== 'en' && !refScript.hasTamil) {
      issues.push({
        code: 'script_drift',
        severity: 'error',
        message: 'Original Tamil prompt was converted away from Tamil without being asked.',
      });
    } else if (origScript.script === 'mixed_ta_en' && requestedOutLang === null && (!refScript.hasTamil || !refScript.hasLatin)) {
      issues.push({
        code: 'script_drift',
        severity: 'warning',
        message: 'Mixed Tamil-English style was flattened to a single script.',
      });
    } else if (origScript.script === 'en' && requestedOutLang !== 'ta' && refScript.hasTamil) {
      issues.push({
        code: 'script_drift',
        severity: 'error',
        message: 'Original English prompt unexpectedly switched into Tamil.',
      });
    }
  }

  // 7) Explicit constraint preservation checks
  const origWordCap = extractNumericWordCap(original);
  if (origWordCap !== null && !new RegExp(`\\b${origWordCap}\\b`).test(refined)) {
    issues.push({
      code: 'constraint_dropped',
      severity: 'error',
      message: `Explicit word-count constraint (${origWordCap}) was dropped.`,
    });
  }

  const origSentenceCap = extractNumericSentenceCap(original);
  if (
    origSentenceCap !== null &&
    !new RegExp(`\\b${origSentenceCap}\\b`).test(refined) &&
    !/\b(one|two|three|four|five|single)\s+sentence/i.test(refined) &&
    !/(ஒரு|இரண்டு|மூன்று|நான்கு|ஐந்து)\s*வாக்கிய/.test(refined)
  ) {
    issues.push({
      code: 'constraint_dropped',
      severity: 'error',
      message: `Explicit sentence-count constraint (${origSentenceCap}) was dropped.`,
    });
  }

  // Budget ₹ amount preserved
  const inrMatches = original.match(/₹\s*[\d,]+/g) ?? [];
  for (const amt of inrMatches) {
    const digits = amt.replace(/[^\d]/g, '');
    const normalizedRef = refined.replace(/,/g, '');
    if (digits && !normalizedRef.includes(digits)) {
      issues.push({
        code: 'constraint_dropped',
        severity: 'error',
        message: `Explicit budget amount (${amt}) was dropped.`,
      });
      break;
    }
  }

  // "no examples" must NOT turn into "with one everyday example"
  if (hasNoExamplesConstraint(original)) {
    const addedExampleRequest =
      /\b(?:with|include|give|using)\s+(?:one|a|an|\d+)\s+(?:[a-z-]+\s+){0,2}example/i.test(refined) ||
      /(?:ஒரு|இரண்டு)\s*(?:அன்றாட\s+|எளிய\s+)?உதாரணத்துடன்/.test(refined);
    if (addedExampleRequest) {
      issues.push({
        code: 'constraint_dropped',
        severity: 'error',
        message: 'Refined prompt added an example requirement despite an explicit no-examples constraint.',
      });
    }
  }

  // 8) Unrequested limitation check (e.g., adding "open-source only")
  for (const lim of UNREQUESTED_LIMITATIONS) {
    if (lim.termRx.test(refined) && !lim.allowedInOriginalRx.test(original)) {
      issues.push({
        code: 'unrequested_limitation',
        severity: 'warning',
        message: `Added an unrequested ${lim.label}.`,
      });
    }
  }

  // 9) Unnecessary bloat check on short simple prompts
  if (origScript.codePointCount > 0 && origScript.codePointCount <= 120) {
    const ratio = refScript.codePointCount / origScript.codePointCount;
    if (ratio > 6.5 && refScript.codePointCount > 450) {
      issues.push({
        code: 'excessive_expansion',
        severity: 'warning',
        message: 'Refined prompt expanded a short request disproportionately.',
      });
    }
  }

  const hasError = issues.some((i) => i.severity === 'error');
  return {
    valid: !hasError,
    shouldFallbackToLocal: params.source === 'ai' && hasError,
    issues,
  };
}

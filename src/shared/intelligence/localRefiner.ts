import type { LocalRefinementResult, RefinementStrategyId, TargetAiProfileId } from './types';
import { selectRefinementStrategy } from './strategySelector';
import { computeTokenEstimateSummary } from './tokenEstimator';

// Pure deterministic local prompt refinement — ZERO external AI calls, ZERO quota used.
// Preserves the user's objective and explicit constraints verbatim without inventing facts or intent.

const SENSITIVE_PATTERNS: { pattern: RegExp; warning: string }[] = [
  {
    pattern: /\b(sk-[a-zA-Z0-9_-]{16,}|AIza[a-zA-Z0-9_-]{20,}|gsk_[a-zA-Z0-9_-]{16,})\b/,
    warning: 'Possible API key or token detected — remove secrets before pasting into any AI platform.',
  },
  {
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
    warning: 'Email address detected — consider replacing with a placeholder if not required.',
  },
  {
    pattern: /\b(password|passcode|ssn|social security|aadhaar|pan card|credit card)\b/i,
    warning: 'Potentially sensitive personal or credential data referenced — redact real values.',
  },
];

function detectMissingInformation(prompt: string): string[] {
  const lower = prompt.toLowerCase();
  const missing: string[] = [];

  if (!/\b(audience|reader|for\s+(?:a|an|my|our)?\s*(?:manager|team|customer|beginner|developer|student|executive|client))\b/.test(lower)) {
    missing.push('Target audience (who will read or use the result)');
  }
  if (!/\b(bullet|table|json|csv|markdown|essay|email|list|outline|summary|paragraph|code|script|step-by-step|steps)\b/.test(lower)) {
    missing.push('Preferred output format (e.g. bullet list, table, code block, short email)');
  }
  if (!/\b(\d+\s*(?:words?|sentences?|bullets?|lines?|paragraphs?|points?|minutes?)|short|brief|concise|detailed|comprehensive)\b/.test(lower)) {
    missing.push('Desired length or level of detail');
  }
  if (!/\b(tone|style|formal|casual|friendly|professional|neutral|technical|simple|plain english|persuasive)\b/.test(lower)) {
    missing.push('Tone or style preference');
  }
  if (!/\b(context|background|given|based on|using|for our|we are|i am|my project)\b/.test(lower) && prompt.trim().length < 140) {
    missing.push('Relevant background or source context (only include non-sensitive details)');
  }

  return missing;
}

function extractExplicitConstraints(prompt: string): string[] {
  const lines = prompt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const constraintLines = lines.filter((line) =>
    /\b(must|should|do not|don't|avoid|never|only|limit|under \d+|at most|at least|no more than|maximum|minimum|required|without|exclude|include)\b/i.test(
      line
    )
  );
  return constraintLines.slice(0, 6);
}

function getStrategyFormatGuidance(strategy: RefinementStrategyId): string {
  switch (strategy) {
    case 'coding':
      return 'Provide clean, working code or debugging guidance, state assumptions clearly, and highlight edge cases to check.';
    case 'research':
      return 'Separate confirmed facts from assumptions, compare key options clearly, and note where citations or verification are needed.';
    case 'concise':
      return 'Keep the response brief, direct, and easy to scan without unnecessary filler.';
    case 'reasoning':
      return 'Walk through the reasoning step by step, note trade-offs, and conclude with a clear recommendation.';
    case 'content':
      return 'Draft clear, well-structured text tailored to the stated audience without inventing facts or quotes.';
    case 'structured':
      return 'Organize the response using clear headings, lists, or tables so it is immediately usable.';
    case 'detailed':
      return 'Cover the essentials thoroughly, ask clarifying questions if important details are missing, and avoid guessing.';
    case 'improve':
    default:
      return 'Respond clearly and directly, note any assumptions made, and do not fabricate missing facts.';
  }
}

export function refinePromptLocally(
  rawPrompt: string,
  options: {
    strategyOverride?: RefinementStrategyId | 'auto';
    targetProfileId?: TargetAiProfileId;
  } = {}
): LocalRefinementResult {
  const original = rawPrompt.trim();
  const selection = selectRefinementStrategy(original, options.strategyOverride);
  const missingInformation = detectMissingInformation(original);
  const explicitConstraints = extractExplicitConstraints(original);
  const sensitiveDataWarnings = SENSITIVE_PATTERNS.filter((p) => p.pattern.test(original)).map(
    (p) => p.warning
  );

  const keyChanges: string[] = [
    'Preserved your original request verbatim without changing your intent or inventing context.',
    `Applied a deterministic "${selection.strategy}" structure based on your wording.`,
  ];

  const sections: string[] = [];
  sections.push(`Task:\n${original}`);

  if (explicitConstraints.length > 0 && original.includes('\n')) {
    sections.push(`Constraints to preserve:\n${explicitConstraints.map((c) => `- ${c}`).join('\n')}`);
    keyChanges.push(`Highlighted ${explicitConstraints.length} explicit constraint line(s) from your prompt.`);
  }

  sections.push(`Output guidance:\n${getStrategyFormatGuidance(selection.strategy)}`);

  if (missingInformation.length > 0) {
    sections.push(
      `Optional details to fill in (leave out anything not needed):\n${missingInformation
        .slice(0, 4)
        .map((m) => `- ${m}: [specify if applicable]`)
        .join('\n')}`
    );
    keyChanges.push(`Listed ${Math.min(4, missingInformation.length)} optional detail(s) that could sharpen the AI response.`);
  }

  if (sensitiveDataWarnings.length > 0) {
    keyChanges.push('Flagged potentially sensitive text so you can review it before pasting elsewhere.');
  }

  const improvedPrompt = sections.join('\n\n');
  const tokenEstimate = computeTokenEstimateSummary(original, improvedPrompt);

  return {
    improvedPrompt,
    explanation:
      'Structured locally using deterministic rules inside your browser. No external AI model was called, no quota was used, and your original objective was preserved without inventing details.',
    keyChanges,
    missingInformation,
    targetedAspects: ['Clarity', 'Structure', 'Constraints'],
    strategy: selection.strategy,
    strategyReason: selection.reason,
    provenanceLabel: 'Local refinement — no AI model called.',
    sensitiveDataWarnings,
    tokenEstimate,
  };
}

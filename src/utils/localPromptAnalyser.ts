// Deterministic local prompt analysis — runs entirely in the browser.
// Makes zero network requests, zero external AI calls, and is distinct
// from Policy Intelligence risk assessments (/api/assessments/preview).

export interface LocalPromptCheck {
  id: string;
  label: string;
  present: boolean;
  note: string;
}

export interface LocalPromptAnalysis {
  wordCount: number;
  charCount: number;
  estimatedTokens: number;
  clarityLevel: 'Brief' | 'Developing' | 'Well-structured';
  checks: LocalPromptCheck[];
  suggestions: string[];
  hasPotentialSensitiveDataHint: boolean;
}

const ACTION_VERB_RE =
  /\b(explain|write|draft|summari[sz]e|compare|review|analy[sz]e|create|build|generate|design|list|outline|translate|refactor|debug|plan|evaluate|extract|rewrite|improve|describe)\b/i;

const CONTEXT_RE =
  /\b(context|background|currently|existing|because|for our|based on|using|given|audience|for someone|beginner|developer|team|customer|user|project|goal|purpose)\b/i;

const CONSTRAINT_RE =
  /\b(must|should|do not|don't|avoid|limit|max|maximum|minimum|within|only|without|keep|under|no more than|exclude|except|constraint|budget|deadline)\b/i;

const FORMAT_RE =
  /\b(bullet|bullets|list|table|json|markdown|steps|step-by-step|summary|outline|paragraph|section|sections|heading|code|diff|checklist|short|concise|brief|email|template|format|structure)\b/i;

const AUDIENCE_TONE_RE =
  /\b(tone|style|formal|casual|friendly|professional|technical|simple|plain|beginner|expert|executive|concise|detailed|persuasive|neutral)\b/i;

const SENSITIVE_HINT_RE =
  /\b(sk-[a-zA-Z0-9]{12,}|gsk_[a-zA-Z0-9]{12,}|AIza[a-zA-Z0-9_-]{16,}|password\s*[:=]|api[_ -]?key\s*[:=]|secret\s*[:=]|bearer\s+[a-zA-Z0-9._-]{16,})\b/i;

export function analysePromptLocally(rawPrompt: string): LocalPromptAnalysis {
  const prompt = rawPrompt.trim();
  const charCount = prompt.length;
  const words = prompt ? prompt.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;
  // Rough deterministic estimate (~4 characters per token for English text)
  const estimatedTokens = Math.max(1, Math.ceil(charCount / 4));

  const hasGoal = ACTION_VERB_RE.test(prompt);
  const hasContext = CONTEXT_RE.test(prompt) || wordCount >= 22;
  const hasConstraints = CONSTRAINT_RE.test(prompt);
  const hasFormat = FORMAT_RE.test(prompt);
  const hasTone = AUDIENCE_TONE_RE.test(prompt);
  const hasPotentialSensitiveDataHint = SENSITIVE_HINT_RE.test(prompt);

  const checks: LocalPromptCheck[] = [
    {
      id: 'goal',
      label: 'Clear task or action',
      present: hasGoal,
      note: hasGoal
        ? 'Action verb detected.'
        : 'Add an explicit verb (e.g., explain, review, draft, compare).',
    },
    {
      id: 'context',
      label: 'Background or audience context',
      present: hasContext,
      note: hasContext
        ? 'Some context is included.'
        : 'Specify who this is for or the situation behind the request.',
    },
    {
      id: 'constraints',
      label: 'Constraints or boundaries',
      present: hasConstraints,
      note: hasConstraints
        ? 'Boundaries or rules detected.'
        : 'Consider adding limits (length, scope, what to exclude).',
    },
    {
      id: 'format',
      label: 'Output format',
      present: hasFormat,
      note: hasFormat
        ? 'Requested structure or format detected.'
        : 'Say how you want the answer shaped (bullets, table, JSON, steps).',
    },
    {
      id: 'tone',
      label: 'Tone or level of detail',
      present: hasTone,
      note: hasTone
        ? 'Style or audience level detected.'
        : 'Optionally specify tone (simple, technical, concise, professional).',
    },
  ];

  const presentCount = checks.filter((c) => c.present).length;
  const clarityLevel: LocalPromptAnalysis['clarityLevel'] =
    presentCount >= 4 ? 'Well-structured' : presentCount >= 2 ? 'Developing' : 'Brief';

  const suggestions: string[] = [];
  if (wordCount < 6) {
    suggestions.push('Your prompt is very short. Adding 1–2 sentences of intent usually yields much better results.');
  }
  for (const c of checks) {
    if (!c.present) {
      suggestions.push(c.note);
    }
  }
  if (hasPotentialSensitiveDataHint) {
    suggestions.push(
      'A possible credential or secret pattern was detected locally. Remove secrets before sending to any external AI provider.'
    );
  }

  return {
    wordCount,
    charCount,
    estimatedTokens,
    clarityLevel,
    checks,
    suggestions,
    hasPotentialSensitiveDataHint,
  };
}

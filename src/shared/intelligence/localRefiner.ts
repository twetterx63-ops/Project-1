// Knowledge-aware deterministic local prompt refinement — ZERO external AI calls, ZERO quota used.
// Consumes the selective slice from Project 1's Internal Intelligence Knowledge Base.
// Key Stage 2A.2 guarantees:
// - Never embeds generic "[specify if applicable]" placeholders inside the copyable prompt body.
// - Respects A–E refinement depth (no_change keeps prompt verbatim; light stays concise).
// - Preserves English, Tamil, and mixed Tamil-English Unicode text without unrequested translation.
// - Never invents facts, beliefs, controversies, or unrequested analytical sections.
// - Separates helpful optional suggestions into structured metadata (missingInformation / contextBreakdown).

import { defaultKnowledgeLoader } from '../../intelligence-knowledge/loader.ts';
import type { TaskCategoryId } from '../../intelligence-knowledge/schemas.ts';
import { analyzePromptIntent } from './intentAnalyzer.ts';
import { preserveMultilingualPrompt } from './multilingual.ts';
import { selectRefinementStrategy } from './strategySelector.ts';
import { computeTokenEstimateSummary } from './tokenEstimator.ts';
import type {
  LocalRefinementResult,
  RefinementStrategyId,
  TargetAiProfileId,
} from './types.ts';

const SENSITIVE_PATTERNS: { pattern: RegExp; warning: string }[] = [
  {
    pattern: /\b(sk-[a-zA-Z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gsk_[a-zA-Z0-9_-]{16,})\b/,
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

function buildConciseIntroPrompt(original: string, primaryTask: TaskCategoryId, hasTamil: boolean): string {
  const cleaned = original.replace(/\?+\s*$/, '').trim();

  // Pure Tamil introductory query (general rule — no hardcoded entity names)
  if (hasTamil) {
    if (/யார்$/.test(cleaned)) {
      const subject = cleaned.replace(/\s*யார்$/, '').trim();
      if (primaryTask === 'spiritual_philosophical_cultural') {
        return `${subject} யார் என்பதையும், அவரின் வாழ்க்கை, போதனைகள் மற்றும் முக்கியத்துவத்தையும் எளிய தமிழில் சுருக்கமாக விளக்கவும்.`;
      }
      return `${subject} யார் என்பதை எளிய தமிழில் சுருக்கமாக அறிமுகப்படுத்தவும்.`;
    }
    if (/என்றால் என்ன$/.test(cleaned)) {
      const subject = cleaned.replace(/\s*என்றால் என்ன$/, '').trim();
      return `${subject} என்றால் என்ன என்பதை எளிய தமிழில் சுருக்கமாக விளக்கவும்.`;
    }
    return original;
  }

  // English introductory query (general task & scope rules — no hardcoded entity names)
  const whoMatch = cleaned.match(/^(who)\s+(is|was)\s+(.+)$/i);
  if (whoMatch) {
    const subject = whoMatch[3].trim();
    if (primaryTask === 'spiritual_philosophical_cultural') {
      return `Give a concise, respectful introduction to ${subject}, covering their life, teachings, and significance.`;
    }
    return `Give a concise, clear introduction to ${subject}, covering key background and significance.`;
  }

  const whatMatch = cleaned.match(/^(what)\s+(is|are)\s+(.+)$/i);
  if (whatMatch) {
    const subject = whatMatch[3].trim();
    return `Give a concise, clear explanation of ${subject}.`;
  }

  return original;
}

function getConciseTaskGuidance(
  primaryTask: TaskCategoryId,
  hasTamil: boolean,
  constraints: string[],
  expectedOutput: string | null
): string | null {
  if (primaryTask === 'translation') {
    return hasTamil
      ? 'Keep technical terms, names, and explicit language instructions intact without extra commentary.'
      : 'Translate faithfully without unrequested commentary.';
  }

  if (primaryTask === 'summarisation') {
    return 'Stick strictly to the supplied content without inventing outside facts.';
  }

  if (primaryTask === 'coding_debugging') {
    const base = 'Provide clean, working guidance, state assumptions clearly, and highlight relevant edge cases.';
    return hasTamil ? `${base} Reply in the same language mix unless requested otherwise.` : base;
  }

  if (primaryTask === 'research_fact_verification') {
    return 'Separate confirmed facts from unknowns or claims that need official-source verification. Do not fabricate citations.';
  }

  if (primaryTask === 'data_analysis') {
    return 'Base observations strictly on the provided data, explain calculations clearly, and avoid claiming unverified causation.';
  }

  if (primaryTask === 'comparison_decision_support') {
    return expectedOutput
      ? 'Keep trade-offs grounded in the stated priorities without inventing pricing or benchmarks.'
      : 'Present a concise side-by-side comparison grounded in the stated priorities and end with a conditional recommendation.';
  }

  if (primaryTask === 'business_strategy' || primaryTask === 'planning') {
    const hasBudget = constraints.some((c) => /₹|budget|free|paid/i.test(c));
    return hasBudget
      ? 'Strictly respect stated budget and resource limits, mark rough estimates clearly, and avoid recommending excluded paid options.'
      : 'Organise steps cleanly with realistic milestones while avoiding fabricated numbers.';
  }

  if (primaryTask === 'learning_education') {
    return hasTamil
      ? 'Explain clearly with a simple example in the same language mix requested.'
      : 'Explain in plain language with one clear, relatable example.';
  }

  if (primaryTask === 'writing_content_creation') {
    return 'Deliver a ready-to-use draft matching the stated tone and length without inventing unstated facts or promises.';
  }

  if (primaryTask === 'creative_work') {
    return 'Stay faithful to the stated mood and count without rigid checklists.';
  }

  if (primaryTask === 'spiritual_philosophical_cultural') {
    return 'Keep the response clear, respectful, and focused on the question without introducing unrequested controversies.';
  }

  return null;
}

export function refinePromptLocally(
  rawPrompt: string,
  options: {
    strategyOverride?: RefinementStrategyId | 'auto';
    targetProfileId?: TargetAiProfileId;
  } = {}
): LocalRefinementResult {
  const original = preserveMultilingualPrompt(rawPrompt);
  const analysis = analyzePromptIntent(original, {
    strategyOverride: options.strategyOverride,
  });
  const selection = selectRefinementStrategy(original, options.strategyOverride);
  const sensitiveDataWarnings = SENSITIVE_PATTERNS.filter((p) => p.pattern.test(original)).map(
    (p) => p.warning
  );

  // Pull ONLY the relevant slice from the validated Internal Intelligence Knowledge Base
  const knowledgeSlice = defaultKnowledgeLoader.selectKnowledge({
    taskCategories: [analysis.primaryTask, ...analysis.secondaryTasks],
    targetProfileId: options.targetProfileId ?? 'generic',
    language: analysis.language.script === 'ta'
      ? 'ta'
      : analysis.language.script === 'mixed_ta_en'
        ? 'mixed_ta_en'
        : 'en',
    includeCorePrinciples: true,
    includeContextRules: true,
    includeEfficiencyRules: true,
    includeEvaluationCriteria: false,
    includeBoundaryPolicies: false,
    maxGuidelinesPerSection: 3,
  });

  const detectedTasks: TaskCategoryId[] = [analysis.primaryTask, ...analysis.secondaryTasks];
  const kbVersion = knowledgeSlice?.knowledgeBaseVersion ?? analysis.knowledgeBaseVersion;
  const keyChanges: string[] = [];
  const clarificationQuestions: string[] = [];
  let improvedPrompt = original;
  let isNoChange = false;
  let explanation = '';

  const isIntroQuery =
    /^(who|what)\s+(is|was|are|were)\s+[^?.,]{2,60}\??$/i.test(original.trim()) ||
    /(யார்\??$|என்றால் என்ன\??$)/.test(original.trim());

  if (analysis.refinementDepth === 'no_change') {
    isNoChange = true;
    improvedPrompt = original;
    keyChanges.push('Prompt is already clear, well-scoped, and ready to use — kept unchanged.');
    explanation =
      'Already clear — no change needed. Preserved your prompt verbatim to avoid unnecessary expansion (no external AI model called).';
  } else if (analysis.refinementDepth === 'clarification_needed') {
    improvedPrompt = original;
    for (const amb of analysis.importantAmbiguities.slice(0, 3)) {
      clarificationQuestions.push(amb);
    }
    keyChanges.push('Preserved your prompt without inventing missing source text, data, or conflicting choices.');
    keyChanges.push(`Identified ${clarificationQuestions.length} blocking detail(s) to clarify before expanding.`);
    explanation =
      'Clarification needed before safe expansion. No missing facts, source content, or assumptions were invented, and no AI model was called.';
  } else if (analysis.refinementDepth === 'light') {
    if (
      isIntroQuery &&
      (analysis.primaryTask === 'general_informational' ||
        analysis.primaryTask === 'spiritual_philosophical_cultural')
    ) {
      improvedPrompt = buildConciseIntroPrompt(
        original,
        analysis.primaryTask,
        analysis.language.hasTamil
      );
      keyChanges.push('Refined into a concise, ready-to-use introductory prompt without unnecessary scope expansion.');
      keyChanges.push('Avoided generic placeholders, unrequested controversies, and fabricated assumptions.');
    } else {
      const guidance = getConciseTaskGuidance(
        analysis.primaryTask,
        analysis.language.hasTamil,
        analysis.constraints,
        analysis.expectedOutput
      );
      const langLine =
        analysis.language.hasTamil && !guidance?.includes('same language')
          ? ' Reply in the same language mix as the prompt unless requested otherwise.'
          : '';
      improvedPrompt = guidance ? `${original}\n\n${guidance}${langLine}` : original;
      keyChanges.push('Applied light task-specific clarity guidance while keeping length proportionate.');
    }
    explanation = analysis.language.hasTamil
      ? `Light local refinement (${analysis.language.label} preserved verbatim without translation). No external AI model was called.`
      : 'Light local refinement using Project 1 internal task guidance. No external AI model was called and no quota was used.';
  } else {
    // 'balanced' or 'detailed' — proportionate structure without generic placeholders
    const sections: string[] = [original];

    if (analysis.constraints.length > 0 && (analysis.refinementDepth === 'detailed' || original.includes('\n'))) {
      sections.push(
        `Preserve these requirements:\n${analysis.constraints.map((c) => `- ${c}`).join('\n')}`
      );
      keyChanges.push(`Highlighted ${analysis.constraints.length} explicit constraint(s) from your prompt.`);
    }

    const guidance = getConciseTaskGuidance(
      analysis.primaryTask,
      analysis.language.hasTamil,
      analysis.constraints,
      analysis.expectedOutput
    );
    const primaryProfile = knowledgeSlice?.tasks[0];
    const formatHint =
      analysis.refinementDepth === 'detailed' && primaryProfile?.usefulOutputFormats[0]
        ? ` Suggested format: ${primaryProfile.usefulOutputFormats[0]}.`
        : '';
    const langHint =
      analysis.language.hasTamil && !guidance?.includes('same language')
        ? ' Reply in the same language mix as the prompt unless requested otherwise.'
        : '';

    if (guidance || formatHint || langHint) {
      sections.push(`${guidance ?? 'Respond clearly, note assumptions honestly, and do not invent missing facts.'}${formatHint}${langHint}`.trim());
    }

    if (analysis.refinementDepth === 'detailed' && primaryProfile?.id === 'coding_debugging') {
      sections.push('Include clear edge-case handling and concrete verification checks without inventing unstated dependencies.');
      keyChanges.push('Added proportional engineering structure matching the prompt’s explicit technical constraints.');
    } else if (analysis.refinementDepth === 'detailed' && (primaryTaskIncludes(detectedTasks, 'business_strategy') || primaryTaskIncludes(detectedTasks, 'planning'))) {
      sections.push('Separate confirmed constraints from assumptions and list realistic phased next steps.');
      keyChanges.push('Added phased structure aligned with your stated planning/budget constraints.');
    } else {
      keyChanges.push(`Applied balanced guidance from "${primaryProfile?.name ?? 'General'}" task profile.`);
    }

    improvedPrompt = sections.join('\n\n');
    explanation = analysis.language.hasTamil
      ? `Structured locally in your browser (${analysis.language.label} preserved verbatim without translation). No external AI model was called.`
      : `Refined locally (${analysis.refinementDepth}) using Project 1 internal knowledge v${kbVersion}. No external AI model was called and no quota was used.`;
  }

  if (analysis.language.hasTamil && !isNoChange) {
    keyChanges.push(`Preserved ${analysis.language.label} Unicode text without automatic translation.`);
  }
  if (sensitiveDataWarnings.length > 0) {
    keyChanges.push('Flagged potentially sensitive text so you can review it before pasting elsewhere.');
  }

  const tokenEstimate = computeTokenEstimateSummary(original, improvedPrompt);
  const targetedAspects = isNoChange
    ? ['Intent preserved']
    : analysis.refinementDepth === 'clarification_needed'
      ? ['Ambiguity check', 'Non-fabrication']
      : ['Clarity', 'Scope control', ...(analysis.constraints.length > 0 ? ['Constraints'] : [])];

  return {
    improvedPrompt,
    explanation,
    keyChanges,
    // Strictly optional suggestions kept OUTSIDE the ready-to-use prompt body!
    missingInformation: analysis.contextAnalysis.helpfulOptional,
    targetedAspects,
    strategy: selection.strategy,
    strategyReason: selection.reason,
    provenanceLabel: 'Local refinement — no AI model called.',
    sensitiveDataWarnings,
    tokenEstimate,
    scriptInfo: analysis.language,
    detectedTasks,
    refinementDepth: analysis.refinementDepth,
    refinementDepthReason: analysis.refinementDepthReason,
    knowledgeBaseVersion: kbVersion,
    isNoChange,
    clarificationQuestions,
    contextBreakdown: analysis.contextAnalysis,
    detectionMethod: analysis.detectionMethod,
  };
}

function primaryTaskIncludes(tasks: TaskCategoryId[], target: TaskCategoryId): boolean {
  return tasks.includes(target);
}

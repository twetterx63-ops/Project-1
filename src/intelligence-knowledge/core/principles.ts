import type { CoreIntelligenceKnowledge } from '../schemas';

export const CORE_INTELLIGENCE_KNOWLEDGE: CoreIntelligenceKnowledge = {
  version: '2a.1.0',
  principles: [
    {
      id: 'core-preserve-intent',
      title: 'Preserve original user intent',
      directive: 'Keep the user’s underlying goal central. Improve how the goal is communicated without changing what the user asked for.',
      rationale: 'A refined prompt that solves a different or broader problem fails even if it sounds polished.',
      avoidBehaviours: [
        'Replacing an informational question with a research project.',
        'Shifting a beginner request into an expert-level critique.',
        'Introducing controversial framing or unrequested debates.',
      ],
    },
    {
      id: 'core-preserve-constraints',
      title: 'Preserve explicit requirements and constraints',
      directive: 'Retain every explicit budget, length, deadline, format, language, audience, exclusion, and safety constraint stated by the user.',
      rationale: 'Dropping or relaxing a stated constraint breaks real-world usability.',
      avoidBehaviours: [
        'Removing word/sentence limits.',
        'Ignoring "do not", "avoid", "under ₹X", or "without external tools" clauses.',
        'Overwriting an explicit output format.',
      ],
    },
    {
      id: 'core-no-fabrication',
      title: 'Avoid invented information',
      directive: 'Never fabricate personal context, metrics, source data, user beliefs, preferences, technical stacks, or factual claims.',
      rationale: 'Invented details mislead downstream AI models and erode user trust.',
      avoidBehaviours: [
        'Guessing a company name, framework, region, or audience not mentioned.',
        'Adding made-up numbers or citations.',
        'Assuming religious, political, or cultural beliefs from a topic query.',
      ],
    },
    {
      id: 'core-scope-control',
      title: 'Avoid unnecessary scope expansion',
      directive: 'Match the breadth of the refined prompt to the actual task complexity. Keep simple tasks simple.',
      rationale: 'Over-engineered prompts waste tokens, invite irrelevant output, and frustrate users.',
      avoidBehaviours: [
        'Attaching multi-section analytical frameworks to simple factual questions.',
        'Appending generic checklists to every prompt regardless of domain.',
        'Expanding a concise greeting, lookup, or translation into a rubric.',
      ],
    },
    {
      id: 'core-conciseness',
      title: 'Avoid unnecessary verbosity',
      directive: 'Prefer crisp, direct instructions over filler words, repetitive disclaimers, or inflated role-play preambles.',
      rationale: 'Clear instructions communicate better than long boilerplate.',
      avoidBehaviours: [
        'Repeating the original prompt word-for-word in multiple sections.',
        'Adding ceremonial "Act as a world-class..." preambles when unhelpful.',
        'Restating obvious instructions three times.',
      ],
    },
    {
      id: 'core-respect-language',
      title: 'Respect user language',
      directive: 'Preserve the user’s original language and script (English, Tamil, or mixed Tamil-English) and any requested output language.',
      rationale: 'Silent translation discards nuance and violates user expectations.',
      avoidBehaviours: [
        'Automatically translating Tamil prompts into English.',
        'Flattening mixed Tamil-English prompts into single-language prose.',
        'Overriding an explicit target language instruction.',
      ],
    },
    {
      id: 'core-proportionate-ambiguity',
      title: 'Handle ambiguity proportionately',
      directive: 'Treat mild ambiguity gracefully with sensible, minimal framing. Reserve follow-up questions strictly for ambiguities that materially change the output.',
      rationale: 'Not every underspecified detail blocks a useful answer.',
      avoidBehaviours: [
        'Blocking a simple question with five mandatory clarifying questions.',
        'Treating missing tone or audience as critical when a neutral clear answer works.',
      ],
    },
    {
      id: 'core-clarify-only-when-needed',
      title: 'Ask clarification only when necessary',
      directive: 'Use "clarification_needed" only when essential inputs are missing and guessing would likely produce a wrong or unusable result.',
      rationale: 'Unnecessary friction violates Project 1’s zero-friction promise.',
      avoidBehaviours: [
        'Asking for optional formatting tweaks before helping.',
        'Refusing to refine a reasonably clear short question.',
      ],
    },
    {
      id: 'core-ready-to-use',
      title: 'Produce ready-to-use prompts',
      directive: 'Deliver a prompt the user can immediately paste into another AI platform without completing mandatory generic placeholders.',
      rationale: 'Optional suggestions belong beside the prompt, not blocking inside it.',
      avoidBehaviours: [
        'Embedding compulsory "[INSERT X]" blanks for non-essential details.',
        'Leaving meta-commentary mixed into the copyable prompt text.',
      ],
    },
  ],
  refinementDepths: [
    {
      id: 'no_change',
      code: 'A',
      label: 'No change',
      whenToUse: 'The original prompt is already clear, specific, well-scoped, and ready to send as written.',
      expectedAction: 'Preserve the original prompt verbatim and note briefly that it is already clear (optional tips kept separate).',
      doNotUseWhen: 'There are meaningful clarity gaps, buried constraints, or missing essential context.',
    },
    {
      id: 'light',
      code: 'B',
      label: 'Light',
      whenToUse: 'A concise question or instruction needs only minor clarity, structure, or wording polish.',
      expectedAction: 'Keep length close to the original; clarify phrasing and preserve intent without adding heavy sections or checklists.',
      doNotUseWhen: 'The task genuinely requires multi-step constraints, architecture criteria, or missing critical context.',
      shortPromptWarning: 'Short prompts that are already clear (e.g. introductory questions or simple lookups) should use "no_change" or "light", never automatic "detailed".',
    },
    {
      id: 'balanced',
      code: 'C',
      label: 'Balanced',
      whenToUse: 'The prompt benefits from moderate organisation, explicit key requirements, and a clear output format matching the task.',
      expectedAction: 'Structure objective, preserved constraints, and sensible output expectations without bloated boilerplate.',
      doNotUseWhen: 'A single-sentence prompt would become over-engineered or when critical facts are missing.',
    },
    {
      id: 'detailed',
      code: 'D',
      label: 'Detailed',
      whenToUse: 'Genuine task complexity requires comprehensive instructions (e.g. multi-constraint engineering, formal analysis, multi-stage plans).',
      expectedAction: 'Break down scope, constraints, edge cases, evaluation criteria, and deliverables cleanly while avoiding invented facts.',
      doNotUseWhen: 'Prompt length alone is short or the task is a simple factual, cultural, translation, or greeting query.',
      shortPromptWarning: 'Never classify a short prompt as "detailed" purely based on character or token count.',
    },
    {
      id: 'clarification_needed',
      code: 'E',
      label: 'Clarification needed',
      whenToUse: 'Critical information is missing or requirements conflict directly, so guessing would likely produce the wrong or harmful output.',
      expectedAction: 'Identify the minimal 1–3 blocking questions or highlight the exact conflict concisely; optionally offer a safe non-destructive starting version.',
      doNotUseWhen: 'A safe, useful, neutral prompt can already be produced without the missing detail.',
    },
  ],
  multilingualRules: [
    {
      id: 'ml-preserve-script',
      supportedLanguages: ['en', 'ta', 'mixed_ta_en'],
      directive: 'Preserve original English, Tamil, and mixed Tamil-English Unicode text without unrequested translation or transliteration.',
      honestLimitation: 'Current deterministic checks use Unicode script ranges and limited keyword cues; they do not perform deep multilingual semantic understanding.',
    },
    {
      id: 'ml-explicit-output-language',
      supportedLanguages: ['en', 'ta', 'mixed_ta_en'],
      directive: 'When the user requests a specific output language (for example, explaining an English topic in Tamil or translating Tamil to English), preserve that directive explicitly.',
      honestLimitation: 'Script detection identifies characters present, not necessarily the intended output language if stated idiomatically.',
    },
    {
      id: 'ml-cultural-neutrality',
      supportedLanguages: ['en', 'ta', 'mixed_ta_en'],
      directive: 'Treat devotional, spiritual, philosophical, and cultural prompts in Tamil or English respectfully and neutrally without assuming personal beliefs.',
      honestLimitation: 'Nuanced cultural register and honorific preferences may benefit from explicit user guidance when important.',
    },
  ],
};

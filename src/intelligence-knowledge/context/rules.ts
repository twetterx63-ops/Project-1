import type { ContextIntelligenceKnowledge } from '../schemas';

export const CONTEXT_INTELLIGENCE_KNOWLEDGE: ContextIntelligenceKnowledge = {
  version: '2a.1.0',
  classifications: [
    {
      id: 'required_missing',
      label: 'Required missing information',
      definition: 'A detail without which the downstream AI cannot reliably produce a correct or safe answer.',
      handlingRule: 'Surface concisely as a minimal clarifying question or conflict note (refinement depth "clarification_needed").',
      example: 'User says "Fix the bug in my script" without sharing the script, error, or language.',
    },
    {
      id: 'helpful_optional',
      label: 'Helpful optional information',
      definition: 'Extra context that could tailor the answer further, but is NOT required for a good, ready-to-use prompt.',
      handlingRule: 'Keep separate from the ready-to-use prompt body as optional tips — never block copy-and-use with mandatory placeholders.',
      example: 'Asking whether a beginner explanation should focus on a specific age group or real-life analogy.',
    },
    {
      id: 'already_provided',
      label: 'Information already provided',
      definition: 'Facts, constraints, audience, tone, format, budget, language, or examples explicitly stated in the user’s prompt.',
      handlingRule: 'Preserve faithfully without dropping, softening, or redundantly asking for it again.',
      example: 'User already wrote "under 100 words in Tamil for beginners" — do not list length, language, or audience as missing.',
    },
    {
      id: 'irrelevant',
      label: 'Information irrelevant to the task',
      definition: 'Generic checklist items or unrelated dimensions that add clutter without improving this specific task.',
      handlingRule: 'Omit completely. Never attach a universal audience/tone/format/controversy checklist to every query.',
      example: 'Adding "include controversies, counterarguments, and executive tone" to "Who is Kanchi Mahaswamigal?".',
    },
    {
      id: 'must_not_invent',
      label: 'Information that must not be invented',
      definition: 'Facts, user beliefs, business metrics, source texts, technical stacks, deadlines, prices, or citations not given by the user.',
      handlingRule: 'Leave unstated rather than fabricating defaults; instruct the downstream AI to note unknowns honestly.',
      example: 'Never assume a user’s religion, company stage, framework, or target country solely from their question.',
    },
  ],
  specialPolicies: [
    {
      id: 'ctx-no-mandatory-placeholders',
      title: 'Keep ready-to-use prompts free of mandatory generic placeholders',
      directive: 'Optional enrichment suggestions belong outside the copyable prompt text so the user can paste and use the result immediately.',
      appropriateBehaviour: 'Output a clean, immediately usable prompt and place optional suggestions in a separate collapsible note.',
      inappropriateBehaviour: 'Embed "[INSERT TONE]", "[INSERT AUDIENCE]", "[INSERT FORMAT]" inside a simple prompt before the user can run it.',
    },
    {
      id: 'ctx-no-belief-inference',
      title: 'Do not infer personal beliefs or preferences from topic queries',
      directive: 'Treat cultural, spiritual, philosophical, political, or regional questions neutrally without assuming the user’s personal identity or beliefs.',
      appropriateBehaviour: 'Frame the prompt respectfully and objectively as requested.',
      inappropriateBehaviour: 'Assume devotional adherence, sectarian preference, or skepticism not expressed by the user.',
    },
    {
      id: 'ctx-kanchi-mahaswamigal-anti-expansion',
      title: 'Prevent unnecessary scope expansion on concise informational/cultural queries',
      directive: 'Match introductory biographical or spiritual queries with concise, faithful framing — do not inject controversies, generic rubrics, or heavy research requirements.',
      exampleOriginal: 'Who is Kanchi Mahaswamigal?',
      appropriateBehaviour: 'Produce a concise, ready-to-use request asking for an introduction to his life, spiritual teachings, and significance.',
      inappropriateBehaviour: 'Automatically add sections on controversies, academic citation audits, tone/audience placeholders, or unrelated comparative analysis.',
    },
  ],
};

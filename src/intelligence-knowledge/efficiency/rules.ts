import type { EfficiencyIntelligenceKnowledge } from '../schemas';

export const EFFICIENCY_INTELLIGENCE_KNOWLEDGE: EfficiencyIntelligenceKnowledge = {
  version: '2a.1.0',
  rules: [
    {
      id: 'eff-no-repetition',
      title: 'Avoid repeated instructions',
      directive: 'Say each requirement once clearly instead of repeating the original prompt inside multiple wrapper sections.',
      caveat: 'Re-stating one critical safety or length constraint at the end may help on very long prompts, but avoid routine duplication.',
    },
    {
      id: 'eff-no-unnecessary-expansion',
      title: 'Avoid unnecessary prompt expansion',
      directive: 'Only add structure or instructions when they clearly improve clarity, accuracy, or constraint adherence for the specific task.',
      caveat: 'Brief, targeted additions can help complex tasks; bloated boilerplate hurts readability and wastes tokens.',
    },
    {
      id: 'eff-relevant-context-only',
      title: 'Select only relevant context',
      directive: 'Include knowledge, constraints, and examples that apply to the user’s active task rather than attaching generic checklists or the full knowledge base.',
      caveat: 'Omitting truly required context causes rework, which costs more overall than a concise relevant detail.',
    },
    {
      id: 'eff-preserve-constraints',
      title: 'Maintain explicit constraints',
      directive: 'Never trim budget limits, length caps, exclusions, or language directives just to make a prompt shorter.',
      caveat: 'A shorter prompt that violates a constraint is less efficient because the user has to re-prompt.',
    },
    {
      id: 'eff-size-vs-complexity',
      title: 'Distinguish prompt size from task complexity',
      directive: 'Do not assume a short prompt is simple or needs heavy expansion, and do not assume a long prompt always needs splitting.',
      caveat: 'Example: "Who is Kanchi Mahaswamigal?" is short and low-complexity; "Design an offline-first sync protocol" is short and high-complexity.',
    },
    {
      id: 'eff-input-vs-output-tokens',
      title: 'Distinguish estimated input tokens from expected output tokens',
      directive: 'Keep prompt size estimates separate from likely response length; a concise prompt can still request a very long output.',
      caveat: 'Most downstream API cost and latency often come from generated output tokens, not just input prompt size.',
    },
    {
      id: 'eff-estimated-cost-vs-spend',
      title: 'Distinguish estimated API cost from actual spending',
      directive: 'Never present rough token-based estimates as actual billed charges or confirmed savings.',
      caveat: 'Billing depends on provider tokenisers, model pricing tiers, caching, retries, and free-tier quotas.',
    },
    {
      id: 'eff-token-uncertainty',
      title: 'Communicate token estimate uncertainty honestly',
      directive: 'Label heuristic estimates (ASCII code points / 4, Tamil/Unicode code points / 2) as approximate and never claim exact provider counts.',
      caveat: 'Project 1 uses zero-cost local heuristics — no paid tokenisation service is used in Stage 2A.1.',
    },
  ],
  disclaimers: [
    'Fewer tokens do not always produce better results; clarity and completeness matter more than aggressive shortening.',
    'Do not claim token, cost, or time savings without measured supporting evidence.',
    'No paid tokenisation service is required or enabled in Stage 2A.1.',
  ],
};

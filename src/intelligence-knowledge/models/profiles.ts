import type { ModelKnowledgeProfile } from '../schemas';

// Model & platform intelligence profiles (Stage 2A.1).
// Strict honesty policy:
// - Platform-level guidance is separated from exact model-version capabilities.
// - Unverified model limits, pricing, benchmarks, and quotas are explicitly marked "unknown".
// - Zero live API calls or external research were executed to generate these entries.
// - No model-ranking engine is implemented in Stage 2A.1.

const VERIFICATION_DATE = '2026-12-24';
const OFFLINE_UNKNOWN_REASON =
  'Not verified against live provider documentation in Stage 2A.1 (offline, ₹0 incremental budget).';

export const MODEL_KNOWLEDGE_PROFILES: ModelKnowledgeProfile[] = [
  {
    id: 'generic',
    targetProfileId: 'generic',
    provider: 'Portable baseline',
    displayName: 'Generic AI',
    profileLevel: 'generic_baseline',
    dataConfidence: 'general_guidance',
    availabilityStatus: 'profile_only_no_api_key_required',
    supportedInputTypes: {
      status: 'unknown',
      reason: 'Varies by target provider, plan, and specific model version.',
    },
    relevantCapabilities: [
      'Works as a clean, portable instruction format across text-based AI assistants.',
    ],
    knownLimitations: [
      'Cannot assume provider-specific tags, tool-calling features, or exact context windows.',
    ],
    promptingGuidance: [
      'State the task directly with explicit constraints preserved.',
      'Specify desired output format only when helpful for the task.',
      'Avoid platform-proprietary syntax or unverified parameter flags.',
    ],
    officialSources: [],
    verificationDate: VERIFICATION_DATE,
    exactModelVersions: [],
    rankingDisclaimer: 'Baseline portable profile — not a model ranking or capability benchmark.',
  },
  {
    id: 'openai',
    targetProfileId: 'openai',
    provider: 'OpenAI',
    displayName: 'ChatGPT / OpenAI',
    profileLevel: 'platform_level',
    dataConfidence: 'platform_docs_only',
    availabilityStatus: 'profile_only_no_api_key_required',
    supportedInputTypes: {
      status: 'unknown',
      reason: 'Input modalities depend on the specific OpenAI model and ChatGPT tier selected by the user; not verified live in Stage 2A.1.',
    },
    relevantCapabilities: [
      'Platform-level guidance focuses on clear instructions, structured delimiters, and explicit output criteria.',
    ],
    knownLimitations: [
      'Exact context window, model availability, reasoning modes, and rate quotas vary by model and account tier.',
    ],
    promptingGuidance: [
      'Place core instructions first and separate reference text cleanly using clear headings or delimiters.',
      'State explicit output format and length constraints directly rather than relying on implied formatting.',
      'For complex tasks, invite brief structured reasoning or step checks without unnecessary boilerplate.',
    ],
    officialSources: [
      {
        label: 'OpenAI Prompt Engineering Guide (official docs)',
        url: 'https://platform.openai.com/docs/guides/prompt-engineering',
        scope: 'prompting',
      },
      {
        label: 'OpenAI Usage Policies (official portal)',
        url: 'https://openai.com/policies/usage-policies/',
        scope: 'policy',
      },
    ],
    verificationDate: VERIFICATION_DATE,
    exactModelVersions: [
      {
        modelIdentifier: 'openai-exact-version-unpinned',
        availabilityStatus: 'unverified_in_stage_2a1',
        contextLimitTokens: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        reasoningCapabilities: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        pricingSummary: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        quotaSummary: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        benchmarks: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        notes: 'Platform-level prompting guidance only; pin and verify specific model versions before claiming limits or prices.',
      },
    ],
    rankingDisclaimer: 'Platform prompting profile only — no live API connection, pricing, or ranking claim.',
  },
  {
    id: 'anthropic',
    targetProfileId: 'anthropic',
    provider: 'Anthropic',
    displayName: 'Claude / Anthropic',
    profileLevel: 'platform_level',
    dataConfidence: 'platform_docs_only',
    availabilityStatus: 'profile_only_no_api_key_required',
    supportedInputTypes: {
      status: 'unknown',
      reason: 'Input modalities depend on the specific Claude model and product plan; not verified live in Stage 2A.1.',
    },
    relevantCapabilities: [
      'Platform-level guidance highlights explicit task clarity, clean structural separation (e.g. headings or XML-style tags when helpful), and direct constraints.',
    ],
    knownLimitations: [
      'Exact context window, model releases, extended-thinking availability, and usage limits depend on the specific model and subscription tier.',
    ],
    promptingGuidance: [
      'Be explicit about desired outcome, scope, and what to avoid rather than relying on hints.',
      'Use clean structural sections or simple tags only when separating long context/data from instructions genuinely helps.',
      'Keep prompts concise and avoid over-constraining simple informational questions.',
    ],
    officialSources: [
      {
        label: 'Anthropic Prompt Engineering Overview (official docs)',
        url: 'https://docs.anthropic.com/en/docs/build-with-claude/prompt-engineering/overview',
        scope: 'prompting',
      },
      {
        label: 'Anthropic Usage Policy (official portal)',
        url: 'https://www.anthropic.com/legal/aup',
        scope: 'policy',
      },
    ],
    verificationDate: VERIFICATION_DATE,
    exactModelVersions: [
      {
        modelIdentifier: 'anthropic-exact-version-unpinned',
        availabilityStatus: 'unverified_in_stage_2a1',
        contextLimitTokens: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        reasoningCapabilities: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        pricingSummary: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        quotaSummary: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        benchmarks: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        notes: 'Platform-level prompting guidance only; exact Claude model specifications are unverified in Stage 2A.1.',
      },
    ],
    rankingDisclaimer: 'Platform prompting profile only — no live API connection, pricing, or ranking claim.',
  },
  {
    id: 'gemini',
    targetProfileId: 'gemini',
    provider: 'Google',
    displayName: 'Gemini / Google',
    profileLevel: 'platform_level',
    dataConfidence: 'platform_docs_only',
    availabilityStatus: 'profile_only_no_api_key_required',
    supportedInputTypes: {
      status: 'unknown',
      reason: 'Supported modalities depend on the specific Gemini model version and app surface; not verified live in Stage 2A.1.',
    },
    relevantCapabilities: [
      'Platform-level guidance emphasises clear, direct instructions, explicit output format expectations, and structured context blocks.',
    ],
    knownLimitations: [
      'Exact context window, model variants, grounding features, and free/paid quota limits change over time and depend on account tier.',
    ],
    promptingGuidance: [
      'State the goal clearly with concrete output structure when useful.',
      'Place source context cleanly before the final question or formatting instruction for longer prompts.',
      'Avoid requesting fabricated citations or claiming live web lookup unless the destination tool explicitly supports it.',
    ],
    officialSources: [
      {
        label: 'Google Gemini Prompting Strategies (official docs)',
        url: 'https://ai.google.dev/gemini-api/docs/prompting-strategies',
        scope: 'prompting',
      },
      {
        label: 'Google Generative AI Prohibited Use Policy (official portal)',
        url: 'https://policies.google.com/terms/generative-ai/use-policy',
        scope: 'policy',
      },
    ],
    verificationDate: VERIFICATION_DATE,
    exactModelVersions: [
      {
        modelIdentifier: 'gemini-exact-version-unpinned',
        availabilityStatus: 'unverified_in_stage_2a1',
        contextLimitTokens: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        reasoningCapabilities: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        pricingSummary: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        quotaSummary: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        benchmarks: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        notes: 'Platform-level prompting guidance only; exact Gemini model limits and pricing are unverified in Stage 2A.1.',
      },
    ],
    rankingDisclaimer: 'Platform prompting profile only — no live API connection, pricing, or ranking claim.',
  },
  {
    id: 'grok',
    targetProfileId: 'grok',
    provider: 'xAI',
    displayName: 'Grok / xAI',
    profileLevel: 'platform_level',
    dataConfidence: 'limited_public_docs',
    availabilityStatus: 'profile_only_no_api_key_required',
    supportedInputTypes: {
      status: 'unknown',
      reason: 'Supported input types and tier features were not verified live in Stage 2A.1.',
    },
    relevantCapabilities: [
      'Use clean, portable prompting practices until exact xAI model capabilities are verified.',
    ],
    knownLimitations: [
      'Limited verified prompting specifics in this offline Stage 2A.1 profile; exact context limits, pricing, and quotas are unknown.',
    ],
    promptingGuidance: [
      'Write clear, direct task instructions with explicit constraints and scope boundaries.',
      'Ask the assistant to flag uncertainty rather than guessing on time-sensitive topics.',
      'Avoid assuming platform-specific parameters or live data access.',
    ],
    officialSources: [
      {
        label: 'xAI Documentation Portal (official docs)',
        url: 'https://docs.x.ai/',
        scope: 'overview',
      },
    ],
    verificationDate: VERIFICATION_DATE,
    exactModelVersions: [
      {
        modelIdentifier: 'grok-exact-version-unpinned',
        availabilityStatus: 'unverified_in_stage_2a1',
        contextLimitTokens: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        reasoningCapabilities: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        pricingSummary: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        quotaSummary: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        benchmarks: { status: 'unknown', reason: OFFLINE_UNKNOWN_REASON },
        notes: 'Platform-level portable guidance only; exact Grok model specifications are unverified in Stage 2A.1.',
      },
    ],
    rankingDisclaimer: 'Platform prompting profile only — no live API connection, pricing, or ranking claim.',
  },
];

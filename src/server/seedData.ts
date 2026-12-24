// Verified official provider policy portals and factual summaries.
// Do NOT invent policy quotes, unpublished versions, or unverified publication dates.

export interface PolicyLibrarySeed {
  slug: string;
  provider: 'openai' | 'anthropic' | 'gemini';
  title: string;
  category: string;
  officialSourceUrl: string;
  factualSummary: string;
  lastVerifiedDate: string;
  versionOrDate: string;
  verificationStatus: 'portal_verified' | 'requires_manual_review';
  applicableRegion: string;
}

export const POLICY_LIBRARY_SEEDS: PolicyLibrarySeed[] = [
  {
    slug: 'openai-usage-policies',
    provider: 'openai',
    title: 'OpenAI Usage Policies',
    category: 'Acceptable Use',
    officialSourceUrl: 'https://openai.com/policies/usage-policies/',
    factualSummary:
      'Official portal outlining general acceptable-use expectations across OpenAI services, including restrictions on unlawful, deceptive, or harmful uses. Always read the live page directly for current wording.',
    lastVerifiedDate: 'Not live-synced (verify directly)',
    versionOrDate: 'Check official portal',
    verificationStatus: 'portal_verified',
    applicableRegion: 'Global',
  },
  {
    slug: 'openai-policies-hub',
    provider: 'openai',
    title: 'OpenAI Policies & Terms Hub',
    category: 'Privacy & Terms',
    officialSourceUrl: 'https://openai.com/policies/',
    factualSummary:
      'Central directory linking to OpenAI terms of service, privacy policy, API data-usage documentation, and service-specific guidelines.',
    lastVerifiedDate: 'Not live-synced (verify directly)',
    versionOrDate: 'Check official portal',
    verificationStatus: 'portal_verified',
    applicableRegion: 'Global',
  },
  {
    slug: 'openai-api-enterprise-privacy',
    provider: 'openai',
    title: 'OpenAI Enterprise & API Privacy Documentation',
    category: 'Privacy & Regulatory',
    officialSourceUrl: 'https://openai.com/enterprise-privacy/',
    factualSummary:
      'Official overview describing data handling and privacy commitments for OpenAI API and business customers. Verify retention terms against your active agreement.',
    lastVerifiedDate: 'Not live-synced (verify directly)',
    versionOrDate: 'Check official portal',
    verificationStatus: 'portal_verified',
    applicableRegion: 'Global',
  },
  {
    slug: 'anthropic-usage-policy',
    provider: 'anthropic',
    title: 'Anthropic Usage Policy (AUP)',
    category: 'Acceptable Use',
    officialSourceUrl: 'https://www.anthropic.com/legal/aup',
    factualSummary:
      'Official Anthropic Acceptable Use Policy covering prohibited and high-risk use categories across Claude API and web services. Consult the linked page for current requirements.',
    lastVerifiedDate: 'Not live-synced (verify directly)',
    versionOrDate: 'Check official portal',
    verificationStatus: 'portal_verified',
    applicableRegion: 'Global',
  },
  {
    slug: 'anthropic-commercial-terms',
    provider: 'anthropic',
    title: 'Anthropic Commercial Terms & Legal Hub',
    category: 'Privacy & Terms',
    officialSourceUrl: 'https://www.anthropic.com/legal/commercial-terms',
    factualSummary:
      'Official legal portal containing commercial terms applicable to Anthropic API and enterprise customers, including ownership and compliance responsibilities.',
    lastVerifiedDate: 'Not live-synced (verify directly)',
    versionOrDate: 'Check official portal',
    verificationStatus: 'portal_verified',
    applicableRegion: 'Global',
  },
  {
    slug: 'anthropic-privacy-policy',
    provider: 'anthropic',
    title: 'Anthropic Privacy Policy',
    category: 'Privacy & Regulatory',
    officialSourceUrl: 'https://www.anthropic.com/legal/privacy',
    factualSummary:
      'Official privacy documentation explaining how Anthropic processes account and service data across jurisdictions.',
    lastVerifiedDate: 'Not live-synced (verify directly)',
    versionOrDate: 'Check official portal',
    verificationStatus: 'portal_verified',
    applicableRegion: 'Global',
  },
  {
    slug: 'gemini-prohibited-use',
    provider: 'gemini',
    title: 'Google Generative AI Prohibited Use Policy',
    category: 'Acceptable Use',
    officialSourceUrl: 'https://policies.google.com/terms/generative-ai/use-policy',
    factualSummary:
      'Official Google policy defining prohibited uses for generative AI products and APIs, including dangerous, deceptive, illegal, or abusive content categories.',
    lastVerifiedDate: 'Not live-synced (verify directly)',
    versionOrDate: 'Check official portal',
    verificationStatus: 'portal_verified',
    applicableRegion: 'Global',
  },
  {
    slug: 'gemini-api-terms',
    provider: 'gemini',
    title: 'Gemini API Additional Terms of Service',
    category: 'Privacy & Terms',
    officialSourceUrl: 'https://ai.google.dev/gemini-api/terms',
    factualSummary:
      'Official developer terms covering Gemini API usage, rate limits, regional restrictions, and differences between unpaid and paid API tiers.',
    lastVerifiedDate: 'Not live-synced (verify directly)',
    versionOrDate: 'Check official portal',
    verificationStatus: 'portal_verified',
    applicableRegion: 'Global',
  },
  {
    slug: 'google-privacy-policy',
    provider: 'gemini',
    title: 'Google Privacy Policy',
    category: 'Privacy & Regulatory',
    officialSourceUrl: 'https://policies.google.com/privacy',
    factualSummary:
      'Official Google privacy notice detailing data collection, processing choices, and privacy controls across Google services.',
    lastVerifiedDate: 'Not live-synced (verify directly)',
    versionOrDate: 'Check official portal',
    verificationStatus: 'portal_verified',
    applicableRegion: 'Global',
  },
  {
    slug: 'security-agent-best-practices',
    provider: 'openai',
    title: 'Developer Security & Secret Hygiene Topic',
    category: 'Security & Agents',
    officialSourceUrl: 'https://openai.com/policies/',
    factualSummary:
      'Illustrative internal topic reminding teams to keep API keys, passwords, production secrets, and unapproved external network access out of prompts and coding-agent sessions.',
    lastVerifiedDate: 'Requires manual review',
    versionOrDate: 'Internal guideline',
    verificationStatus: 'requires_manual_review',
    applicableRegion: 'Global',
  },
];

export interface ModelPricingSeed {
  slug: string;
  provider: 'openai' | 'anthropic' | 'gemini';
  model: string;
  inputPricePerMillionUsd: number;
  outputPricePerMillionUsd: number;
  usdToInrRate: number;
  effectiveDate: string;
  sourceUrl: string;
  lastVerificationDate: string;
  verificationNote: string;
}

export const MODEL_PRICING_SEEDS: ModelPricingSeed[] = [
  {
    slug: 'openai-gpt-4o',
    provider: 'openai',
    model: 'gpt-4o',
    inputPricePerMillionUsd: 2.5,
    outputPricePerMillionUsd: 10.0,
    usdToInrRate: 84,
    effectiveDate: 'Reference baseline',
    sourceUrl: 'https://openai.com/api/pricing/',
    lastVerificationDate: 'Verify on official page',
    verificationNote: 'Illustrative reference rate — confirm current rates on OpenAI Pricing.',
  },
  {
    slug: 'openai-gpt-4o-mini',
    provider: 'openai',
    model: 'gpt-4o-mini',
    inputPricePerMillionUsd: 0.15,
    outputPricePerMillionUsd: 0.6,
    usdToInrRate: 84,
    effectiveDate: 'Reference baseline',
    sourceUrl: 'https://openai.com/api/pricing/',
    lastVerificationDate: 'Verify on official page',
    verificationNote: 'Illustrative reference rate — confirm current rates on OpenAI Pricing.',
  },
  {
    slug: 'anthropic-claude-sonnet',
    provider: 'anthropic',
    model: 'claude-sonnet',
    inputPricePerMillionUsd: 3.0,
    outputPricePerMillionUsd: 15.0,
    usdToInrRate: 84,
    effectiveDate: 'Reference baseline',
    sourceUrl: 'https://www.anthropic.com/pricing',
    lastVerificationDate: 'Verify on official page',
    verificationNote: 'Illustrative reference rate — confirm current rates on Anthropic Pricing.',
  },
  {
    slug: 'anthropic-claude-haiku',
    provider: 'anthropic',
    model: 'claude-haiku',
    inputPricePerMillionUsd: 0.8,
    outputPricePerMillionUsd: 4.0,
    usdToInrRate: 84,
    effectiveDate: 'Reference baseline',
    sourceUrl: 'https://www.anthropic.com/pricing',
    lastVerificationDate: 'Verify on official page',
    verificationNote: 'Illustrative reference rate — confirm current rates on Anthropic Pricing.',
  },
  {
    slug: 'gemini-helium',
    provider: 'gemini',
    model: 'gemini-helium',
    inputPricePerMillionUsd: 0.3,
    outputPricePerMillionUsd: 2.5,
    usdToInrRate: 84,
    effectiveDate: 'Reference baseline',
    sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing',
    lastVerificationDate: 'Verify on official page',
    verificationNote: 'Illustrative reference rate — confirm current rates on Google AI Pricing.',
  },
  {
    slug: 'gemini-3.5-flash-lite',
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    inputPricePerMillionUsd: 0.1,
    outputPricePerMillionUsd: 0.4,
    usdToInrRate: 84,
    effectiveDate: 'Reference baseline',
    sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing',
    lastVerificationDate: 'Verify on official page',
    verificationNote: 'Illustrative reference rate — confirm current rates on Google AI Pricing.',
  },
];

export const PLAN_ENTITLEMENTS: Record<
  'starter' | 'professional' | 'business',
  {
    label: string;
    monthlyPriceInr: number;
    monthlyAssessmentLimit: number;
    monthlyUsageRecordLimit: number;
    maxProjects: number;
  }
> = {
  starter: {
    label: 'Starter (Proposed)',
    monthlyPriceInr: 499,
    monthlyAssessmentLimit: 50,
    monthlyUsageRecordLimit: 250,
    maxProjects: 3,
  },
  professional: {
    label: 'Professional (Proposed)',
    monthlyPriceInr: 999,
    monthlyAssessmentLimit: 250,
    monthlyUsageRecordLimit: 1500,
    maxProjects: 10,
  },
  business: {
    label: 'Business (Proposed)',
    monthlyPriceInr: 2999,
    monthlyAssessmentLimit: 1500,
    monthlyUsageRecordLimit: 10000,
    maxProjects: 50,
  },
};

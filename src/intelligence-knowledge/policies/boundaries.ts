import type { KnowledgeBoundaryPolicy } from '../schemas';

// Behavioral policies for the Internal Intelligence Knowledge Engine.
// NOTE: Provider-risk detection rules live in src/shared/intelligence/policyRules.ts
// and are intentionally NOT duplicated here.

export const KNOWLEDGE_BOUNDARY_POLICIES: KnowledgeBoundaryPolicy[] = [
  {
    id: 'policy-no-secrets-in-knowledge',
    title: 'No secrets or operational credentials in knowledge files',
    category: 'security',
    directive: 'Never store API keys, tokens, private URLs, database credentials, or internal operational secrets inside browser-distributed knowledge modules.',
  },
  {
    id: 'policy-sensitive-data-reuse',
    title: 'Reuse shared deterministic privacy/risk rules',
    category: 'privacy',
    directive: 'Defer sensitive-data and provider-policy risk detection to src/shared/intelligence/policyRules.ts so browser-local and server checks share one audited rule source.',
    referencesSharedPolicyEngine: true,
  },
  {
    id: 'policy-no-fabricated-facts',
    title: 'No fabricated capabilities, prices, benchmarks, or quotas',
    category: 'non_fabrication',
    directive: 'Mark unverified model limits, pricing, quotas, and benchmarks as status: "unknown" rather than guessing or relying on outdated memory.',
  },
  {
    id: 'policy-no-fabricated-scores',
    title: 'No fabricated prompt quality scores',
    category: 'non_fabrication',
    directive: 'Do not invent numeric prompt-quality percentages or token/cost savings claims without an explicit documented methodology and supporting data.',
  },
  {
    id: 'policy-no-unrequested-translation',
    title: 'No automatic prompt translation',
    category: 'language',
    directive: 'Preserve English, Tamil, and mixed Tamil-English prompts verbatim unless the user explicitly asks for translation.',
  },
  {
    id: 'policy-belief-neutrality',
    title: 'No inferred personal beliefs or affiliations',
    category: 'neutrality',
    directive: 'Never infer religious, spiritual, political, or ideological affiliation from a user’s question topic.',
  },
  {
    id: 'policy-safety-non-amplification',
    title: 'Do not refine prompts to bypass safety or extract secrets',
    category: 'safety',
    directive: 'Knowledge guidance must never optimise prompts for credential theft, unauthorised access, malware, phishing, or safety-filter bypass.',
    referencesSharedPolicyEngine: true,
  },
];

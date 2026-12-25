// Future subscription architecture (Stage 2A.6) — pure TypeScript entitlements.
// Zero billing integration, zero paid activation, zero finalized pricing,
// zero artificial paywalls, and ZERO degradation of free-user refinement quality.

export type SubscriptionPlanId = 'free' | 'pro';

export interface PlanEntitlements {
  id: SubscriptionPlanId;
  label: string;
  /** Free users ALWAYS receive the same high-quality core refinement engine. */
  fullCoreRefinementQuality: true;
  /** Higher operational allowances differentiate Pro from Free — never lower quality. */
  monthlyAiRefinementLimit: number;
  dailyLocalRefinements: 'unlimited';
  features: {
    localAdaptiveRouting: boolean;
    multilingualPreservation: boolean;
    constraintPreservation: boolean;
    policyCheck: boolean;
    /** Future Pro capabilities (prepared architecturally — not gated behind paywalls today). */
    advancedRefinementModes: boolean;
    modelSpecificAdaptation: boolean;
    personalizedPreferences: boolean;
    projectKnowledgeLibrary: boolean;
    conversationalRefinement: boolean;
    advancedAnalytics: boolean;
    multiModelComparison: boolean;
  };
  /** Informational only — no billing or finalized pricing active in Stage 2A.6. */
  billingEnabled: false;
}

export const PLAN_ENTITLEMENTS: Record<SubscriptionPlanId, PlanEntitlements> = {
  free: {
    id: 'free',
    label: 'Free',
    fullCoreRefinementQuality: true,
    monthlyAiRefinementLimit: 20,
    dailyLocalRefinements: 'unlimited',
    features: {
      localAdaptiveRouting: true,
      multilingualPreservation: true,
      constraintPreservation: true,
      policyCheck: true,
      advancedRefinementModes: false,
      modelSpecificAdaptation: false,
      personalizedPreferences: false,
      projectKnowledgeLibrary: false,
      conversationalRefinement: false,
      advancedAnalytics: false,
      multiModelComparison: false,
    },
    billingEnabled: false,
  },
  pro: {
    id: 'pro',
    label: 'Pro (Preview)',
    fullCoreRefinementQuality: true,
    monthlyAiRefinementLimit: 250,
    dailyLocalRefinements: 'unlimited',
    features: {
      localAdaptiveRouting: true,
      multilingualPreservation: true,
      constraintPreservation: true,
      policyCheck: true,
      advancedRefinementModes: true,
      modelSpecificAdaptation: true,
      personalizedPreferences: true,
      projectKnowledgeLibrary: true,
      conversationalRefinement: true,
      advancedAnalytics: true,
      multiModelComparison: true,
    },
    billingEnabled: false,
  },
};

export function resolvePlanEntitlements(plan?: string | null): PlanEntitlements {
  if (plan === 'pro' || plan === 'professional' || plan === 'business') {
    return PLAN_ENTITLEMENTS.pro;
  }
  return PLAN_ENTITLEMENTS.free;
}

/**
 * Checks whether a named capability is part of the target plan's future entitlements.
 * Note: Core refinement quality is never downgraded for free users.
 */
export function isEntitlementEnabled(
  plan: string | null | undefined,
  feature: keyof PlanEntitlements['features']
): boolean {
  return resolvePlanEntitlements(plan).features[feature];
}

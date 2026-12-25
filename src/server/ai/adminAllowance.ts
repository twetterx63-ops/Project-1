// Configurable server-side development allowance for verified administrators (Stage 2A.7B).
// STRICT INVARIANTS:
// - Ordinary customers ALWAYS receive their standard monthly entitlement limit.
// - Verified admins (email_verified === true AND in ADMIN_EMAILS) can receive a higher
//   internal testing ceiling ONLY when ADMIN_DEV_ALLOWANCE_ENABLED=true.
// - NEVER resets historical usage counters (managed_ai_monthly_usage stays monotonic).
// - NEVER modifies customer plan_tier entitlements.
// - All provider quotas (Cloudflare/Groq/BIVIA daily caps), explicit consent checks,
//   and zero-budget safeguards continue to apply unchanged.

export const ADMIN_DEV_DEFAULT_MONTHLY_LIMIT = 50;
export const ADMIN_DEV_MAX_MONTHLY_LIMIT = 500;

export interface AdminDevAllowanceConfig {
  enabled: boolean;
  monthlyRefinementLimit: number;
}

export interface EffectiveMonthlyAllowanceResult {
  customerLimit: number;
  effectiveLimit: number;
  adminDevApplied: boolean;
  adminDevEnabled: boolean;
  adminDevConfiguredLimit: number;
  scope: 'customer_standard' | 'verified_admin_development';
  resetsHistoricalUsage: false;
  modifiesCustomerEntitlements: false;
  providerQuotasStillEnforced: true;
  consentStillRequired: true;
}

function parseBool(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value.trim() === '') return defaultValue;
  return value.trim().toLowerCase() === 'true';
}

function parseBoundedInt(
  value: string | undefined,
  defaultValue: number,
  min: number,
  max: number
): number {
  const parsed = Number.parseInt((value ?? '').trim(), 10);
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.max(min, Math.min(max, parsed));
}

export function getAdminDevAllowanceConfig(
  env: NodeJS.ProcessEnv = process.env
): AdminDevAllowanceConfig {
  return {
    enabled: parseBool(env.ADMIN_DEV_ALLOWANCE_ENABLED, false),
    monthlyRefinementLimit: parseBoundedInt(
      env.ADMIN_DEV_MONTHLY_REFINEMENT_LIMIT,
      ADMIN_DEV_DEFAULT_MONTHLY_LIMIT,
      0,
      ADMIN_DEV_MAX_MONTHLY_LIMIT
    ),
  };
}

/**
 * Resolves the effective monthly external-generation limit for a request.
 * Never resets usage counters and never alters customer entitlements.
 */
export function resolveEffectiveMonthlyRefinementLimit(params: {
  isVerifiedAdmin: boolean;
  customerMonthlyLimit: number;
  env?: NodeJS.ProcessEnv;
}): EffectiveMonthlyAllowanceResult {
  const cfg = getAdminDevAllowanceConfig(params.env);
  const customerLimit = Math.max(0, Math.floor(params.customerMonthlyLimit));
  const adminDevApplied =
    params.isVerifiedAdmin && cfg.enabled && cfg.monthlyRefinementLimit > customerLimit;

  return {
    customerLimit,
    effectiveLimit: adminDevApplied ? cfg.monthlyRefinementLimit : customerLimit,
    adminDevApplied,
    adminDevEnabled: cfg.enabled,
    adminDevConfiguredLimit: cfg.monthlyRefinementLimit,
    scope: adminDevApplied ? 'verified_admin_development' : 'customer_standard',
    resetsHistoricalUsage: false,
    modifiesCustomerEntitlements: false,
    providerQuotasStillEnforced: true,
    consentStillRequired: true,
  };
}

export function getSafeAdminAllowanceSummary(env: NodeJS.ProcessEnv = process.env) {
  const cfg = getAdminDevAllowanceConfig(env);
  return {
    enabled: cfg.enabled,
    monthlyRefinementLimit: cfg.monthlyRefinementLimit,
    maxConfigurableLimit: ADMIN_DEV_MAX_MONTHLY_LIMIT,
    appliesOnlyToVerifiedAdmins: true as const,
    resetsHistoricalUsage: false as const,
    modifiesCustomerEntitlements: false as const,
    providerQuotasStillEnforced: true as const,
    consentStillRequired: true as const,
  };
}

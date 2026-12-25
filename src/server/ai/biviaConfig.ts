// Server-only configuration and fail-closed eligibility guardrails for Articul8 BIVIA.
// STRICT INVARIANT:
// - Never reads VITE_* variables.
// - Never returns or logs A8_API_KEY.
// - Project 1 configured budgets/expiry are explicitly labelled as internal config,
//   NOT provider-reported account properties.
// - Fails closed when disabled, missing credentials, unconfirmed free allocation,
//   missing/invalid/expired allocation date, exhausted budget, wrong scope, or missing consent.

export type BiviaAllowedScope = 'admin_test' | 'evaluation' | 'customer';

export const BIVIA_DEFAULT_BASE_URL = 'https://api.articul8.ai/bivia';
export const BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST = 1000;
export const BIVIA_DEFAULT_TIMEOUT_MS = 10_000;
export const BIVIA_MAX_TIMEOUT_MS = 20_000;
export const BIVIA_DEFAULT_MAX_REQUESTS_PER_DAY = 20;
export const BIVIA_DEFAULT_MAX_BILLABLE_TOKENS_PER_DAY = 50_000;
export const BIVIA_DEFAULT_MIN_CONFIDENCE = 0.7;

export interface BiviaConfig {
  enabled: boolean;
  adminTestOnly: boolean;
  freeAllocationConfirmed: boolean;
  apiKey: string;
  apiKeyConfigured: boolean;
  a8ApiKeyConfigured: boolean;
  biviaTokensConfigured: boolean;
  activeSecretSource: 'A8_API_KEY' | 'BIVIA_TOKENS' | null;
  baseUrl: string;
  baseUrlValid: boolean;
  timeoutMs: number;
  maxRequestsPerDay: number;
  maxBillableTokensPerDay: number;
  totalAllocationTokens: number | null;
  allocationExpiresAtIso: string | null;
  allocationExpiresAtValid: boolean;
  allowedScope: BiviaAllowedScope;
  minConfidence: number;
  /** Clearly marked as Project 1 config rather than provider-reported account metadata. */
  allocationSource: 'project1_server_config';
}

export type BiviaGuardrailReason =
  | 'disabled'
  | 'missing_credentials'
  | 'invalid_base_url'
  | 'free_allocation_unconfirmed'
  | 'allocation_expiry_missing_or_invalid'
  | 'allocation_expired'
  | 'total_allocation_unconfigured'
  | 'durable_accounting_unavailable'
  | 'scope_restricted'
  | 'admin_test_only'
  | 'customer_routing_blocked'
  | 'missing_bivia_consent'
  | 'daily_request_budget_exhausted'
  | 'daily_billable_token_budget_exhausted'
  | 'local_only_mode';

export interface BiviaEligibilityResult {
  allowed: boolean;
  reason?: BiviaGuardrailReason;
  detail: string;
}

export interface SafeBiviaConfigSummary {
  provider: 'bivia';
  vendor: 'Articul8';
  purpose: string;
  enabled: boolean;
  adminTestOnly: boolean;
  freeAllocationConfirmed: boolean;
  credentialsConfigured: boolean;
  a8ApiKeyConfigured: boolean;
  biviaTokensConfigured: boolean;
  activeSecretSource: 'A8_API_KEY' | 'BIVIA_TOKENS' | null;
  requiredSecretNames: string[];
  requiredConfigNames: string[];
  baseUrl: string;
  baseUrlValid: boolean;
  timeoutMs: number;
  maxRequestsPerDay: number;
  maxBillableTokensPerDay: number;
  totalAllocationTokens: number | null;
  minBillableTokensPerRequest: number;
  allocationExpiresAtIso: string | null;
  allocationSource: 'project1_server_config';
  allowedScope: BiviaAllowedScope;
  minConfidence: number;
  customerTrafficEnabled: boolean;
  persistentAccountingReady: boolean;
  verificationStatus: 'unverified' | 'blocked_missing_credentials' | 'disabled' | 'blocked_allocation' | 'configured_admin_test_only';
  verificationDetail: string;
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

function parseBoundedFloat(
  value: string | undefined,
  defaultValue: number,
  min: number,
  max: number
): number {
  const parsed = Number.parseFloat((value ?? '').trim());
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.max(min, Math.min(max, parsed));
}

function parseScope(value: string | undefined): BiviaAllowedScope {
  const normalized = (value ?? '').trim().toLowerCase();
  if (normalized === 'evaluation' || normalized === 'customer') return normalized;
  return 'admin_test';
}

function validateHttpsBaseUrl(raw: string): { normalized: string; valid: boolean } {
  const candidate = raw.trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' || !parsed.hostname) {
      return { normalized: BIVIA_DEFAULT_BASE_URL, valid: false };
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return { normalized: BIVIA_DEFAULT_BASE_URL, valid: false };
    }
    return { normalized: candidate, valid: true };
  } catch {
    return { normalized: BIVIA_DEFAULT_BASE_URL, valid: false };
  }
}

export function getBiviaConfig(env: NodeJS.ProcessEnv = process.env): BiviaConfig {
  const a8ApiKey = (env.A8_API_KEY ?? '').trim();
  const biviaTokens = (env.BIVIA_TOKENS ?? '').trim();
  const a8ApiKeyConfigured = a8ApiKey.length > 0;
  const biviaTokensConfigured = biviaTokens.length > 0;
  // Prefer A8_API_KEY when both are configured.
  const apiKey = a8ApiKeyConfigured ? a8ApiKey : biviaTokens;
  const activeSecretSource: 'A8_API_KEY' | 'BIVIA_TOKENS' | null = a8ApiKeyConfigured
    ? 'A8_API_KEY'
    : biviaTokensConfigured
      ? 'BIVIA_TOKENS'
      : null;
  const baseUrlCheck = validateHttpsBaseUrl(env.BIVIA_BASE_URL || BIVIA_DEFAULT_BASE_URL);
  const rawExpiry = (env.BIVIA_ALLOCATION_EXPIRES_AT ?? '').trim();
  const parsedExpiryMs = rawExpiry ? Date.parse(rawExpiry) : Number.NaN;
  const allocationExpiresAtValid = Boolean(rawExpiry) && Number.isFinite(parsedExpiryMs);

  return {
    enabled: parseBool(env.BIVIA_ENABLED, false),
    adminTestOnly: parseBool(env.BIVIA_ADMIN_TEST_ONLY, true),
    freeAllocationConfirmed: parseBool(env.BIVIA_FREE_ALLOCATION_CONFIRMED, false),
    apiKey,
    apiKeyConfigured: apiKey.length > 0,
    a8ApiKeyConfigured,
    biviaTokensConfigured,
    activeSecretSource,
    baseUrl: baseUrlCheck.normalized,
    baseUrlValid: baseUrlCheck.valid,
    timeoutMs: parseBoundedInt(
      env.BIVIA_TIMEOUT_MS,
      BIVIA_DEFAULT_TIMEOUT_MS,
      1_000,
      BIVIA_MAX_TIMEOUT_MS
    ),
    maxRequestsPerDay: parseBoundedInt(
      env.BIVIA_MAX_REQUESTS_PER_DAY,
      BIVIA_DEFAULT_MAX_REQUESTS_PER_DAY,
      0,
      500
    ),
    maxBillableTokensPerDay: parseBoundedInt(
      env.BIVIA_MAX_BILLABLE_TOKENS_PER_DAY,
      BIVIA_DEFAULT_MAX_BILLABLE_TOKENS_PER_DAY,
      0,
      2_000_000
    ),
    totalAllocationTokens: (() => {
      const raw = (env.BIVIA_TOTAL_ALLOCATION_TOKENS ?? '').trim();
      if (!raw) return null;
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isFinite(parsed) || parsed < 0) return null;
      return Math.min(parsed, 100_000_000);
    })(),
    allocationExpiresAtIso: allocationExpiresAtValid ? new Date(parsedExpiryMs).toISOString() : null,
    allocationExpiresAtValid,
    allowedScope: parseScope(env.BIVIA_ALLOWED_SCOPE),
    minConfidence: parseBoundedFloat(
      env.BIVIA_MIN_CONFIDENCE,
      BIVIA_DEFAULT_MIN_CONFIDENCE,
      0.5,
      0.99
    ),
    allocationSource: 'project1_server_config',
  };
}

export interface BiviaEligibilityInput {
  config: BiviaConfig;
  isAdmin: boolean;
  explicitBiviaConsent: boolean;
  isCustomerTraffic?: boolean;
  localOnlyMode?: boolean;
  persistentAccountingReady?: boolean;
  /** When true, blocks dispatch unless confirmed total allocation and PostgreSQL durable accounting are active. */
  requireDurablePostgres?: boolean;
  currentDayRequestsUsed: number;
  currentDayBillableTokensUsed: number;
  estimatedRequestBillableTokens?: number;
  now?: Date;
}

/**
 * Fail-closed gate for every BIVIA request.
 * Existing Cloudflare/Groq consent MUST NOT satisfy explicitBiviaConsent.
 */
export function evaluateBiviaEligibility(input: BiviaEligibilityInput): BiviaEligibilityResult {
  const { config } = input;
  const nowMs = (input.now ?? new Date()).getTime();
  const estBillable = Math.max(
    BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
    Math.ceil(input.estimatedRequestBillableTokens ?? BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST)
  );

  if (input.localOnlyMode) {
    return {
      allowed: false,
      reason: 'local_only_mode',
      detail: 'Local-only mode keeps all prompt evaluation inside the browser.',
    };
  }

  if (!config.enabled) {
    return {
      allowed: false,
      reason: 'disabled',
      detail: 'BIVIA integration is disabled (BIVIA_ENABLED is not true).',
    };
  }

  if (!config.apiKeyConfigured) {
    return {
      allowed: false,
      reason: 'missing_credentials',
      detail: 'Neither A8_API_KEY nor BIVIA_TOKENS is configured in server environment secrets.',
    };
  }

  if (!config.baseUrlValid) {
    return {
      allowed: false,
      reason: 'invalid_base_url',
      detail: 'BIVIA_BASE_URL must be a valid HTTPS origin without credentials or query strings.',
    };
  }

  if (!config.freeAllocationConfirmed) {
    return {
      allowed: false,
      reason: 'free_allocation_unconfirmed',
      detail:
        'BIVIA_FREE_ALLOCATION_CONFIRMED must be explicitly set to true before any decision request can run.',
    };
  }

  if (!config.allocationExpiresAtValid || !config.allocationExpiresAtIso) {
    return {
      allowed: false,
      reason: 'allocation_expiry_missing_or_invalid',
      detail:
        'BIVIA_ALLOCATION_EXPIRES_AT must be set to a valid ISO date/timestamp to verify active allocation.',
    };
  }

  if (Date.parse(config.allocationExpiresAtIso) <= nowMs) {
    return {
      allowed: false,
      reason: 'allocation_expired',
      detail: 'Configured BIVIA allocation expiry date has passed.',
    };
  }

  if (input.requireDurablePostgres) {
    if (
      typeof config.totalAllocationTokens !== 'number' ||
      !Number.isFinite(config.totalAllocationTokens) ||
      config.totalAllocationTokens <= 0
    ) {
      return {
        allowed: false,
        reason: 'total_allocation_unconfigured',
        detail:
          'BIVIA_TOTAL_ALLOCATION_TOKENS must be configured with a positive confirmed allocation before production dispatch.',
      };
    }
    if (!input.persistentAccountingReady) {
      return {
        allowed: false,
        reason: 'durable_accounting_unavailable',
        detail:
          'Durable PostgreSQL accounting is not active — BIVIA dispatch blocked fail-closed (file/in-memory state is insufficient for production).',
      };
    }
  }

  if (input.isCustomerTraffic) {
    if (!input.persistentAccountingReady) {
      return {
        allowed: false,
        reason: 'customer_routing_blocked',
        detail:
          'Customer BIVIA routing remains disabled until persistent quota accounting (Stage 2A.7) is live.',
      };
    }
    if (config.adminTestOnly || config.allowedScope !== 'customer') {
      return {
        allowed: false,
        reason: 'scope_restricted',
        detail: 'BIVIA is restricted to admin testing or evaluation and cannot serve customer traffic.',
      };
    }
  }

  if (config.adminTestOnly && !input.isAdmin) {
    return {
      allowed: false,
      reason: 'admin_test_only',
      detail: 'BIVIA is restricted to verified administrator testing (BIVIA_ADMIN_TEST_ONLY=true).',
    };
  }

  if (!input.explicitBiviaConsent) {
    return {
      allowed: false,
      reason: 'missing_bivia_consent',
      detail:
        'Separate explicit BIVIA external-processing consent is required. Cloudflare/Groq consent does not authorize BIVIA.',
    };
  }

  if (
    !Number.isFinite(config.maxRequestsPerDay) ||
    config.maxRequestsPerDay <= 0 ||
    input.currentDayRequestsUsed + 1 > config.maxRequestsPerDay
  ) {
    return {
      allowed: false,
      reason: 'daily_request_budget_exhausted',
      detail: 'Project 1 daily BIVIA request budget has been exhausted or is not configured.',
    };
  }

  if (
    !Number.isFinite(config.maxBillableTokensPerDay) ||
    config.maxBillableTokensPerDay <= 0 ||
    input.currentDayBillableTokensUsed + estBillable > config.maxBillableTokensPerDay
  ) {
    return {
      allowed: false,
      reason: 'daily_billable_token_budget_exhausted',
      detail:
        'Project 1 daily BIVIA billable-token budget cannot cover the minimum 1,000-token request floor.',
    };
  }

  return {
    allowed: true,
    detail: 'Eligible under configured admin/evaluation guardrails.',
  };
}

/**
 * Returns strictly non-secret configuration metadata for the Admin Console.
 * Never includes A8_API_KEY or secret values.
 */
export function getSafeBiviaSummary(
  config: BiviaConfig = getBiviaConfig(),
  now: Date = new Date()
): SafeBiviaConfigSummary {
  let verificationStatus: SafeBiviaConfigSummary['verificationStatus'] = 'configured_admin_test_only';
  let verificationDetail =
    'Configured for verified administrator testing only (no live probe run automatically).';

  if (!config.enabled) {
    verificationStatus = 'disabled';
    verificationDetail = 'Disabled by default (BIVIA_ENABLED=false). No customer or background calls run.';
  } else if (!config.apiKeyConfigured) {
    verificationStatus = 'blocked_missing_credentials';
    verificationDetail = 'Add A8_API_KEY (or BIVIA_TOKENS) in AI Studio Secrets before enabling admin testing.';
  } else if (!config.freeAllocationConfirmed) {
    verificationStatus = 'blocked_allocation';
    verificationDetail = 'Free allocation not confirmed (BIVIA_FREE_ALLOCATION_CONFIRMED=false). Fails closed.';
  } else if (!config.allocationExpiresAtValid || !config.allocationExpiresAtIso) {
    verificationStatus = 'blocked_allocation';
    verificationDetail = 'Allocation expiry missing or invalid (BIVIA_ALLOCATION_EXPIRES_AT). Fails closed.';
  } else if (Date.parse(config.allocationExpiresAtIso) <= now.getTime()) {
    verificationStatus = 'blocked_allocation';
    verificationDetail = 'Configured allocation expiry has passed. Fails closed.';
  }

  return {
    provider: 'bivia',
    vendor: 'Articul8',
    purpose:
      'Optional structured decision & validation engine (boolean, choice, score, multi-select, batch). Never generates rewritten prompts and is not in the Cloudflare/Groq fallback chain.',
    enabled: config.enabled,
    adminTestOnly: config.adminTestOnly,
    freeAllocationConfirmed: config.freeAllocationConfirmed,
    credentialsConfigured: config.apiKeyConfigured,
    a8ApiKeyConfigured: config.a8ApiKeyConfigured,
    biviaTokensConfigured: config.biviaTokensConfigured,
    activeSecretSource: config.activeSecretSource,
    requiredSecretNames: ['A8_API_KEY', 'BIVIA_TOKENS'],
    requiredConfigNames: [
      'BIVIA_ENABLED',
      'BIVIA_ADMIN_TEST_ONLY',
      'BIVIA_FREE_ALLOCATION_CONFIRMED',
      'BIVIA_ALLOCATION_EXPIRES_AT',
      'BIVIA_MAX_REQUESTS_PER_DAY',
      'BIVIA_MAX_BILLABLE_TOKENS_PER_DAY',
      'BIVIA_ALLOWED_SCOPE',
    ],
    baseUrl: config.baseUrl,
    baseUrlValid: config.baseUrlValid,
    timeoutMs: config.timeoutMs,
    maxRequestsPerDay: config.maxRequestsPerDay,
    maxBillableTokensPerDay: config.maxBillableTokensPerDay,
    totalAllocationTokens: config.totalAllocationTokens,
    minBillableTokensPerRequest: BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
    allocationExpiresAtIso: config.allocationExpiresAtIso,
    allocationSource: 'project1_server_config',
    allowedScope: config.allowedScope,
    minConfidence: config.minConfidence,
    // Strictly false until Stage 2A.7 persistent quota accounting & commercial terms verification are complete.
    customerTrafficEnabled: false,
    persistentAccountingReady: false,
    verificationStatus,
    verificationDetail,
  };
}

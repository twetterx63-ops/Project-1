// Central server-side provider registry & strict zero-budget free-tier allowlist.
// Never exposes secret tokens or account IDs in summaries, API payloads, or logs.
// Never accepts arbitrary URLs or model IDs from frontend callers.

import { getManagedAiConfig, type ManagedAiConfig } from '../managedAi.ts';

export const DEFAULT_CLOUDFLARE_MODEL = '@cf/google/gemma-4-26b-a4b-it' as const;

/**
 * Hard server-side free-tier allowlist for Cloudflare Workers AI.
 * Only models with documented free-tier pricing and verified compatibility are permitted.
 */
export const CLOUDFLARE_FREE_TIER_ALLOWLIST: readonly string[] = [
  DEFAULT_CLOUDFLARE_MODEL,
];

/**
 * Documented Cloudflare Workers AI neuron conversion rates for @cf/google/gemma-4-26b-a4b-it
 * (source: developers.cloudflare.com/workers-ai/platform/pricing/):
 *   - Input:  $0.10 / 1M tokens  ≈ 9,091 neurons / 1M input tokens
 *   - Output: $0.30 / 1M tokens  ≈ 27,273 neurons / 1M output tokens
 *   - Free allocation: 10,000 neurons / day (00:00 UTC reset)
 *   - Conservative internal stop cap: 8,000 neurons / day
 */
export const CLOUDFLARE_OFFICIAL_DAILY_NEURONS = 10_000;
export const CLOUDFLARE_INTERNAL_DAILY_NEURON_CAP = 8_000;
export const CLOUDFLARE_INPUT_NEURONS_PER_MILLION = 9_091;
export const CLOUDFLARE_OUTPUT_NEURONS_PER_MILLION = 27_273;

export interface CloudflareProviderConfig {
  enabled: boolean;
  configured: boolean;
  apiToken: string;
  accountId: string;
  accountIdValid: boolean;
  model: string;
  modelAllowed: boolean;
  modelIssue: string;
  freePlanConfirmed: boolean;
  freePlanExplicitlyDenied: boolean;
  dailyNeuronCap: number;
  dailyRequestCap: number;
  rpm: number;
  tpm: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  timeoutMs: number;
}

export interface MultiProviderRegistryConfig {
  freeOnly: boolean;
  fallbackEnabled: boolean;
  cloudflare: CloudflareProviderConfig;
  groqEnabled: boolean;
  groq: ManagedAiConfig;
  perUserRpm: number;
}

function parseBoolEnv(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return defaultValue;
}

function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export function isValidCloudflareAccountId(accountId: string): boolean {
  const trimmed = accountId.trim();
  return /^[a-fA-F0-9]{16,64}$/.test(trimmed);
}

export function isCloudflareModelAllowed(
  modelId: string,
  freeOnly: boolean
): { ok: boolean; reason: string } {
  const trimmed = modelId.trim();
  if (!trimmed) {
    return { ok: false, reason: 'CLOUDFLARE_MODEL is empty.' };
  }
  if (!CLOUDFLARE_FREE_TIER_ALLOWLIST.includes(trimmed)) {
    return {
      ok: false,
      reason: freeOnly
        ? `Model "${trimmed}" is not in the Project 1 zero-budget Cloudflare free-tier allowlist (${CLOUDFLARE_FREE_TIER_ALLOWLIST.join(', ')}).`
        : `Model "${trimmed}" is not permitted by the server allowlist.`,
    };
  }
  return { ok: true, reason: '' };
}

export function getMultiProviderConfig(
  env: NodeJS.ProcessEnv = process.env
): MultiProviderRegistryConfig {
  const freeOnly = parseBoolEnv(env.MANAGED_AI_FREE_ONLY, true);
  const fallbackEnabled = parseBoolEnv(env.ENABLE_MANAGED_PROVIDER_FALLBACK, true);
  const cloudflareEnabled = parseBoolEnv(env.CLOUDFLARE_ENABLED, true);
  const groqEnabled = parseBoolEnv(env.GROQ_ENABLED, true);

  const cfToken = (env.CLOUDFLARE_API_TOKEN || '').trim();
  const cfAccountId = (env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const cfModel = (env.CLOUDFLARE_MODEL || DEFAULT_CLOUDFLARE_MODEL).trim();
  const accountIdValid = cfAccountId.length > 0 && isValidCloudflareAccountId(cfAccountId);
  const modelCheck = isCloudflareModelAllowed(cfModel, freeOnly);

  const cfPlanRaw = (env.CLOUDFLARE_FREE_PLAN_CONFIRMED || '').trim().toLowerCase();
  const freePlanConfirmed = cfPlanRaw === 'true' || cfPlanRaw === '1' || cfPlanRaw === 'yes';
  const freePlanExplicitlyDenied = cfPlanRaw === 'false' || cfPlanRaw === '0' || cfPlanRaw === 'no';

  const groqCfg = getManagedAiConfig(env);

  const cfMaxInput = parseBoundedInt(
    env.CLOUDFLARE_MAX_INPUT_TOKENS ?? env.MANAGED_AI_MAX_INPUT_TOKENS,
    1800,
    100,
    4000
  );
  const cfMaxOutput = parseBoundedInt(
    env.CLOUDFLARE_MAX_OUTPUT_TOKENS ?? env.MANAGED_AI_MAX_OUTPUT_TOKENS,
    700,
    100,
    1500
  );

  // Never allow internal neuron cap above the safe 8,000/day zero-budget ceiling when freeOnly=true
  const maxAllowedNeuronCap = freeOnly ? CLOUDFLARE_INTERNAL_DAILY_NEURON_CAP : 50_000;
  const cfDailyNeuronCap = parseBoundedInt(
    env.CLOUDFLARE_DAILY_NEURON_CAP,
    CLOUDFLARE_INTERNAL_DAILY_NEURON_CAP,
    100,
    maxAllowedNeuronCap
  );

  return {
    freeOnly,
    fallbackEnabled,
    cloudflare: {
      enabled: cloudflareEnabled,
      configured: cfToken.length > 0 && cfAccountId.length > 0,
      apiToken: cfToken,
      accountId: cfAccountId,
      accountIdValid,
      model: cfModel,
      modelAllowed: modelCheck.ok,
      modelIssue: modelCheck.reason,
      freePlanConfirmed,
      freePlanExplicitlyDenied,
      dailyNeuronCap: cfDailyNeuronCap,
      dailyRequestCap: parseBoundedInt(env.CLOUDFLARE_DAILY_REQUEST_CAP, 120, 1, 500),
      rpm: parseBoundedInt(env.CLOUDFLARE_RPM, 10, 1, 30),
      tpm: parseBoundedInt(env.CLOUDFLARE_TPM, 12_000, 500, 40_000),
      maxInputTokens: cfMaxInput,
      maxOutputTokens: cfMaxOutput,
      timeoutMs: parseBoundedInt(env.CLOUDFLARE_TIMEOUT_MS, 20_000, 1_000, 30_000),
    },
    groqEnabled,
    groq: groqCfg,
    perUserRpm: groqCfg.perUserRpm,
  };
}

/**
 * Returns a safe, non-secret summary suitable for startup logging and Developer Information UI.
 * NEVER includes API tokens, keys, or raw Cloudflare Account IDs.
 */
export function getSafeMultiProviderSummary(cfg: MultiProviderRegistryConfig = getMultiProviderConfig()) {
  return {
    freeOnly: cfg.freeOnly,
    fallbackEnabled: cfg.fallbackEnabled,
    hierarchy: ['cloudflare', 'groq', 'local'] as const,
    cloudflare: {
      enabled: cfg.cloudflare.enabled,
      tokenConfigured: cfg.cloudflare.apiToken.length > 0,
      accountIdConfigured: cfg.cloudflare.accountId.length > 0,
      accountIdFormatValid: cfg.cloudflare.accountIdValid,
      model: cfg.cloudflare.model,
      modelAllowed: cfg.cloudflare.modelAllowed,
      modelIssue: cfg.cloudflare.modelIssue,
      freePlanConfirmed: cfg.cloudflare.freePlanConfirmed,
      freePlanExplicitlyDenied: cfg.cloudflare.freePlanExplicitlyDenied,
      dailyNeuronCap: cfg.cloudflare.dailyNeuronCap,
      officialDailyFreeNeurons: CLOUDFLARE_OFFICIAL_DAILY_NEURONS,
      inputNeuronsPerMillion: CLOUDFLARE_INPUT_NEURONS_PER_MILLION,
      outputNeuronsPerMillion: CLOUDFLARE_OUTPUT_NEURONS_PER_MILLION,
      dailyRequestCap: cfg.cloudflare.dailyRequestCap,
      rpm: cfg.cloudflare.rpm,
      tpm: cfg.cloudflare.tpm,
      maxInputTokens: cfg.cloudflare.maxInputTokens,
      maxOutputTokens: cfg.cloudflare.maxOutputTokens,
      allowlist: [...CLOUDFLARE_FREE_TIER_ALLOWLIST],
    },
    groq: {
      enabled: cfg.groqEnabled && cfg.groq.isGroqManagedProvider,
      keyConfigured: cfg.groq.groqConfigured,
      model: cfg.groq.groqConfiguredModel,
      dailyRequestCap: cfg.groq.globalDailyRequestCap,
      rpm: cfg.groq.globalRpm,
      tpm: cfg.groq.globalTpm,
      maxInputTokens: cfg.groq.maxInputTokens,
      maxOutputTokens: cfg.groq.maxOutputTokens,
      allowlist: [...cfg.groq.groqAllowlist],
    },
    userLimits: {
      devMonthlyLimit: cfg.groq.devMonthlyLimit,
      perUserRpm: cfg.perUserRpm,
    },
  };
}

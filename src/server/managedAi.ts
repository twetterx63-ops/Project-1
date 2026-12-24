import { lookup as dnsLookup } from 'node:dns/promises';
import { z } from 'zod';
import { sanitizeErrorMessage } from './crypto.ts';
import {
  PROMPT_REFINE_OUTPUT_SCHEMA,
  type PromptRefineOutput,
  ProviderRequestError,
} from './providers.ts';

export const GROQ_API_BASE_URL = 'https://api.groq.com/openai/v1';
export const MANAGED_TIMEOUT_MS = 25_000;

/**
 * Conservative server-side allowlist of documented Groq free-tier text-generation models.
 * IMPORTANT:
 * - Always intersected dynamically with active models returned by GET /openai/v1/models.
 * - Never treated as a hardcoded default model ID or assumed permanently free/available.
 * - Operators can override via GROQ_ALLOWED_MODELS (comma-separated) to match their Groq Console.
 */
export const DEFAULT_GROQ_FREE_TIER_ALLOWLIST: readonly string[] = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
];

export const GENERIC_TARGET_PROFILES = [
  { id: 'general-chat', label: 'General chat assistant (profile)', description: 'Balanced phrasing for everyday conversational assistants.' },
  { id: 'coding-assistant', label: 'Coding / IDE assistant (profile)', description: 'Precise technical specs, constraints, and code output format.' },
  { id: 'reasoning-model', label: 'Analytical / reasoning model (profile)', description: 'Explicit steps, assumptions, and verification checks.' },
  { id: 'long-context-writer', label: 'Long-form writer / editor (profile)', description: 'Audience, tone, structure, and length guidance.' },
] as const;

export interface GroqRateLimitSnapshot {
  retryAfterSeconds: number | null;
  limitRequests: number | null;
  remainingRequests: number | null;
  limitTokens: number | null;
  remainingTokens: number | null;
  resetRequests: string;
  resetTokens: string;
}

export interface DiscoveredManagedModel {
  id: string;
  displayName: string;
  provider: 'groq' | 'ollama';
  source: 'groq_api_allowlisted' | 'ollama_local';
  ownedBy?: string;
}

const NON_TEXT_MODEL_PATTERN = /(whisper|audio|tts|guard|moderation|embed|compound|orpheus|playai|vision)/i;
const SAFE_MODEL_ID_PATTERN = /^[a-zA-Z0-9._:/-]+$/;

export interface ManagedAiConfig {
  managedAiProvider: string;
  isGroqManagedProvider: boolean;
  byokEnabled: boolean;
  groqConfigured: boolean;
  groqApiKey: string;
  groqConfiguredModel: string; // single primary model from GROQ_MODEL
  singleModelMode: boolean; // true when GROQ_MODEL is configured as the sole primary model
  allowlistIsExplicit: boolean; // true only when GROQ_ALLOWED_MODELS env var is explicitly set
  groqAllowlist: string[];
  // Single conservative development allowance for all accounts (paid plan tiers inactive)
  devMonthlyLimit: number;
  globalDailyRequestCap: number;
  globalRpm: number;
  globalTpm: number;
  perUserRpm: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  // Optional dev-only Ollama config
  ollamaEnabled: boolean;
  ollamaBaseUrl: string;
  ollamaModel: string;
  isProduction: boolean;
}

function readPositiveIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function parseGroqAllowlist(raw?: string): string[] {
  const source = (raw ?? process.env['GROQ_ALLOWED_MODELS'] ?? '').trim();
  if (!source) return [...DEFAULT_GROQ_FREE_TIER_ALLOWLIST];
  return Array.from(
    new Set(
      source
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && SAFE_MODEL_ID_PATTERN.test(s))
    )
  );
}

/**
 * Validates whether a Groq model ID is eligible for text-based prompt refinement.
 * - Rejects malformed IDs and non-text models (whisper, audio, tts, guard, embed, vision, compound).
 * - If GROQ_ALLOWED_MODELS is explicitly configured, requires exact membership.
 * - If GROQ_ALLOWED_MODELS is omitted (optional), accepts either the conservative built-in
 *   free-tier list OR the operator's explicitly configured primary GROQ_MODEL.
 */
export function isGroqTextModelEligible(
  modelId: string,
  options: {
    allowlist?: readonly string[];
    allowlistIsExplicit?: boolean;
    primaryModel?: string;
  } = {}
): { ok: boolean; reason?: string } {
  const id = modelId.trim();
  if (!id || !SAFE_MODEL_ID_PATTERN.test(id)) {
    return { ok: false, reason: 'Model ID format is invalid.' };
  }
  if (NON_TEXT_MODEL_PATTERN.test(id)) {
    return {
      ok: false,
      reason: `Model "${id}" is not a general text-generation model and cannot be used for Prompt Studio.`,
    };
  }
  const allowlist = options.allowlist ?? DEFAULT_GROQ_FREE_TIER_ALLOWLIST;
  if (options.allowlistIsExplicit) {
    if (!allowlist.includes(id)) {
      return {
        ok: false,
        reason: `Model "${id}" is not listed in the explicit GROQ_ALLOWED_MODELS allowlist.`,
      };
    }
    return { ok: true };
  }
  if (options.primaryModel && id === options.primaryModel.trim()) {
    return { ok: true };
  }
  if (allowlist.includes(id)) {
    return { ok: true };
  }
  return {
    ok: false,
    reason: `Model "${id}" is not in the backend-verified Groq free-tier allowlist.`,
  };
}

export function getManagedAiConfig(env: NodeJS.ProcessEnv = process.env): ManagedAiConfig {
  const managedAiProvider = (env['MANAGED_AI_PROVIDER'] ?? 'groq').trim().toLowerCase() || 'groq';
  const isGroqManagedProvider =
    managedAiProvider === 'groq' ||
    managedAiProvider === 'cloudflare' ||
    managedAiProvider === 'auto';
  const groqApiKey = (env['GROQ_API_KEY'] ?? '').trim();
  const groqConfiguredModel = (env['GROQ_MODEL'] ?? '').trim();
  const allowlistIsExplicit = Boolean((env['GROQ_ALLOWED_MODELS'] ?? '').trim());
  const isProduction = env['NODE_ENV'] === 'production';
  const byokEnabled = env['ENABLE_BYOK'] === 'true';
  const ollamaEnabled = !isProduction && env['ENABLE_LOCAL_OLLAMA'] === 'true';

  const baseAllowlist = parseGroqAllowlist(env['GROQ_ALLOWED_MODELS']);
  const groqAllowlist =
    !allowlistIsExplicit && groqConfiguredModel && isGroqTextModelEligible(groqConfiguredModel, { allowlist: baseAllowlist, primaryModel: groqConfiguredModel }).ok
      ? Array.from(new Set([groqConfiguredModel, ...baseAllowlist]))
      : baseAllowlist;

  return {
    managedAiProvider,
    isGroqManagedProvider,
    byokEnabled,
    groqConfigured: isGroqManagedProvider && groqApiKey.length > 0,
    groqApiKey,
    groqConfiguredModel,
    singleModelMode: groqConfiguredModel.length > 0,
    allowlistIsExplicit,
    groqAllowlist,
    // Single conservative dev allowance — future paid plan tiers stay inactive until billing exists
    devMonthlyLimit: readPositiveIntEnv('MANAGED_AI_DEV_MONTHLY_LIMIT', 20, 1, 500),
    globalDailyRequestCap: readPositiveIntEnv('MANAGED_AI_GLOBAL_DAILY_REQUEST_CAP', 80, 1, 100),
    globalRpm: readPositiveIntEnv('MANAGED_AI_GLOBAL_RPM', 6, 1, 10),
    globalTpm: readPositiveIntEnv('MANAGED_AI_GLOBAL_TPM', 6000, 500, 8000),
    perUserRpm: readPositiveIntEnv('MANAGED_AI_RPM_PER_USER', 3, 1, 10),
    maxInputTokens: readPositiveIntEnv('MANAGED_AI_MAX_INPUT_TOKENS', 1800, 100, 4000),
    maxOutputTokens: readPositiveIntEnv('MANAGED_AI_MAX_OUTPUT_TOKENS', 900, 100, 2000),
    ollamaEnabled,
    ollamaBaseUrl: (process.env['OLLAMA_BASE_URL'] ?? 'http://127.0.0.1:11434').trim(),
    ollamaModel: (process.env['OLLAMA_MODEL'] ?? '').trim(),
    isProduction,
  };
}

/**
 * Non-secret configuration snapshot used for non-blocking startup logs and Settings UI.
 * Never includes API keys or secret values.
 */
export function getStartupConfigSummary(cfg: ManagedAiConfig = getManagedAiConfig()) {
  const encryptionKeyConfigured = Boolean((process.env['CREDENTIALS_ENCRYPTION_KEY'] ?? '').trim());
  const primaryModelEligible = cfg.groqConfiguredModel
    ? isGroqTextModelEligible(cfg.groqConfiguredModel, {
        allowlist: cfg.groqAllowlist,
        allowlistIsExplicit: cfg.allowlistIsExplicit,
        primaryModel: cfg.groqConfiguredModel,
      })
    : { ok: false, reason: 'GROQ_MODEL is not set.' };

  return {
    managedAiProvider: cfg.managedAiProvider,
    groqKeyConfigured: cfg.groqApiKey.length > 0,
    primaryModel: cfg.groqConfiguredModel,
    singleModelMode: cfg.singleModelMode,
    primaryModelEligible: primaryModelEligible.ok,
    primaryModelIssue: primaryModelEligible.ok ? '' : (primaryModelEligible.reason ?? ''),
    allowlistMode: cfg.allowlistIsExplicit ? ('explicit_env' as const) : ('backend_derived' as const),
    fallbackModelsEnabled: false,
    automaticModelSwitching: false,
    byokEnabled: cfg.byokEnabled,
    encryptionKeyConfigured,
    ollamaEnabled: cfg.ollamaEnabled,
    defaults: {
      devMonthlyLimit: cfg.devMonthlyLimit,
      globalDailyRequestCap: cfg.globalDailyRequestCap,
      globalRpm: cfg.globalRpm,
      globalTpm: cfg.globalTpm,
      perUserRpm: cfg.perUserRpm,
      maxInputTokens: cfg.maxInputTokens,
      maxOutputTokens: cfg.maxOutputTokens,
    },
  };
}

export function currentUtcPeriodKey(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function currentUtcDayKey(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(
    now.getUTCDate()
  ).padStart(2, '0')}`;
}

export function getNextUtcMonthResetIso(now = new Date()): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0));
  return next.toISOString();
}

export function getNextUtcDayResetIso(now = new Date()): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  return next.toISOString();
}

/**
 * Conservative token estimator (~3.5 chars/token) used BEFORE calling Groq
 * for input-cap and org-level TPM protection.
 */
export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.ceil(trimmed.length / 3.5);
}

// =========================================================================
// SHARED ORG-LEVEL SLIDING-WINDOW RPM & TPM LIMITER (60s window)
// =========================================================================

interface TokenEvent {
  ts: number;
  tokens: number;
}

export class SharedGroqRateLimiter {
  private orgRequests: number[] = [];
  private orgTokens: TokenEvent[] = [];
  private userRequests = new Map<string, number[]>();

  private prune(nowMs: number): void {
    const cutoff = nowMs - 60_000;
    this.orgRequests = this.orgRequests.filter((ts) => ts > cutoff);
    this.orgTokens = this.orgTokens.filter((ev) => ev.ts > cutoff);
    for (const [k, list] of this.userRequests.entries()) {
      const next = list.filter((ts) => ts > cutoff);
      if (next.length === 0) this.userRequests.delete(k);
      else this.userRequests.set(k, next);
    }
  }

  checkAndReserve(params: {
    userId: string;
    estimatedTokens: number;
    globalRpm: number;
    globalTpm: number;
    perUserRpm: number;
    nowMs?: number;
  }):
    | { ok: true; reserveId: number; reservedTokens: number }
    | { ok: false; reason: 'user_rpm' | 'org_rpm' | 'org_tpm'; message: string; retryAfterSeconds: number } {
    const nowMs = params.nowMs ?? Date.now();
    this.prune(nowMs);

    const userHits = this.userRequests.get(params.userId) ?? [];
    if (userHits.length >= params.perUserRpm) {
      const oldest = userHits[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - nowMs) / 1000));
      return {
        ok: false,
        reason: 'user_rpm',
        retryAfterSeconds,
        message: `You have reached the per-minute limit (${params.perUserRpm} requests/min). Wait ${retryAfterSeconds}s or use Manual Prompt Builder.`,
      };
    }

    if (this.orgRequests.length >= params.globalRpm) {
      const oldest = this.orgRequests[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - nowMs) / 1000));
      return {
        ok: false,
        reason: 'org_rpm',
        retryAfterSeconds,
        message: `Shared free-tier Groq per-minute limit reached (${params.globalRpm} RPM). Wait ${retryAfterSeconds}s or use Manual Prompt Builder.`,
      };
    }

    const activeTokens = this.orgTokens.reduce((sum, ev) => sum + ev.tokens, 0);
    if (activeTokens + params.estimatedTokens > params.globalTpm) {
      const oldest = this.orgTokens[0]?.ts ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - nowMs) / 1000));
      return {
        ok: false,
        reason: 'org_tpm',
        retryAfterSeconds,
        message: `Shared free-tier Groq token-per-minute ceiling reached (${params.globalTpm} TPM). Wait ${retryAfterSeconds}s or shorten your prompt.`,
      };
    }

    this.orgRequests.push(nowMs);
    this.orgTokens.push({ ts: nowMs, tokens: params.estimatedTokens });
    userHits.push(nowMs);
    this.userRequests.set(params.userId, userHits);
    return { ok: true, reserveId: nowMs, reservedTokens: params.estimatedTokens };
  }

  reconcileTokens(reserveId: number, reservedTokens: number, actualTokens: number): void {
    const entry = this.orgTokens.find((ev) => ev.ts === reserveId && ev.tokens === reservedTokens);
    if (entry && Number.isFinite(actualTokens) && actualTokens >= 0) {
      entry.tokens = actualTokens;
    }
  }

  reset(): void {
    this.orgRequests = [];
    this.orgTokens = [];
    this.userRequests.clear();
  }
}

export const sharedGroqLimiter = new SharedGroqRateLimiter();

// =========================================================================
// GROQ RATE-LIMIT HEADER PARSING & MODEL ALLOWLIST FILTERING
// =========================================================================

function parseNullableInt(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function parseGroqRateLimitHeaders(headers: Headers): GroqRateLimitSnapshot {
  const retryAfterRaw = headers.get('retry-after');
  const retryParsed = retryAfterRaw ? Number.parseFloat(retryAfterRaw) : NaN;

  return {
    retryAfterSeconds: Number.isFinite(retryParsed) && retryParsed >= 0 ? Math.ceil(retryParsed) : null,
    limitRequests: parseNullableInt(headers.get('x-ratelimit-limit-requests')),
    remainingRequests: parseNullableInt(headers.get('x-ratelimit-remaining-requests')),
    limitTokens: parseNullableInt(headers.get('x-ratelimit-limit-tokens')),
    remainingTokens: parseNullableInt(headers.get('x-ratelimit-remaining-tokens')),
    resetRequests: (headers.get('x-ratelimit-reset-requests') ?? '').slice(0, 64),
    resetTokens: (headers.get('x-ratelimit-reset-tokens') ?? '').slice(0, 64),
  };
}

/**
 * Strictly filters Groq /openai/v1/models results:
 * 1. Must be active (if `active === false`, excluded).
 * 2. Must NOT be whisper/audio/tts/guard/moderation/compound/embedding models.
 * 3. Must appear explicitly in the server-side verified free-tier allowlist.
 */
export function filterGroqAllowedFreeTextModels(
  rawModels: { id?: string; owned_by?: string; active?: boolean }[],
  allowlist: readonly string[] = DEFAULT_GROQ_FREE_TIER_ALLOWLIST
): DiscoveredManagedModel[] {
  const allowSet = new Set(allowlist.map((id) => id.trim()));
  const excludedPattern = /(whisper|audio|tts|guard|moderation|embed|compound|orpheus|playai|vision)/i;
  const seen = new Set<string>();
  const out: DiscoveredManagedModel[] = [];

  for (const m of rawModels) {
    const id = String(m.id ?? '').trim();
    if (!id || seen.has(id)) continue;
    if (m.active === false) continue;
    if (excludedPattern.test(id)) continue;
    if (!allowSet.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      displayName: id,
      provider: 'groq',
      source: 'groq_api_allowlisted',
      ownedBy: m.owned_by ? String(m.owned_by) : undefined,
    });
  }

  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export function isGroqGptOssModel(model: string): boolean {
  return /^openai\/gpt-oss-(?:120b|20b)$/i.test(model.trim());
}

const SAFE_ERROR_CODE_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;

function extractSafeGroqErrorMeta(rawText: string): {
  code: string | null;
  isJsonValidateFailed: boolean;
  isDailyExhaustion: boolean;
} {
  let code: string | null = null;
  let messageLower = '';
  try {
    const parsed = JSON.parse(rawText) as {
      error?: { code?: string; type?: string; message?: string };
    };
    const rawCode = parsed.error?.code ?? parsed.error?.type ?? '';
    if (typeof rawCode === 'string' && SAFE_ERROR_CODE_PATTERN.test(rawCode.trim())) {
      code = rawCode.trim();
    }
    if (typeof parsed.error?.message === 'string') {
      messageLower = parsed.error.message.toLowerCase();
    }
  } catch {
    messageLower = rawText.slice(0, 400).toLowerCase();
  }

  const isJsonValidateFailed =
    code === 'json_validate_failed' || messageLower.includes('json_validate_failed');
  const isDailyExhaustion =
    messageLower.includes('tokens per day') ||
    messageLower.includes('requests per day') ||
    messageLower.includes('daily limit');

  return { code, isJsonValidateFailed, isDailyExhaustion };
}

function parseRefinementOutput(
  raw: string,
  label: string,
  meta?: {
    finishReason?: string | null;
    inputTokensHint?: number | null;
    outputTokensHint?: number | null;
    reasoningTokens?: number | null;
  }
): PromptRefineOutput {
  const cleaned = extractJsonText(raw);
  if (!cleaned) {
    throw new ProviderRequestError(`${label} returned an empty response.`, {
      statusCode: 502,
      code: 'invalid_output',
      providerErrorCode: 'empty_output',
      finishReason: meta?.finishReason,
      inputTokensHint: meta?.inputTokensHint,
      outputTokensHint: meta?.outputTokensHint,
      reasoningTokens: meta?.reasoningTokens,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new ProviderRequestError(`${label} returned malformed JSON.`, {
      statusCode: 502,
      code: 'invalid_output',
      providerErrorCode: 'malformed_json',
      finishReason: meta?.finishReason,
      inputTokensHint: meta?.inputTokensHint,
      outputTokensHint: meta?.outputTokensHint,
      reasoningTokens: meta?.reasoningTokens,
    });
  }
  const checked = PROMPT_REFINE_OUTPUT_SCHEMA.safeParse(parsed);
  if (!checked.success) {
    throw new ProviderRequestError(`${label} returned an unexpected JSON structure.`, {
      statusCode: 502,
      code: 'invalid_output',
      providerErrorCode: 'schema_validation_failed',
      finishReason: meta?.finishReason,
      inputTokensHint: meta?.inputTokensHint,
      outputTokensHint: meta?.outputTokensHint,
      reasoningTokens: meta?.reasoningTokens,
    });
  }
  return checked.data;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  timeoutMs = MANAGED_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'error' });
  } finally {
    clearTimeout(timer);
  }
}

export class GroqRateLimitError extends ProviderRequestError {
  readonly rateLimit: GroqRateLimitSnapshot;

  constructor(message: string, rateLimit: GroqRateLimitSnapshot) {
    super(message, { statusCode: 429, code: 'rate_limited' });
    this.name = 'GroqRateLimitError';
    this.rateLimit = rateLimit;
  }
}

// =========================================================================
// GROQ DISCOVERY & SINGLE-ATTEMPT REFINEMENT (ZERO RETRIES ON 429/ERRORS)
// =========================================================================

export async function discoverGroqModels(
  apiKey: string,
  allowlist: readonly string[] = DEFAULT_GROQ_FREE_TIER_ALLOWLIST,
  fetchImpl: typeof fetch = fetch
): Promise<{
  models: DiscoveredManagedModel[];
  totalReturned: number;
  rateLimit: GroqRateLimitSnapshot;
}> {
  if (!apiKey.trim()) {
    throw new ProviderRequestError('GROQ_API_KEY is not configured on the server.', {
      statusCode: 503,
      code: 'invalid_key',
    });
  }

  const res = await fetchWithTimeout(
    `${GROQ_API_BASE_URL}/models`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
    },
    fetchImpl
  );
  const rateLimit = parseGroqRateLimitHeaders(res.headers);

  if (res.status === 429) {
    const waitHint = rateLimit.retryAfterSeconds ? ` Retry after ${rateLimit.retryAfterSeconds}s.` : '';
    throw new GroqRateLimitError(
      `Groq free-tier rate limit reached while checking models.${waitHint} No automatic retry or paid upgrade was attempted.`,
      rateLimit
    );
  }

  if (!res.ok) {
    const text = sanitizeErrorMessage(await res.text().catch(() => ''), apiKey);
    if (res.status === 401 || res.status === 403) {
      throw new ProviderRequestError(
        'Groq rejected the configured GROQ_API_KEY. Verify it in server environment secrets.',
        { statusCode: 401, code: 'invalid_key' }
      );
    }
    throw new ProviderRequestError(`Groq model discovery failed (${res.status}). ${text}`, {
      statusCode: 502,
      code: 'upstream',
    });
  }

  const json = (await res.json()) as { data?: { id?: string; owned_by?: string; active?: boolean }[] };
  const rawList = Array.isArray(json.data) ? json.data : [];
  const models = filterGroqAllowedFreeTextModels(rawList, allowlist);
  return { models, totalReturned: rawList.length, rateLimit };
}

export async function refineWithGroq(params: {
  apiKey: string;
  model: string;
  allowlist: readonly string[];
  allowlistIsExplicit?: boolean;
  primaryModel?: string;
  systemInstruction: string;
  userInput: string;
  maxOutputTokens: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  data: PromptRefineOutput;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  finishReason: string | null;
  httpStatus: number;
  rateLimit: GroqRateLimitSnapshot;
}> {
  const { apiKey, model, allowlist, allowlistIsExplicit, primaryModel, systemInstruction, userInput, maxOutputTokens } = params;
  const fetchImpl = params.fetchImpl ?? fetch;

  if (!apiKey.trim()) {
    throw new ProviderRequestError('Managed Groq mode is not configured (GROQ_API_KEY is missing).', {
      statusCode: 503,
      code: 'invalid_key',
    });
  }
  if (primaryModel && model !== primaryModel) {
    throw new ProviderRequestError(
      `Single primary model mode is active (${primaryModel}). Switching to "${model}" is disabled.`,
      { statusCode: 400, code: 'model_unavailable' }
    );
  }
  const eligibility = isGroqTextModelEligible(model, {
    allowlist,
    allowlistIsExplicit,
    primaryModel,
  });
  if (!eligibility.ok) {
    throw new ProviderRequestError(
      eligibility.reason || `Model "${model}" is not eligible for Groq free-tier Prompt Studio.`,
      { statusCode: 400, code: 'model_unavailable' }
    );
  }

  const requestBody: Record<string, unknown> = {
    model,
    max_completion_tokens: maxOutputTokens,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: `${systemInstruction}\nKeep explanation to 1 short sentence and keyChanges to at most 3 brief bullets. Preserve Unicode scripts such as Tamil verbatim. Return strictly valid JSON only with keys: improvedPrompt, explanation, keyChanges, targetedAspects.`,
      },
      { role: 'user', content: userInput },
    ],
  };

  // Documented Groq parameter for OpenAI GPT-OSS reasoning models.
  // Low reasoning effort keeps internal chain-of-thought tokens bounded inside
  // max_completion_tokens without forcing raw <think> tags into JSON mode.
  if (isGroqGptOssModel(model)) {
    requestBody.reasoning_effort = 'low';
  }

  // Strictly SINGLE request — zero automatic retries to protect free-tier quota
  const res = await fetchWithTimeout(
    `${GROQ_API_BASE_URL}/chat/completions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
    },
    fetchImpl
  );
  const rateLimit = parseGroqRateLimitHeaders(res.headers);

  if (res.status === 429) {
    const rawErr = await res.text().catch(() => '');
    const meta = extractSafeGroqErrorMeta(rawErr);
    const waitHint = rateLimit.retryAfterSeconds ? ` Retry after ${rateLimit.retryAfterSeconds}s.` : '';
    const message = meta.isDailyExhaustion
      ? 'Groq daily free-tier quota is exhausted.'
      : `Groq free-tier rate limit reached (HTTP 429).${waitHint}`;
    throw new GroqRateLimitError(message, rateLimit);
  }

  if (!res.ok) {
    // NEVER embed raw provider JSON bodies or failed_generation payloads in thrown errors.
    const rawErr = await res.text().catch(() => '');
    const meta = extractSafeGroqErrorMeta(rawErr);
    if (res.status === 401 || res.status === 403) {
      throw new ProviderRequestError(
        'Groq rejected the configured server credentials.',
        { statusCode: 401, code: 'invalid_key', providerErrorCode: meta.code }
      );
    }
    if (res.status === 404) {
      throw new ProviderRequestError(
        `The configured Groq model "${model}" is unavailable.`,
        { statusCode: 400, code: 'model_unavailable', providerErrorCode: meta.code }
      );
    }
    if (meta.isJsonValidateFailed) {
      throw new ProviderRequestError(
        'The AI model could not finish a valid structured response within the output budget.',
        {
          statusCode: 502,
          code: 'invalid_output',
          providerErrorCode: 'json_validate_failed',
        }
      );
    }
    if (res.status === 400 || res.status === 422) {
      throw new ProviderRequestError(
        'Groq rejected the request format.',
        { statusCode: 400, code: 'upstream', providerErrorCode: meta.code }
      );
    }
    throw new ProviderRequestError(
      `Groq is temporarily unavailable (HTTP ${res.status}).`,
      { statusCode: 502, code: 'upstream', providerErrorCode: meta.code }
    );
  }

  let json: {
    model?: string;
    choices?: {
      finish_reason?: string | null;
      message?: { content?: string | null; refusal?: string | null };
    }[];
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  };
  try {
    json = (await res.json()) as typeof json;
  } catch {
    throw new ProviderRequestError('Groq returned an unreadable response payload.', {
      statusCode: 502,
      code: 'invalid_output',
      providerErrorCode: 'malformed_json',
    });
  }

  const choice = json.choices?.[0];
  const finishReason =
    typeof choice?.finish_reason === 'string' && choice.finish_reason.trim().length > 0
      ? choice.finish_reason.trim()
      : null;
  const inputTokens =
    typeof json.usage?.prompt_tokens === 'number' && Number.isFinite(json.usage.prompt_tokens)
      ? json.usage.prompt_tokens
      : null;
  const outputTokens =
    typeof json.usage?.completion_tokens === 'number' && Number.isFinite(json.usage.completion_tokens)
      ? json.usage.completion_tokens
      : null;
  const reasoningTokens =
    typeof json.usage?.completion_tokens_details?.reasoning_tokens === 'number' &&
    Number.isFinite(json.usage.completion_tokens_details.reasoning_tokens)
      ? json.usage.completion_tokens_details.reasoning_tokens
      : null;

  if (
    finishReason === 'content_filter' ||
    (typeof choice?.message?.refusal === 'string' && choice.message.refusal.trim().length > 0)
  ) {
    throw new ProviderRequestError(
      'The AI provider declined to process this request under its safety policy.',
      {
        statusCode: 400,
        code: 'invalid_output',
        providerErrorCode: 'safety_refusal',
        finishReason,
        inputTokensHint: inputTokens,
        outputTokensHint: outputTokens,
        reasoningTokens,
      }
    );
  }

  if (finishReason === 'length') {
    throw new ProviderRequestError(
      'The AI model reached its output token limit before completing the structured response.',
      {
        statusCode: 502,
        code: 'output_truncated',
        providerErrorCode: 'finish_reason_length',
        finishReason,
        inputTokensHint: inputTokens,
        outputTokensHint: outputTokens,
        reasoningTokens,
      }
    );
  }

  const content = typeof choice?.message?.content === 'string' ? choice.message.content : '';
  const data = parseRefinementOutput(content, 'Groq free-tier refinement', {
    finishReason,
    inputTokensHint: inputTokens,
    outputTokensHint: outputTokens,
    reasoningTokens,
  });

  return {
    data,
    model: json.model || model,
    inputTokens,
    outputTokens,
    reasoningTokens,
    finishReason,
    httpStatus: res.status,
    rateLimit,
  };
}

// =========================================================================
// STRICT DEV-ONLY LOCAL OLLAMA ADAPTER (DISABLED BY DEFAULT & IN PROD)
// =========================================================================

const ALLOWED_OLLAMA_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const LOOPBACK_IPS = new Set(['127.0.0.1', '::1']);

export class OllamaSecurityError extends ProviderRequestError {
  constructor(message: string) {
    super(message, { statusCode: 400, code: 'invalid_key' });
    this.name = 'OllamaSecurityError';
  }
}

/**
 * Validates that Ollama is explicitly enabled in non-production AND targets
 * strictly a loopback development endpoint (blocking arbitrary URLs, RFC1918
 * private networks, metadata IPs, credentials-in-URL, and DNS rebinding).
 */
export async function validateOllamaBaseUrl(
  rawUrl: string,
  options: {
    enabled: boolean;
    isProduction: boolean;
    lookupFn?: (hostname: string) => Promise<{ address: string }[]>;
  }
): Promise<string> {
  if (options.isProduction) {
    throw new OllamaSecurityError('Local Ollama integration is disabled in production.');
  }
  if (!options.enabled) {
    throw new OllamaSecurityError('Local Ollama integration is disabled (set ENABLE_LOCAL_OLLAMA=true in development only).');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new OllamaSecurityError('Invalid OLLAMA_BASE_URL.');
  }

  if (parsed.protocol !== 'http:') {
    throw new OllamaSecurityError('OLLAMA_BASE_URL must use http:// on a local loopback address.');
  }
  if (parsed.username || parsed.password) {
    throw new OllamaSecurityError('OLLAMA_BASE_URL must not contain embedded credentials.');
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new OllamaSecurityError('OLLAMA_BASE_URL must not contain a custom path.');
  }
  if (parsed.search || parsed.hash) {
    throw new OllamaSecurityError('OLLAMA_BASE_URL must not contain query parameters or fragments.');
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (!ALLOWED_OLLAMA_HOSTNAMES.has(hostLower)) {
    throw new OllamaSecurityError(
      'OLLAMA_BASE_URL must point strictly to localhost, 127.0.0.1, or [::1]. External and non-loopback private network addresses are blocked.'
    );
  }

  // Mitigate DNS rebinding when hostname is "localhost"
  if (hostLower === 'localhost') {
    const lookupFn = options.lookupFn ?? ((host) => dnsLookup(host, { all: true }));
    let records: { address: string }[];
    try {
      records = await lookupFn('localhost');
    } catch {
      throw new OllamaSecurityError('Could not verify loopback DNS resolution for localhost.');
    }
    if (!records.length || records.some((r) => !LOOPBACK_IPS.has(r.address))) {
      throw new OllamaSecurityError(
        'DNS rebinding protection rejected localhost because it did not resolve exclusively to loopback.'
      );
    }
  }

  return parsed.origin;
}

export async function discoverOllamaModels(params: {
  baseUrl: string;
  enabled: boolean;
  isProduction: boolean;
  fetchImpl?: typeof fetch;
  lookupFn?: (hostname: string) => Promise<{ address: string }[]>;
}): Promise<DiscoveredManagedModel[]> {
  const origin = await validateOllamaBaseUrl(params.baseUrl, {
    enabled: params.enabled,
    isProduction: params.isProduction,
    lookupFn: params.lookupFn,
  });
  const fetchImpl = params.fetchImpl ?? fetch;
  const res = await fetchWithTimeout(`${origin}/api/tags`, { method: 'GET' }, fetchImpl, 10_000);
  if (!res.ok) {
    throw new ProviderRequestError(`Local Ollama returned HTTP ${res.status}.`, {
      statusCode: 502,
      code: 'upstream',
    });
  }
  const json = (await res.json()) as { models?: { name?: string; model?: string }[] };
  const raw = Array.isArray(json.models) ? json.models : [];
  const seen = new Set<string>();
  const out: DiscoveredManagedModel[] = [];
  for (const m of raw) {
    const id = String(m.name ?? m.model ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, displayName: id, provider: 'ollama', source: 'ollama_local' });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export async function refineWithOllama(params: {
  baseUrl: string;
  enabled: boolean;
  isProduction: boolean;
  model: string;
  systemInstruction: string;
  userInput: string;
  maxOutputTokens: number;
  fetchImpl?: typeof fetch;
  lookupFn?: (hostname: string) => Promise<{ address: string }[]>;
}): Promise<{
  data: PromptRefineOutput;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
}> {
  const origin = await validateOllamaBaseUrl(params.baseUrl, {
    enabled: params.enabled,
    isProduction: params.isProduction,
    lookupFn: params.lookupFn,
  });
  const fetchImpl = params.fetchImpl ?? fetch;
  const res = await fetchWithTimeout(
    `${origin}/api/chat`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: params.model,
        stream: false,
        format: 'json',
        options: { num_predict: params.maxOutputTokens },
        messages: [
          {
            role: 'system',
            content: `${params.systemInstruction}\nReturn strictly valid JSON only with keys: improvedPrompt, explanation, keyChanges, targetedAspects.`,
          },
          { role: 'user', content: params.userInput },
        ],
      }),
    },
    fetchImpl,
    45_000
  );
  if (!res.ok) {
    throw new ProviderRequestError(`Local Ollama request failed (HTTP ${res.status}).`, {
      statusCode: 502,
      code: 'upstream',
    });
  }
  const json = (await res.json()) as {
    model?: string;
    message?: { content?: string };
    prompt_eval_count?: number;
    eval_count?: number;
  };
  const data = parseRefinementOutput(json.message?.content ?? '', 'Local Ollama refinement');
  return {
    data,
    model: json.model || params.model,
    inputTokens: typeof json.prompt_eval_count === 'number' ? json.prompt_eval_count : null,
    outputTokens: typeof json.eval_count === 'number' ? json.eval_count : null,
  };
}

// Validate JSON schema helper re-export for test ergonomics
export const MANAGED_MODEL_NAME_SCHEMA = z.string().trim().min(1).max(160);

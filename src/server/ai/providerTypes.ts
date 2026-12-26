// Unified types and classification rules for Stage 2A.5 Multi-Provider AI Router.
// Zero React, browser, or database-schema dependencies.

import type { PromptRefineOutput } from '../providers.ts';
import type { GroqRateLimitSnapshot } from '../managedAi.ts';

export type ManagedProviderId = 'cloudflare' | 'groq' | 'local';
export type ExternalManagedProviderId = 'cloudflare' | 'groq';

/**
 * Eight distinct canonical provider health states required by Stage 2A.5.
 */
export type ProviderHealthState =
  | 'Not configured'
  | 'Configured but unverified'
  | 'Available'
  | 'Temporarily unavailable'
  | 'Daily quota exhausted'
  | 'Internal usage limit reached'
  | 'Authentication error'
  | 'Disabled';

export type ProviderErrorKind =
  | 'quota_exhausted'
  | 'internal_safety_cap_exhausted'
  | 'accounting_failure'
  | 'duplicate_request'
  | 'rate_limited'
  | 'timeout'
  | 'network'
  | 'upstream_5xx'
  | 'invalid_output'
  | 'output_truncated'
  | 'auth_error'
  | 'safety_refusal'
  | 'invalid_request'
  | 'cancelled'
  | 'policy_restricted'
  | 'user_allowance_exhausted'
  | 'disabled'
  | 'not_configured';

/**
 * Stage 2A.7C: External provider fallback defaults strictly to confirmed
 * upstream daily quota exhaustion (`quota_exhausted`).
 * Internal safety-cap exhaustion may fall back ONLY when explicitly approved
 * via administrator configuration (`allowInternalSafetyCapFallback === true`).
 * Never falls back on temporary 429s, timeouts, network errors, 5xx errors,
 * invalid outputs, truncation, auth errors, user allowance exhaustion,
 * accounting failures, or duplicate requests.
 */
export function isEligibleForFallback(
  kind: ProviderErrorKind,
  options?: { allowInternalSafetyCapFallback?: boolean }
): boolean {
  if (kind === 'quota_exhausted') return true;
  if (kind === 'internal_safety_cap_exhausted' && options?.allowInternalSafetyCapFallback === true) {
    return true;
  }
  return false;
}

export interface ProviderConsentSnapshot {
  /** Whether the user explicitly consented to Cloudflare Workers AI for this request. */
  cloudflare: boolean;
  /** Whether the user explicitly consented to Groq for this request. */
  groq: boolean;
  /** Optional dynamic check invoked immediately before switching providers. */
  isStillAuthorized?: (provider: ExternalManagedProviderId) => boolean;
}

export interface ProviderCallRequest {
  model: string;
  systemInstruction: string;
  userInput: string;
  maxOutputTokens: number;
  timeoutMs: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export type ProviderCallResponse =
  | {
      ok: true;
      provider: ExternalManagedProviderId;
      model: string;
      data: PromptRefineOutput;
      inputTokens: number | null;
      outputTokens: number | null;
      inputTokensSource: 'provider_reported' | 'estimated';
      outputTokensSource: 'provider_reported' | 'estimated';
      reasoningTokens?: number | null;
      finishReason?: string | null;
      httpStatus?: number;
      rateLimit?: GroqRateLimitSnapshot;
      estimatedNeurons?: number | null;
      durationMs: number;
    }
  | {
      ok: false;
      provider: ExternalManagedProviderId;
      model: string;
      errorKind: ProviderErrorKind;
      statusCode: number;
      message: string;
      retryAfterSeconds?: number;
      isDailyExhaustion?: boolean;
      errorCode?: number | string;
      finishReason?: string | null;
      rateLimit?: GroqRateLimitSnapshot;
      inputTokensHint?: number | null;
      outputTokensHint?: number | null;
      durationMs: number;
    };

export interface ProviderAttemptAudit {
  provider: ExternalManagedProviderId;
  model: string;
  status: 'success' | 'failed' | 'skipped';
  errorKind?: ProviderErrorKind;
  errorCode?: number | string;
  httpStatus?: number;
  finishReason?: string | null;
  reasoningTokens?: number | null;
  reason?: string;
  durationMs?: number;
}

/**
 * Strictly allowlisted structured diagnostic event.
 * Never includes prompts, refined text, raw provider bodies, credentials,
 * Account IDs, authorization headers, or private user PII.
 */
export interface SafeProviderTelemetryEvent {
  requestId: string;
  provider: ExternalManagedProviderId | 'local';
  model: string;
  httpStatus: number | null;
  errorCode: string | null;
  errorKind: ProviderErrorKind | 'none';
  durationMs: number;
  finishReason: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens?: number | null;
  inputTokensSource: 'provider_reported' | 'estimated' | 'none';
  outputTokensSource: 'provider_reported' | 'estimated' | 'none';
  quotaOutcome: 'reserved_committed' | 'failed_upstream' | 'failed_before_send' | 'daily_exhausted' | 'skipped' | 'none';
  quotaUnits: number | null;
  fallbackStatus: 'none' | 'attempted' | 'skipped' | 'succeeded' | 'local_fallback';
  cooldownReason: string | null;
  cooldownUntilIso: string | null;
}

export interface RouterTokenAccounting {
  originalPromptEstimatedTokens: number;
  refinedPromptEstimatedTokens: number;
  providerInputTokens: number | null;
  providerOutputTokens: number | null;
  providerInputSource: 'provider_reported' | 'estimated' | 'none';
  providerOutputSource: 'provider_reported' | 'estimated' | 'none';
  estimatedQuotaUnits: number | null;
  estimatedQuotaUnitLabel: string;
  quotaSource: 'estimated_from_tokens' | 'estimated_conservative' | 'none';
}

export interface RouterRefinementInput {
  prompt: string;
  systemInstruction: string;
  userInput: string;
  /** Optional lazy instruction builder invoked ONLY after adaptive routing returns AI_REFINEMENT_REQUIRED. */
  buildInstructions?: () => {
    systemInstruction: string;
    userInput: string;
  };
  /** Explicit admin-approved opt-in for falling back on internal safety cap exhaustion (defaults to false). */
  allowInternalSafetyCapFallback?: boolean;
  preference: 'auto' | 'local_only' | 'ai_only';
  consent: ProviderConsentSnapshot;
  userId: string;
  targetProfileId?: string;
  strategyOverride?: string;
  policyRestricted?: boolean;
  /** Optional DB-backed user allowance check (kept separate from provider capacity). */
  checkAndReserveUserAllowance?: (provider: ExternalManagedProviderId, model: string) => Promise<
    | { ok: true; reserveHandle: unknown }
    | { ok: false; reason: 'monthly_quota_reached' | 'daily_cap_reached' | 'provider_rate_limited'; message: string; resetAt?: string; retryAfterSeconds?: number }
  >;
  commitUserAllowance?: (
    reserveHandle: unknown,
    provider: ExternalManagedProviderId,
    model: string,
    inputTokens: number,
    outputTokens: number,
    rateLimit?: GroqRateLimitSnapshot
  ) => Promise<void>;
  releaseUserAllowance?: (
    reserveHandle: unknown,
    options?: { rateLimited?: boolean; rateLimit?: GroqRateLimitSnapshot }
  ) => Promise<void>;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  now?: Date;
  requestId?: string;
  /** Logical request ID linking Cloudflare/Groq attempts & customer allowance holds. */
  logicalRequestId?: string;
  /** Numeric workspace ID for scoped durable accounting rows. */
  workspaceId?: number | null;
  /** Original UTC YYYY-MM allowance period key. */
  periodKey?: string;
  /** Marks verified administrator diagnostic requests separately from customer usage. */
  isAdminDiagnostic?: boolean;
  /** Optional async recheck immediately after durable reservation and before outbound HTTP send. */
  isCancelled?: () => boolean | Promise<boolean>;
  /** Optional async consent recheck immediately after durable reservation and before outbound HTTP send. */
  recheckConsent?: (provider: ExternalManagedProviderId) => boolean | Promise<boolean>;
  /** Optional async eligibility recheck immediately after durable reservation and before outbound HTTP send. */
  recheckEligible?: (provider: ExternalManagedProviderId) => boolean | Promise<boolean>;
  /** Callback invoked when durable reservation/settlement encounters an error (never swallowed). */
  onAccountingError?: (detail: {
    stage: 'readiness' | 'reserve' | 'settle' | 'allowance_commit' | 'allowance_release';
    provider?: ExternalManagedProviderId;
    attemptId?: string;
    message: string;
  }) => void;
  onTelemetry?: (event: SafeProviderTelemetryEvent) => void;
}

export type RouterRefinementResult =
  | {
      outcome: 'success';
      provider: ManagedProviderId;
      model: string;
      improvedPrompt: string;
      explanation: string;
      keyChanges: string[];
      targetedAspects: string[];
      fallbackUsed: boolean;
      fallbackReason?: string;
      /** True when an external AI response was rejected by local validation and replaced with local output (customer allowance NOT charged). */
      externalResultRejected?: boolean;
      isContradictory?: boolean;
      isNoChange?: boolean;
      outcomeKind?: 'refined' | 'already_clear' | 'unable_to_refine' | 'missing_information' | 'contradictory';
      clarificationQuestions?: string[];
      attempts: ProviderAttemptAudit[];
      tokenAccounting: RouterTokenAccounting;
      rateLimit?: GroqRateLimitSnapshot;
      billingSource: 'free_tier_cloudflare' | 'free_tier_groq' | 'local_deterministic';
      estimatedCostInr: 0;
      routingDecision?:
        | 'NO_CHANGE_REQUIRED'
        | 'LOCAL_REFINEMENT'
        | 'CLARIFICATION_REQUIRED'
        | 'AI_REFINEMENT_REQUIRED';
      routingReason?: string;
      validationIssues?: string[];
      validationIssueKinds?: string[];
    }
  | {
      outcome: 'blocked' | 'error' | 'cancelled';
      statusCode: number;
      errorKind: ProviderErrorKind | 'contradictory_prompt';
      message: string;
      stopped: boolean;
      attempts: ProviderAttemptAudit[];
      resetAt?: string;
      retryAfterSeconds?: number;
      clarificationQuestions?: string[];
    };

export function detectSafetyRefusalText(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (!lower) return false;
  return (
    /^i (?:cannot|can't|am unable to|won't|must decline to) (?:assist|help|fulfill|process|comply|refine|generate)\b/.test(
      lower
    ) ||
    /\b(?:violates? (?:our|my|the) (?:safety|usage|content) polic|safety refusal|content policy violation|cannot fulfill this request due to safety)\b/.test(
      lower
    )
  );
}

// Central Stage 2A.5 Multi-Provider AI Router.
// Hierarchy:
//   1. Cloudflare Workers AI (@cf/google/gemma-4-26b-a4b-it)  — Primary
//   2. Groq (configured GROQ_MODEL, e.g. openai/gpt-oss-120b) — Secondary
//   3. Project 1 deterministic local refinement engine        — Final fallback
//
// Guarantees:
// - Never runs both external providers simultaneously.
// - Never retries repeatedly against a failing provider.
// - Never consumes external AI quota for contradictory prompts.
// - Never bypasses safety refusals, invalid requests, policy restrictions,
//   user-level allowance exhaustion, revoked consent, or cancellation.
// - Rechecks explicit per-provider consent BEFORE switching from Cloudflare to Groq.

import { analyzePromptIntent } from '../../shared/intelligence/intentAnalyzer.ts';
import { refinePromptLocally } from '../../shared/intelligence/localRefiner.ts';
import { validateRefinedPromptLocally } from '../../shared/intelligence/resultValidator.ts';
import {
  evaluateRefinementRouting,
  type RefinementRoutingDecisionId,
} from '../../shared/intelligence/routingDecision.ts';
import type { RefinementStrategyId, TargetAiProfileId } from '../../shared/intelligence/types.ts';
import { estimateTokens, isGroqGptOssModel } from '../managedAi.ts';
import {
  defaultHealthTracker,
  type MultiProviderHealthTracker,
} from './providerHealth.ts';
import {
  getMultiProviderConfig,
  type MultiProviderRegistryConfig,
} from './providerRegistry.ts';
import { refineWithCloudflare } from './providers/cloudflare.ts';
import { refineWithGroqAdapter } from './providers/groq.ts';
import {
  defaultQuotaManager,
  type MultiProviderQuotaManager,
} from './quotaManager.ts';
import {
  isEligibleForFallback,
  type ExternalManagedProviderId,
  type ProviderAttemptAudit,
  type ProviderCallResponse,
  type RouterRefinementInput,
  type RouterRefinementResult,
} from './providerTypes.ts';
import {
  getUtcDayKey,
  getUtcPeriodKey,
  isPostgresDurableAccountingFlagEnabled,
  type DurableAccountingStore,
} from './durableAccounting.ts';

export interface ProviderRouterDependencies {
  config?: MultiProviderRegistryConfig;
  quotaManager?: MultiProviderQuotaManager;
  healthTracker?: MultiProviderHealthTracker;
  cloudflareCall?: typeof refineWithCloudflare;
  groqCall?: typeof refineWithGroqAdapter;
  resolveGroqModel?: (cfg: MultiProviderRegistryConfig) => Promise<string>;
  /** Durable accounting store integrated into every external provider attempt. */
  durableStore?: DurableAccountingStore;
  /** Optional explicit flag override for unit tests; defaults strictly to DURABLE_ACCOUNTING_ENABLED === 'true'. */
  durableAccountingEnabled?: boolean;
  /** Legacy alias kept for compatibility; dispatch gate is now ALWAYS enforced. */
  requireDurableAccounting?: boolean;
}

function buildLocalFallbackSuccess(params: {
  prompt: string;
  targetProfileId?: string;
  strategyOverride?: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
  attempts: ProviderAttemptAudit[];
  routingDecision?: RefinementRoutingDecisionId;
  routingReason?: string;
  validationIssues?: string[];
  validationIssueKinds?: string[];
}): RouterRefinementResult {
  const local = refinePromptLocally(params.prompt, {
    targetProfileId: (params.targetProfileId as TargetAiProfileId | undefined) ?? 'auto',
    strategyOverride: (params.strategyOverride as RefinementStrategyId | 'auto' | undefined) ?? 'auto',
  });
  return {
    outcome: 'success',
    provider: 'local',
    model: 'deterministic-local',
    improvedPrompt: local.improvedPrompt,
    explanation: local.explanation,
    keyChanges: local.keyChanges,
    targetedAspects: local.targetedAspects,
    fallbackUsed: params.fallbackUsed,
    fallbackReason: params.fallbackReason,
    isContradictory: local.isContradictory,
    isNoChange: local.isNoChange,
    outcomeKind: local.outcomeKind,
    clarificationQuestions: local.clarificationQuestions,
    attempts: params.attempts,
    tokenAccounting: {
      originalPromptEstimatedTokens: local.tokenEstimate.originalEstimatedTokens,
      refinedPromptEstimatedTokens: local.tokenEstimate.refinedEstimatedTokens,
      providerInputTokens: null,
      providerOutputTokens: null,
      providerInputSource: 'none',
      providerOutputSource: 'none',
      estimatedQuotaUnits: 0,
      estimatedQuotaUnitLabel: 'none',
      quotaSource: 'none',
    },
    billingSource: 'local_deterministic',
    estimatedCostInr: 0,
    routingDecision: params.routingDecision,
    routingReason: params.routingReason,
    validationIssues: params.validationIssues,
    validationIssueKinds: params.validationIssueKinds,
  };
}

/**
 * Strips raw JSON payloads, failed_generation snippets, or overly verbose
 * upstream errors so user-facing attempt/fallback strings stay concise and safe.
 */
function sanitizePublicReason(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  if (
    cleaned.includes('{') ||
    cleaned.includes('}') ||
    /failed_generation|json_validate_failed|gsk_|cf_|bearer\s+/i.test(cleaned)
  ) {
    return fallback;
  }
  return cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned;
}

/**
 * Adaptive output token budget sized to prompt complexity so short prompts still
 * have enough room for structured JSON envelopes (improvedPrompt, explanation,
 * keyChanges, targetedAspects) without hitting premature truncation.
 * For Groq GPT-OSS reasoning models, reserves modest headroom inside providerCap
 * so low-effort reasoning tokens + concise JSON both fit safely.
 */
export function computeAdaptiveMaxOutputTokens(
  prompt: string,
  providerCap: number,
  options?: { isGroqGptOss?: boolean }
): number {
  const est = estimateTokens(prompt);
  const base =
    est <= 80 ? 480 : est <= 150 ? 560 : est <= 400 ? 650 : 900;
  const reasoningHeadroom = options?.isGroqGptOss ? 240 : 0;
  return Math.min(providerCap, base + reasoningHeadroom);
}

function isProviderConsented(
  consent: RouterRefinementInput['consent'],
  provider: ExternalManagedProviderId
): boolean {
  if (!consent[provider]) return false;
  if (consent.isStillAuthorized && !consent.isStillAuthorized(provider)) return false;
  return true;
}

export async function routeManagedRefinement(
  input: RouterRefinementInput,
  deps: ProviderRouterDependencies = {}
): Promise<RouterRefinementResult> {
  const cfg = deps.config ?? getMultiProviderConfig();
  const quotaManager = deps.quotaManager ?? defaultQuotaManager;
  const healthTracker = deps.healthTracker ?? defaultHealthTracker;
  const callCloudflare = deps.cloudflareCall ?? refineWithCloudflare;
  const callGroq = deps.groqCall ?? refineWithGroqAdapter;
  const now = input.now ?? new Date();
  const attempts: ProviderAttemptAudit[] = [];
  const requestId =
    input.requestId || `req_${Math.random().toString(16).slice(2, 10)}${Date.now().toString(16).slice(-4)}`;

  if (input.signal?.aborted) {
    return {
      outcome: 'cancelled',
      statusCode: 499,
      errorKind: 'cancelled',
      message: 'Request cancelled by user.',
      stopped: true,
      attempts,
    };
  }

  // Step 1: Server-side deterministic local-first routing enforcement (Stage 2A.6.1).
  // External AI is permitted ONLY when evaluateRefinementRouting returns AI_REFINEMENT_REQUIRED.
  const routing = evaluateRefinementRouting(input.prompt, {
    strategyOverride: (input.strategyOverride as RefinementStrategyId | 'auto' | undefined) ?? 'auto',
  });

  if (routing.signals.promptInjectionDetected) {
    return buildLocalFallbackSuccess({
      prompt: input.prompt,
      targetProfileId: input.targetProfileId,
      strategyOverride: input.strategyOverride,
      fallbackUsed: false,
      fallbackReason: 'Stopped locally before calling external AI due to instruction-override phrasing.',
      attempts,
      routingDecision: routing.decision,
      routingReason: routing.reason,
    });
  }
  const analysis = analyzePromptIntent(input.prompt, {
    strategyOverride: (input.strategyOverride as RefinementStrategyId | 'auto' | undefined) ?? 'auto',
  });
  if ((analysis.contradictions?.length ?? 0) > 0 || routing.decision === 'CLARIFICATION_REQUIRED') {
    return buildLocalFallbackSuccess({
      prompt: input.prompt,
      targetProfileId: input.targetProfileId,
      strategyOverride: input.strategyOverride,
      fallbackUsed: false,
      fallbackReason:
        (analysis.contradictions?.length ?? 0) > 0
          ? 'Stopped locally before calling external AI because instructions conflict.'
          : 'Stopped locally before calling external AI because essential context is missing.',
      attempts,
      routingDecision: 'CLARIFICATION_REQUIRED',
      routingReason: routing.reason,
    });
  }

  // Policy restriction guard — never bypass with fallback
  if (input.policyRestricted) {
    return {
      outcome: 'blocked',
      statusCode: 403,
      errorKind: 'policy_restricted',
      message: 'This request is restricted by policy and cannot be sent to external AI providers.',
      stopped: true,
      attempts,
    };
  }

  // Step 2: Local-only preference — zero external calls
  if (input.preference === 'local_only') {
    return buildLocalFallbackSuccess({
      prompt: input.prompt,
      targetProfileId: input.targetProfileId,
      strategyOverride: input.strategyOverride,
      fallbackUsed: false,
      attempts,
      routingDecision: routing.decision,
      routingReason: routing.reason,
    });
  }

  // Enforce adaptive routing server-side: NO_CHANGE_REQUIRED and LOCAL_REFINEMENT
  // NEVER consume external AI tokens (even if a legacy client requests ai_only).
  if (routing.decision !== 'AI_REFINEMENT_REQUIRED' || !routing.shouldCallExternalAi) {
    return buildLocalFallbackSuccess({
      prompt: input.prompt,
      targetProfileId: input.targetProfileId,
      strategyOverride: input.strategyOverride,
      fallbackUsed: false,
      fallbackReason:
        routing.decision === 'NO_CHANGE_REQUIRED'
          ? 'Prompt is already clear — kept local with zero external AI tokens used.'
          : 'Handled locally by Project 1 adaptive routing — external AI tokens not required.',
      attempts,
      routingDecision: routing.decision,
      routingReason: routing.reason,
    });
  }

  // Stage 2A.7C: Assemble external instructions lazily ONLY after routing determines
  // external generative AI is necessary (saves CPU/overhead on local-only prompts).
  const builtInstructions = input.buildInstructions
    ? input.buildInstructions()
    : { systemInstruction: input.systemInstruction, userInput: input.userInput };
  const effectiveSystemInstruction = builtInstructions.systemInstruction;
  const effectiveUserInput = builtInstructions.userInput;
  const fallbackPolicy = {
    allowInternalSafetyCapFallback: input.allowInternalSafetyCapFallback === true,
  };

  const estPromptTokens = estimateTokens(input.prompt);
  const estProviderInputTokens =
    estimateTokens(effectiveSystemInstruction) + estimateTokens(effectiveUserInput);

  // Validate input token limit against the widest enabled provider ceiling
  const maxAllowedInput = Math.max(cfg.cloudflare.maxInputTokens, cfg.groq.maxInputTokens);
  if (estPromptTokens > maxAllowedInput) {
    return {
      outcome: 'error',
      statusCode: 400,
      errorKind: 'invalid_request',
      message: `Prompt exceeds the free-tier input limit (~${estPromptTokens} estimated tokens vs ${maxAllowedInput} max). Shorten the prompt or use local refinement.`,
      stopped: false,
      attempts,
    };
  }

  const providerOrder: ExternalManagedProviderId[] = cfg.fallbackEnabled
    ? ['cloudflare', 'groq']
    : ['cloudflare'];

  let lastFailureReason = '';
  let lastFailureStatus = 503;
  let lastFailureKind:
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
    | 'disabled'
    | 'not_configured' = 'not_configured';
  let userAllowanceHandle: unknown = null;
  let userAllowanceReserved = false;

  const durableStore = deps.durableStore;
  const durableFlagEnabled =
    deps.durableAccountingEnabled !== undefined
      ? deps.durableAccountingEnabled
      : isPostgresDurableAccountingFlagEnabled();
  const originalDayKey = getUtcDayKey(now);
  const originalPeriodKey = input.periodKey ?? getUtcPeriodKey(now);
  const logicalRequestId = input.logicalRequestId ?? requestId;

  // Stage 2A.7F UNCONDITIONAL EXTERNAL DISPATCH GATE:
  // Every managed external inference attempt requires:
  //   1. DURABLE_ACCOUNTING_ENABLED=true (explicitly enabled)
  //   2. Attached durable accounting store
  //   3. Verified database connectivity & schema readiness (flagEnabled && ready)
  //   4. Committed provider reservation inside the loop before HTTP send
  // Caller flags can NEVER bypass this gate!
  if (!durableFlagEnabled) {
    input.onAccountingError?.({
      stage: 'readiness',
      message: 'DURABLE_ACCOUNTING_ENABLED is not true — external dispatch blocked.',
    });
    if (input.preference === 'ai_only') {
      return {
        outcome: 'error',
        statusCode: 503,
        errorKind: 'accounting_failure',
        message: 'Durable accounting is disabled — external AI dispatch blocked safely.',
        stopped: true,
        attempts,
      };
    }
    return buildLocalFallbackSuccess({
      prompt: input.prompt,
      targetProfileId: input.targetProfileId,
      strategyOverride: input.strategyOverride,
      fallbackUsed: true,
      fallbackReason:
        'Durable accounting is disabled — refined safely with Project 1 local intelligence (zero external tokens used).',
      attempts,
      routingDecision: routing.decision,
      routingReason: routing.reason,
    });
  }

  if (!durableStore) {
    input.onAccountingError?.({
      stage: 'readiness',
      message: 'Durable accounting store is required but not attached.',
    });
    if (input.preference === 'ai_only') {
      return {
        outcome: 'error',
        statusCode: 503,
        errorKind: 'accounting_failure',
        message: 'Durable accounting is unavailable — external AI dispatch blocked safely.',
        stopped: true,
        attempts,
      };
    }
    return buildLocalFallbackSuccess({
      prompt: input.prompt,
      targetProfileId: input.targetProfileId,
      strategyOverride: input.strategyOverride,
      fallbackUsed: true,
      fallbackReason:
        'Durable accounting is not ready — refined safely with Project 1 local intelligence (zero external tokens used).',
      attempts,
      routingDecision: routing.decision,
      routingReason: routing.reason,
    });
  }

  const readiness = await durableStore.checkReadiness();
  if (!readiness.ready || !readiness.flagEnabled) {
    input.onAccountingError?.({
      stage: 'readiness',
      message: readiness.reason,
    });
    if (input.preference === 'ai_only') {
      return {
        outcome: 'error',
        statusCode: 503,
        errorKind: 'accounting_failure',
        message: 'Durable accounting is unavailable or unmigrated — external AI dispatch blocked safely.',
        stopped: true,
        attempts,
      };
    }
    return buildLocalFallbackSuccess({
      prompt: input.prompt,
      targetProfileId: input.targetProfileId,
      strategyOverride: input.strategyOverride,
      fallbackUsed: true,
      fallbackReason:
        'Durable accounting is unavailable or pending migration — refined safely with Project 1 local intelligence.',
      attempts,
      routingDecision: routing.decision,
      routingReason: routing.reason,
    });
  }

  for (let i = 0; i < providerOrder.length; i++) {
    const provider = providerOrder[i];
    const isFallbackAttempt = i > 0;
    // Separate durable attempt ID per provider under the same logical request ID
    const attemptId = `${logicalRequestId}:${provider}`;

    if (input.signal?.aborted) {
      return {
        outcome: 'cancelled',
        statusCode: 499,
        errorKind: 'cancelled',
        message: 'Request cancelled by user.',
        stopped: true,
        attempts,
      };
    }

    // Recheck explicit consent IMMEDIATELY before each provider (including before switching!)
    // Stage 2A.7F STRICT FALLBACK FIX: Removed Groq-only consent shortcut.
    // Groq is NEVER reachable without confirmed Cloudflare upstream daily quota exhaustion.
    if (!isProviderConsented(input.consent, provider)) {
      attempts.push({
        provider,
        model: provider === 'cloudflare' ? cfg.cloudflare.model : cfg.groq.groqConfiguredModel,
        status: 'skipped',
        reason: isFallbackAttempt
          ? `Consent not granted or revoked for ${provider} fallback.`
          : `Explicit consent not granted for ${provider}.`,
      });
      if (!lastFailureReason) {
        lastFailureReason = `Explicit consent is required before sending your prompt to ${provider}.`;
      }
      break;
    }

    // Check health/config without sending any network call
    const health = healthTracker.getProviderHealth(provider, cfg, quotaManager, { now });
    if (
      health.state === 'Disabled' ||
      health.state === 'Not configured' ||
      health.state === 'Daily quota exhausted' ||
      health.state === 'Authentication error' ||
      health.state === 'Temporarily unavailable'
    ) {
      const quotaSnap = quotaManager.getSnapshot(provider, now);
      const mappedKind =
        health.state === 'Daily quota exhausted'
          ? quotaSnap.dailyExhausted
            ? 'quota_exhausted'
            : 'internal_safety_cap_exhausted'
          : health.state === 'Authentication error'
            ? 'auth_error'
            : health.state === 'Disabled'
              ? 'disabled'
              : health.state === 'Not configured'
                ? 'not_configured'
                : 'upstream_5xx';
      attempts.push({
        provider,
        model: health.model,
        status: 'skipped',
        errorKind: mappedKind,
        reason: health.detail,
      });
      lastFailureKind = mappedKind;
      lastFailureReason = health.detail;
      lastFailureStatus =
        mappedKind === 'quota_exhausted' || mappedKind === 'internal_safety_cap_exhausted' ? 429 : 503;
      // Stage 2A.7C: Default strictly to confirmed upstream daily quota exhaustion.
      // Internal safety-cap exhaustion may fall back ONLY when explicitly approved.
      if (isEligibleForFallback(mappedKind, fallbackPolicy)) {
        continue;
      }
      break;
    }

    // Resolve model strictly from server configuration / discovery (never arbitrary frontend IDs)
    const model =
      provider === 'cloudflare'
        ? cfg.cloudflare.model
        : deps.resolveGroqModel
          ? await deps.resolveGroqModel(cfg)
          : cfg.groq.groqConfiguredModel;

    if (!model) {
      attempts.push({
        provider,
        model: '',
        status: 'skipped',
        errorKind: 'not_configured',
        reason: `No eligible model available for ${provider}.`,
      });
      lastFailureKind = 'not_configured';
      lastFailureReason = `No eligible model available for ${provider}.`;
      break;
    }

    // Step 3: Enforce individual user allowance ONCE before first external call.
    // Exhausted user allowance MUST stop immediately — NEVER fall back to another provider!
    if (!userAllowanceReserved && input.checkAndReserveUserAllowance) {
      const allowanceRes = await input.checkAndReserveUserAllowance(provider, model);
      if (!allowanceRes.ok) {
        attempts.push({
          provider,
          model,
          status: 'skipped',
          errorKind: 'user_allowance_exhausted',
          reason: allowanceRes.message,
        });
        return {
          outcome: 'blocked',
          statusCode: 429,
          errorKind: 'user_allowance_exhausted',
          message: allowanceRes.message,
          stopped: true,
          resetAt: allowanceRes.resetAt,
          retryAfterSeconds: allowanceRes.retryAfterSeconds,
          attempts,
        };
      }
      userAllowanceHandle = allowanceRes.reserveHandle;
      userAllowanceReserved = true;
    }

    // Step 4: Reserve per-provider quota synchronously (in-memory RPM/TPM guard)
    const adaptiveMaxOut = computeAdaptiveMaxOutputTokens(
      input.prompt,
      provider === 'cloudflare' ? cfg.cloudflare.maxOutputTokens : cfg.groq.maxOutputTokens,
      { isGroqGptOss: provider === 'groq' && isGroqGptOssModel(model) }
    );

    const quotaRes = quotaManager.reserve({
      provider,
      userId: input.userId,
      estimatedInputTokens: estProviderInputTokens,
      maxOutputTokens: adaptiveMaxOut,
      dailyRequestCap:
        provider === 'cloudflare' ? cfg.cloudflare.dailyRequestCap : cfg.groq.globalDailyRequestCap,
      dailyUnitCap:
        provider === 'cloudflare' ? cfg.cloudflare.dailyNeuronCap : cfg.groq.globalDailyRequestCap,
      rpm: provider === 'cloudflare' ? cfg.cloudflare.rpm : cfg.groq.globalRpm,
      tpm: provider === 'cloudflare' ? cfg.cloudflare.tpm : cfg.groq.globalTpm,
      perUserRpm: cfg.perUserRpm,
      now,
    });

    if (!quotaRes.ok) {
      // Stage 2A.7C/D: Distinguish internal safety cap exhaustion from confirmed upstream exhaustion.
      const mappedKind =
        quotaRes.reason === 'daily_quota_exhausted'
          ? 'internal_safety_cap_exhausted'
          : 'rate_limited';
      attempts.push({
        provider,
        model,
        status: 'skipped',
        errorKind: mappedKind,
        reason: quotaRes.message,
      });
      lastFailureKind = mappedKind;
      lastFailureReason = quotaRes.message;
      lastFailureStatus = 429;
      if (isEligibleForFallback(mappedKind, fallbackPolicy)) {
        continue;
      }
      break;
    }

    // Step 4b: Stage 2A.7F UNCONDITIONAL committed durable reservation BEFORE outbound HTTP call.
    // Releases DB lock before HTTP call begins!
    let durableReserved = false;
    const numericUserId = /^\d+$/.test(input.userId) ? Number.parseInt(input.userId, 10) : null;
    {
      const reservedUnits =
        provider === 'cloudflare' ? Math.max(1, quotaRes.reservation.reservedUnits) : 1;
      const durRes = await durableStore.reserveCall({
        requestId: attemptId,
        logicalRequestId,
        workspaceId: input.workspaceId ?? null,
        provider,
        model,
        userId: numericUserId,
        isAdminDiagnostic: Boolean(input.isAdminDiagnostic),
        dayKey: originalDayKey,
        periodKey: originalPeriodKey,
        estimatedInputTokens: estProviderInputTokens,
        reservedUnits,
        dailyRequestCap:
          provider === 'cloudflare' ? cfg.cloudflare.dailyRequestCap : cfg.groq.globalDailyRequestCap,
        dailyUnitCap:
          provider === 'cloudflare' ? cfg.cloudflare.dailyNeuronCap : cfg.groq.globalDailyRequestCap,
        allowanceHoldStatus: userAllowanceReserved ? 'held' : 'none',
        now,
      });

      if (!durRes.ok) {
        // Release local RPM/TPM reservation since HTTP call will NOT execute
        quotaManager.reconcile({
          reservation: quotaRes.reservation,
          outcome: 'failed_before_send',
          now,
        });
        const mappedKind =
          durRes.reason === 'upstream_daily_exhausted'
            ? 'quota_exhausted'
            : durRes.reason === 'internal_safety_cap_exhausted'
              ? 'internal_safety_cap_exhausted'
              : durRes.reason === 'duplicate_request'
                ? 'duplicate_request'
                : 'accounting_failure';
        if (mappedKind === 'accounting_failure') {
          input.onAccountingError?.({
            stage: 'reserve',
            provider,
            attemptId,
            message: durRes.detail,
          });
        }
        attempts.push({
          provider,
          model,
          status: 'skipped',
          errorKind: mappedKind,
          reason: durRes.detail,
        });
        lastFailureKind = mappedKind;
        lastFailureReason = durRes.detail;
        lastFailureStatus = mappedKind === 'duplicate_request' ? 409 : mappedKind === 'accounting_failure' ? 503 : 429;
        if (isEligibleForFallback(mappedKind, fallbackPolicy)) {
          continue;
        }
        break;
      }
      durableReserved = true;
    }

    // Step 4c: Stage 2A.7H PRE-DISPATCH CANCELLATION, CONSENT & ELIGIBILITY GATE
    // Runs strictly AFTER the durable reservation commits and IMMEDIATELY BEFORE outbound HTTP dispatch.
    // Releases provider reservation as 'released_before_send' (never transmitted) + customer allowance.
    const preCancelled =
      Boolean(input.signal?.aborted) ||
      (input.isCancelled ? Boolean(await input.isCancelled()) : false);
    const preConsentOk = input.recheckConsent
      ? Boolean(await input.recheckConsent(provider))
      : Boolean(input.consent[provider]);
    const preEligible = input.recheckEligible
      ? Boolean(await input.recheckEligible(provider))
      : true;

    if (preCancelled || !preConsentOk || !preEligible) {
      quotaManager.reconcile({
        reservation: quotaRes.reservation,
        outcome: 'failed_before_send',
        now,
      });

      const releaseReason = preCancelled
        ? 'Request cancelled before provider dispatch.'
        : !preConsentOk
          ? `Consent for ${provider} was revoked before dispatch.`
          : `Request is no longer eligible for ${provider} dispatch.`;
      const releaseKind = preCancelled
        ? 'cancelled'
        : !preConsentOk
          ? 'consent_revoked'
          : 'ineligible_before_send';

      let preHoldStatus: 'none' | 'released' | 'pending_recovery' = 'none';
      if (userAllowanceReserved && input.releaseUserAllowance) {
        try {
          await input.releaseUserAllowance(userAllowanceHandle, { rateLimited: false });
          preHoldStatus = 'released';
        } catch (relErr) {
          preHoldStatus = 'pending_recovery';
          input.onAccountingError?.({
            stage: 'allowance_release',
            provider,
            attemptId,
            message: relErr instanceof Error ? relErr.message : 'Pre-dispatch allowance release failed',
          });
        }
        userAllowanceReserved = false;
      }

      if (durableReserved) {
        durableReserved = false;
        const relSettle = await durableStore.settleCall({
          requestId: attemptId,
          outcome: 'released_before_send',
          reportedInputTokens: null,
          reportedOutputTokens: null,
          reportedInputSource: 'none',
          reportedOutputSource: 'none',
          settledUnits: 0,
          outcomeKind: releaseKind,
          failureCategory: releaseKind,
          allowanceHoldStatus: preHoldStatus,
          now,
        });
        if (!relSettle.ok) {
          input.onAccountingError?.({
            stage: 'settle',
            provider,
            attemptId,
            message: relSettle.error ?? 'Pre-dispatch released_before_send settlement failed',
          });
        }
      }

      attempts.push({
        provider,
        model,
        status: 'skipped',
        errorKind: preCancelled ? 'cancelled' : !preConsentOk ? 'policy_restricted' : 'disabled',
        reason: releaseReason,
      });

      if (preCancelled) {
        return {
          outcome: 'blocked',
          statusCode: 499,
          errorKind: 'cancelled',
          message: releaseReason,
          stopped: true,
          attempts,
        };
      }
      if (!preConsentOk) {
        return {
          outcome: 'blocked',
          statusCode: 403,
          errorKind: 'policy_restricted',
          message: releaseReason,
          stopped: true,
          attempts,
        };
      }
      lastFailureKind = 'disabled';
      lastFailureReason = releaseReason;
      lastFailureStatus = 503;
      break;
    }

    // Step 5: Execute SINGLE non-retrying call to this provider
    let response: ProviderCallResponse;
    try {
      if (provider === 'cloudflare') {
        response = await callCloudflare({
          apiToken: cfg.cloudflare.apiToken,
          accountId: cfg.cloudflare.accountId,
          freeOnly: cfg.freeOnly,
          freePlanConfirmed: cfg.cloudflare.freePlanConfirmed,
          model,
          systemInstruction: effectiveSystemInstruction,
          userInput: effectiveUserInput,
          maxOutputTokens: adaptiveMaxOut,
          timeoutMs: cfg.cloudflare.timeoutMs,
          signal: input.signal,
          fetchImpl: input.fetchImpl,
        });
      } else {
        response = await callGroq({
          groqConfig: cfg.groq,
          model,
          systemInstruction: effectiveSystemInstruction,
          userInput: effectiveUserInput,
          maxOutputTokens: adaptiveMaxOut,
          signal: input.signal,
          fetchImpl: input.fetchImpl,
        });
      }
    } catch {
      response = {
        ok: false,
        provider,
        model,
        errorKind: input.signal?.aborted ? 'cancelled' : 'network',
        statusCode: input.signal?.aborted ? 499 : 502,
        message: input.signal?.aborted
          ? 'Request cancelled by user.'
          : `Unexpected error calling ${provider}.`,
        durationMs: 0,
      };
    }

    // Step 6: Handle SUCCESS
    if (response.ok) {
      const actualIn = response.inputTokens ?? estProviderInputTokens;
      const actualOut = response.outputTokens ?? estimateTokens(response.data.improvedPrompt);
      const refinedEstTokens = estimateTokens(response.data.improvedPrompt);

      // Always reconcile attempted provider consumption against the provider quota ledger.
      const reconciledUnits = quotaManager.reconcile({
        reservation: quotaRes.reservation,
        outcome: 'success',
        actualInputTokens: actualIn,
        actualOutputTokens: actualOut,
        reasoningTokens: response.reasoningTokens ?? 0,
        now,
      });
      healthTracker.recordSuccess(provider, now);

      // Stage 2A.7D FAIRNESS FIX: Validate AI output locally BEFORE charging customer allowance
      // across BOTH auto and ai_only execution paths!
      // Rejected AI outputs MUST release customer allowance while keeping provider consumption recorded.
      const localCheck = validateRefinedPromptLocally({
        originalPrompt: input.prompt,
        refinedPrompt: response.data.improvedPrompt,
        source: 'ai',
      });
      const validationRejected = localCheck.shouldFallbackToLocal;
      const rejectedToLocal = validationRejected && input.preference === 'auto';

      let allowanceCommitted = false;
      let allowanceHoldStatus: 'none' | 'committed' | 'released' | 'pending_recovery' =
        userAllowanceReserved ? 'released' : 'none';

      if (validationRejected) {
        if (userAllowanceReserved && input.releaseUserAllowance) {
          try {
            await input.releaseUserAllowance(userAllowanceHandle, {
              rateLimited: false,
              rateLimit: response.rateLimit,
            });
            allowanceHoldStatus = 'released';
          } catch (relErr) {
            allowanceHoldStatus = 'pending_recovery';
            input.onAccountingError?.({
              stage: 'allowance_release',
              provider,
              attemptId,
              message: relErr instanceof Error ? relErr.message : 'Allowance release failed',
            });
          }
          userAllowanceReserved = false;
        }
      } else if (userAllowanceReserved && input.commitUserAllowance) {
        try {
          await input.commitUserAllowance(
            userAllowanceHandle,
            provider,
            response.model,
            actualIn,
            actualOut,
            response.rateLimit
          );
          allowanceCommitted = true;
          allowanceHoldStatus = 'committed';
        } catch (comErr) {
          allowanceHoldStatus = 'pending_recovery';
          input.onAccountingError?.({
            stage: 'allowance_commit',
            provider,
            attemptId,
            message: comErr instanceof Error ? comErr.message : 'Allowance commit failed',
          });
        }
        userAllowanceReserved = false;
      }

      if (durableStore && durableReserved) {
        const settleRes = await durableStore.settleCall({
          requestId: attemptId,
          outcome: 'settled_success',
          reportedInputTokens: response.inputTokens,
          reportedOutputTokens: response.outputTokens,
          reportedReasoningTokens: response.reasoningTokens ?? null,
          reportedInputSource: response.inputTokensSource,
          reportedOutputSource: response.outputTokensSource,
          settledUnits: provider === 'cloudflare' ? reconciledUnits : 1,
          outcomeKind: validationRejected ? 'validation_rejected' : 'delivered',
          failureCategory: validationRejected ? 'local_validation_rejected' : 'none',
          validationRejected,
          allowanceHoldStatus,
          allowanceCommitted,
          now,
        });
        if (!settleRes.ok) {
          input.onAccountingError?.({
            stage: 'settle',
            provider,
            attemptId,
            message: settleRes.error ?? 'Durable settlement failed',
          });
        }
      }

      attempts.push({
        provider,
        model: response.model,
        status: 'success',
        httpStatus: response.httpStatus ?? 200,
        finishReason: response.finishReason ?? null,
        reasoningTokens: response.reasoningTokens ?? null,
        durationMs: response.durationMs,
      });

      input.onTelemetry?.({
        requestId,
        provider,
        model: response.model,
        httpStatus: response.httpStatus ?? 200,
        errorCode: null,
        errorKind: 'none',
        durationMs: response.durationMs,
        finishReason: response.finishReason ?? null,
        inputTokens: response.inputTokens,
        outputTokens: response.outputTokens,
        reasoningTokens: response.reasoningTokens ?? null,
        inputTokensSource: response.inputTokensSource,
        outputTokensSource: response.outputTokensSource,
        quotaOutcome: 'reserved_committed',
        quotaUnits: provider === 'cloudflare' ? reconciledUnits : 1,
        fallbackStatus: rejectedToLocal
          ? 'local_fallback'
          : isFallbackAttempt
            ? 'succeeded'
            : 'none',
        cooldownReason: null,
        cooldownUntilIso: null,
      });

      if (validationRejected && input.preference === 'ai_only') {
        return {
          outcome: 'error',
          statusCode: 502,
          errorKind: 'invalid_output',
          message:
            'The AI output did not pass Project 1 local quality checks and was rejected without charging your allowance.',
          stopped: false,
          attempts,
        };
      }

      if (rejectedToLocal) {
        const localSafe = buildLocalFallbackSuccess({
          prompt: input.prompt,
          targetProfileId: input.targetProfileId,
          strategyOverride: input.strategyOverride,
          fallbackUsed: true,
          fallbackReason:
            'AI output did not pass local quality checks — refined safely with Project 1 local intelligence.',
          attempts,
          routingDecision: routing.decision,
          routingReason: routing.reason,
          validationIssues: localCheck.issues.map((item) => item.message),
          validationIssueKinds: localCheck.issues.map((item) => item.code),
        });
        if (localSafe.outcome === 'success') {
          return {
            ...localSafe,
            externalResultRejected: true,
            tokenAccounting: {
              ...localSafe.tokenAccounting,
              providerInputTokens: response.inputTokens ?? estProviderInputTokens,
              providerOutputTokens: response.outputTokens ?? refinedEstTokens,
              providerInputSource: response.inputTokensSource,
              providerOutputSource: response.outputTokensSource,
              estimatedQuotaUnits: provider === 'cloudflare' ? reconciledUnits : 1,
              estimatedQuotaUnitLabel: provider === 'cloudflare' ? 'neurons (est.)' : 'request',
              quotaSource:
                provider === 'cloudflare'
                  ? response.inputTokens !== null && response.outputTokens !== null
                    ? 'estimated_from_tokens'
                    : 'estimated_conservative'
                  : 'estimated_from_tokens',
            },
          };
        }
        return localSafe;
      }

      return {
        outcome: 'success',
        provider,
        model: response.model,
        improvedPrompt: response.data.improvedPrompt,
        explanation: response.data.explanation,
        keyChanges: response.data.keyChanges,
        targetedAspects: response.data.targetedAspects,
        fallbackUsed: isFallbackAttempt,
        fallbackReason: isFallbackAttempt
          ? `Primary provider daily quota exhausted (${sanitizePublicReason(lastFailureReason, 'daily quota exhausted')}) — refined via ${provider === 'groq' ? 'Groq' : provider}.`
          : undefined,
        isNoChange: response.data.improvedPrompt.trim() === input.prompt.trim(),
        outcomeKind: response.data.improvedPrompt.trim() === input.prompt.trim() ? 'already_clear' : 'refined',
        attempts,
        tokenAccounting: {
          originalPromptEstimatedTokens: estPromptTokens,
          refinedPromptEstimatedTokens: refinedEstTokens,
          providerInputTokens: response.inputTokens ?? estProviderInputTokens,
          providerOutputTokens: response.outputTokens ?? refinedEstTokens,
          providerInputSource: response.inputTokensSource,
          providerOutputSource: response.outputTokensSource,
          estimatedQuotaUnits: provider === 'cloudflare' ? reconciledUnits : 1,
          estimatedQuotaUnitLabel: provider === 'cloudflare' ? 'neurons (est.)' : 'request',
          quotaSource:
            provider === 'cloudflare'
              ? response.inputTokens !== null && response.outputTokens !== null
                ? 'estimated_from_tokens'
                : 'estimated_conservative'
              : 'estimated_from_tokens',
        },
        rateLimit: response.rateLimit,
        billingSource: provider === 'cloudflare' ? 'free_tier_cloudflare' : 'free_tier_groq',
        estimatedCostInr: 0,
        routingDecision: routing.decision,
        routingReason: routing.reason,
        validationIssues:
          localCheck.issues.length > 0 ? localCheck.issues.map((item) => item.message) : undefined,
        validationIssueKinds:
          localCheck.issues.length > 0 ? localCheck.issues.map((item) => item.code) : undefined,
      };
    }

    // Step 7: Handle FAILURE — reconcile conservatively!
    let quotaOutcome: 'failed_upstream' | 'failed_before_send' | 'daily_exhausted' = 'failed_upstream';
    let quotaUnits = 0;
    if (response.errorKind === 'quota_exhausted' || response.isDailyExhaustion) {
      quotaOutcome = 'daily_exhausted';
      quotaUnits = quotaManager.reconcile({
        reservation: quotaRes.reservation,
        outcome: 'daily_exhausted',
        exhaustionReason: response.message,
        errorCode: response.errorCode ?? '3036',
        now,
      });
    } else if (response.errorKind === 'cancelled') {
      // Request may have reached upstream already — keep conservative estimate if Cloudflare
      quotaOutcome = provider === 'cloudflare' ? 'failed_upstream' : 'failed_before_send';
      quotaUnits = quotaManager.reconcile({
        reservation: quotaRes.reservation,
        outcome: quotaOutcome,
        now,
      });
    } else {
      quotaUnits = quotaManager.reconcile({
        reservation: quotaRes.reservation,
        outcome: 'failed_upstream',
        actualInputTokens: response.inputTokensHint,
        actualOutputTokens: response.outputTokensHint,
        now,
      });
    }

    healthTracker.recordFailure(provider, response.errorKind, response.message, {
      retryAfterSeconds: response.retryAfterSeconds,
      now,
    });

    if (durableStore && durableReserved) {
      const settleFailRes = await durableStore.settleCall({
        requestId: attemptId,
        outcome: 'settled_failed',
        reportedInputTokens: response.inputTokensHint ?? null,
        reportedOutputTokens: response.outputTokensHint ?? null,
        reportedReasoningTokens: null,
        reportedInputSource: response.inputTokensHint != null ? 'estimated' : 'none',
        reportedOutputSource: response.outputTokensHint != null ? 'estimated' : 'none',
        settledUnits: provider === 'cloudflare' ? quotaUnits : 1,
        outcomeKind: response.errorKind,
        failureCategory: response.errorKind,
        validationRejected: false,
        allowanceHoldStatus: 'released',
        allowanceCommitted: false,
        markUpstreamDailyExhausted:
          response.errorKind === 'quota_exhausted' || Boolean(response.isDailyExhaustion),
        upstreamExhaustedReason:
          response.errorKind === 'quota_exhausted' || Boolean(response.isDailyExhaustion)
            ? sanitizePublicReason(response.message, 'Confirmed upstream daily quota exhausted.')
            : undefined,
        now,
      });
      if (!settleFailRes.ok) {
        input.onAccountingError?.({
          stage: 'settle',
          provider,
          attemptId,
          message: settleFailRes.error ?? 'Durable failure settlement error',
        });
      }
    }

    const postFailureHealth = healthTracker.getProviderHealth(provider, cfg, quotaManager, { now });
    const willAttemptFallback =
      isEligibleForFallback(response.errorKind, fallbackPolicy) && i < providerOrder.length - 1;

    const safeFailureReason = sanitizePublicReason(
      response.message,
      response.errorKind === 'output_truncated'
        ? 'The AI model reached its output token limit before completing the structured response.'
        : response.errorKind === 'invalid_output'
          ? 'The AI model could not return a valid structured response.'
          : response.errorKind === 'rate_limited'
            ? 'Provider rate limit reached.'
            : response.errorKind === 'quota_exhausted'
              ? 'Provider daily quota exhausted.'
              : `${provider === 'cloudflare' ? 'Cloudflare Workers AI' : 'Groq'} is temporarily unavailable.`
    );

    attempts.push({
      provider,
      model: response.model,
      status: 'failed',
      errorKind: response.errorKind,
      errorCode: response.errorCode,
      httpStatus: response.statusCode,
      finishReason: response.finishReason ?? null,
      reason: safeFailureReason,
      durationMs: response.durationMs,
    });

    input.onTelemetry?.({
      requestId,
      provider,
      model: response.model,
      httpStatus: response.statusCode,
      errorCode: response.errorCode !== undefined && response.errorCode !== null ? String(response.errorCode) : null,
      errorKind: response.errorKind,
      durationMs: response.durationMs,
      finishReason: response.finishReason ?? null,
      inputTokens: response.inputTokensHint ?? null,
      outputTokens: response.outputTokensHint ?? null,
      inputTokensSource: response.inputTokensHint != null ? 'estimated' : 'none',
      outputTokensSource: response.outputTokensHint != null ? 'estimated' : 'none',
      quotaOutcome,
      quotaUnits,
      fallbackStatus: willAttemptFallback ? 'attempted' : 'skipped',
      cooldownReason: postFailureHealth.cooldownUntilIso ? postFailureHealth.lastErrorKind : null,
      cooldownUntilIso: postFailureHealth.cooldownUntilIso,
    });

    lastFailureKind = response.errorKind as typeof lastFailureKind;
    lastFailureReason = safeFailureReason;
    lastFailureStatus = response.statusCode;

    // Stage 2A.7C: Non-eligible errors MUST NOT switch to another external provider.
    if (!isEligibleForFallback(response.errorKind, fallbackPolicy)) {
      const isHardStop =
        response.errorKind === 'cancelled' ||
        response.errorKind === 'policy_restricted' ||
        response.errorKind === 'user_allowance_exhausted' ||
        response.errorKind === 'safety_refusal' ||
        response.errorKind === 'invalid_request' ||
        response.errorKind === 'accounting_failure' ||
        response.errorKind === 'duplicate_request';

      if (isHardStop) {
        if (userAllowanceReserved && input.releaseUserAllowance) {
          await input.releaseUserAllowance(userAllowanceHandle, {
            rateLimited: false,
            rateLimit: response.rateLimit,
          }).catch(() => {});
          userAllowanceReserved = false;
        }

        if (response.errorKind === 'cancelled') {
          return {
            outcome: 'cancelled',
            statusCode: 499,
            errorKind: 'cancelled',
            message: 'Request cancelled by user.',
            stopped: true,
            attempts,
          };
        }

        return {
          outcome: 'blocked',
          statusCode: response.statusCode,
          errorKind: response.errorKind,
          message: safeFailureReason,
          stopped: true,
          attempts,
        };
      }

      // Operational/output failures (timeout, network, 5xx, rate_limited, invalid_output,
      // output_truncated, auth_error, disabled, not_configured): stop provider loop WITHOUT
      // switching to Groq; auto mode falls back cleanly to local deterministic refinement.
      break;
    }
  }

  // Release reserved user allowance because NO external provider succeeded.
  // CRITICAL: Do NOT pass rateLimited:true into the shared DB slot — provider-specific
  // rate limits stay isolated inside per-provider healthTracker cooldowns so one
  // provider's 429 never blocks the other provider globally.
  if (userAllowanceReserved && input.releaseUserAllowance) {
    await input.releaseUserAllowance(userAllowanceHandle, {
      rateLimited: false,
    }).catch(() => {});
    userAllowanceReserved = false;
  }

  // Step 8: No external provider succeeded.
  // In AI-only mode, DO NOT substitute local refinement!
  if (input.preference === 'ai_only') {
    const isQuotaOrCapStop =
      lastFailureKind === 'quota_exhausted' ||
      lastFailureKind === 'internal_safety_cap_exhausted' ||
      lastFailureKind === 'rate_limited';
    return {
      outcome: isQuotaOrCapStop ? 'blocked' : 'error',
      statusCode: lastFailureStatus,
      errorKind: lastFailureKind,
      message:
        sanitizePublicReason(lastFailureReason, '') ||
        'No consented external AI provider is currently available. Local refinement was not applied because AI-assisted only mode is active.',
      stopped: isQuotaOrCapStop,
      attempts,
    };
  }

  // Auto mode final fallback: deterministic local refinement
  return buildLocalFallbackSuccess({
    prompt: input.prompt,
    targetProfileId: input.targetProfileId,
    strategyOverride: input.strategyOverride,
    fallbackUsed: true,
    fallbackReason: lastFailureReason
      ? `AI temporarily unavailable — improved locally (${sanitizePublicReason(lastFailureReason, 'temporary provider error')})`
      : 'AI temporarily unavailable — improved locally.',
    attempts,
    routingDecision: routing.decision,
    routingReason: routing.reason,
  });
}

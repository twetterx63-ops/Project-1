// Pure, injectable prompt-submission orchestrator.
// Enforces:
// - At most ONE external refinement call (no automatic retries, no provider switching).
// - At most ONE policy check per submission (reused across local fallback).
// - Strict Local-only privacy (zero backend assessment calls; browser-local rules only).
// - Immediate single-interaction local fallback in Auto mode on 429, provider errors, or network errors.
// - No silent local substitution in AI-only mode.
// - No fallback, notice, or stale mutation after user cancellation.

import { analyzePromptIntent } from './intentAnalyzer';
import { refinePromptLocally } from './localRefiner';
import { evaluateLocalPolicyCheck } from './localPolicyCheck';
import { detectScriptInfo } from './multilingual';
import { resolveProcessingPlan, type ProcessingPreference } from './processingMode';
import { validateRefinedPromptLocally } from './resultValidator';
import { evaluateRefinementRouting, type RefinementRoutingDecisionId } from './routingDecision';
import { buildRecommendedAiHint, selectRefinementStrategy } from './strategySelector';
import { getTargetAiProfile } from './targetProfiles';
import { computeTokenEstimateSummary } from './tokenEstimator';
import type {
  PolicySummarySnapshot,
  PromptIntelligenceResult,
  ProviderAttemptSummary,
  RefinementStrategyId,
  TargetAiProfileId,
} from './types';
import type { ProviderKey } from './policyRules';
import type { RefinementDepthId, TaskCategoryId } from '../../intelligence-knowledge/schemas';

export interface ExternalRefineResponsePayload {
  ok: boolean;
  status: number;
  stopped?: boolean;
  error?: string;
  improvedPrompt?: string;
  explanation?: string;
  keyChanges?: string[];
  refinementProvider?: string;
  refinementModel?: string;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  contradictory?: boolean;
  clarificationQuestions?: string[];
  inputTokens?: number | null;
  outputTokens?: number | null;
  inputTokensSource?: 'provider_reported' | 'estimated' | 'none';
  outputTokensSource?: 'provider_reported' | 'estimated' | 'none';
  estimatedQuotaUnits?: number | null;
  estimatedQuotaUnitLabel?: string;
  quotaSource?: 'estimated_from_tokens' | 'estimated_conservative' | 'none';
  detectedTasks?: TaskCategoryId[];
  refinementDepth?: RefinementDepthId;
  knowledgeBaseVersion?: string;
  detectionMethod?: 'deterministic_knowledge_heuristic' | 'user_override';
  attempts?: ProviderAttemptSummary[];
}

export interface SubmissionExecutionInput {
  promptText: string;
  preference: ProcessingPreference;
  externalAvailable: boolean;
  externalStateLabel: string;
  consentGrantedForScope: boolean;
  targetAi: TargetAiProfileId;
  strategyOverride: RefinementStrategyId | 'auto';
  policyCheckEnabled: boolean;
  signal: AbortSignal;
  nowIso?: string;
  idSeed?: string;
  executeExternalRefine: (params: {
    promptText: string;
    strategy: RefinementStrategyId;
    signal: AbortSignal;
  }) => Promise<ExternalRefineResponsePayload>;
  executeServerPolicyCheck: (params: {
    promptText: string;
    policyProvider: ProviderKey;
    signal: AbortSignal;
  }) => Promise<PolicySummarySnapshot | null>;
}

export type SubmissionExecutionOutcome =
  | {
      outcome: 'cancelled';
    }
  | {
      outcome: 'blocked';
      reason: string;
      blockReason: 'provider_unavailable' | 'consent_required';
      offerConsentPrompt: boolean;
      offerLocalAction: boolean;
    }
  | {
      outcome: 'result';
      result: PromptIntelligenceResult;
      rateLimited: boolean;
      shouldRefreshWorkspace: boolean;
    }
  | {
      outcome: 'notice';
      status: 'rate_limited' | 'error';
      text: string;
      offerLocalAction: boolean;
      rateLimited: boolean;
    };

function mapTargetToPolicyProvider(targetId: TargetAiProfileId): ProviderKey {
  if (targetId === 'anthropic') return 'anthropic';
  if (targetId === 'gemini') return 'gemini';
  return 'openai';
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError') {
    return true;
  }
  return false;
}

function sanitizeClientReason(raw: string | undefined, fallback: string): string {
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

function sanitizeAttempts(attempts?: ProviderAttemptSummary[]): ProviderAttemptSummary[] | undefined {
  if (!Array.isArray(attempts) || attempts.length === 0) return undefined;
  return attempts.map((a) => ({
    provider: a.provider,
    model: a.model,
    status: a.status,
    errorKind: a.errorKind,
    errorCode: a.errorCode,
    httpStatus: a.httpStatus,
    finishReason: a.finishReason ?? null,
    reasoningTokens: typeof a.reasoningTokens === 'number' ? a.reasoningTokens : null,
    reason: a.reason
      ? sanitizeClientReason(
          a.reason,
          a.errorKind === 'output_truncated'
            ? 'Reached output token limit before completing the response.'
            : a.errorKind === 'invalid_output'
              ? 'Could not return a valid structured response.'
              : 'Temporary provider error.'
        )
      : undefined,
    durationMs: a.durationMs,
  }));
}

function formatProvenanceEngineLabel(provider?: string, model?: string): string | undefined {
  if (!provider || provider === 'unknown') return undefined;
  const lowModel = (model ?? '').toLowerCase();
  if (provider === 'cloudflare') {
    if (lowModel.includes('gemma-4')) return 'Gemma 4 / Cloudflare';
    return model ? `${model} / Cloudflare` : 'Cloudflare';
  }
  if (provider === 'groq') {
    if (lowModel.includes('gpt-oss-120b')) return 'GPT-OSS 120B / Groq';
    if (lowModel.includes('gpt-oss-20b')) return 'GPT-OSS 20B / Groq';
    return model ? `${model} / Groq` : 'Groq';
  }
  if (provider === 'local') return 'Local';
  return model ? `${model} / ${provider}` : provider;
}

function buildLocalResultCard(params: {
  id: string;
  promptText: string;
  targetAi: TargetAiProfileId;
  strategyOverride: RefinementStrategyId | 'auto';
  policyCheck: PolicySummarySnapshot | null;
  provenanceReason?: string;
  fallbackUsed?: boolean;
  providerAttempts?: ProviderAttemptSummary[];
  routingDecision?: RefinementRoutingDecisionId;
  routingReason?: string;
  validationIssues?: string[];
  nowIso: string;
}): PromptIntelligenceResult {
  const local = refinePromptLocally(params.promptText, {
    strategyOverride: params.strategyOverride,
    targetProfileId: params.targetAi,
  });
  const targetProfile = getTargetAiProfile(params.targetAi);

  return {
    id: params.id,
    originalPrompt: params.promptText,
    improvedPrompt: local.improvedPrompt,
    provenance: 'local_refined',
    provenanceLabel: local.provenanceLabel,
    provenanceReason: params.provenanceReason,
    targetProfile,
    adaptedForTargetId: targetProfile.id,
    strategy: {
      strategy: local.strategy,
      reason: local.strategyReason,
      method: params.strategyOverride === 'auto' ? 'deterministic_heuristic' : 'user_override',
    },
    explanation: local.explanation,
    keyChanges: local.keyChanges,
    missingInformation: local.missingInformation,
    sensitiveDataWarnings: local.sensitiveDataWarnings,
    tokenEstimate: local.tokenEstimate,
    scriptInfo: local.scriptInfo,
    recommendedAi: buildRecommendedAiHint(params.targetAi, local.strategy, {
      primaryTask: local.detectedTasks?.[0],
      approxPromptTokens: local.tokenEstimate.refinedEstimatedTokens,
      hasTamil: local.scriptInfo.hasTamil,
    }),
    policyCheck: params.policyCheck,
    detectedTasks: local.detectedTasks,
    refinementDepth: local.refinementDepth,
    refinementDepthReason: local.refinementDepthReason,
    knowledgeBaseVersion: local.knowledgeBaseVersion,
    isNoChange: local.isNoChange,
    isContradictory: local.isContradictory,
    outcomeKind: local.outcomeKind,
    refinementProvider: 'local',
    refinementModel: 'deterministic-local',
    fallbackUsed: Boolean(params.fallbackUsed),
    fallbackReason: params.fallbackUsed ? params.provenanceReason : undefined,
    providerAttempts: params.providerAttempts,
    tokenTelemetry: {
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
    clarificationQuestions: local.clarificationQuestions,
    contextBreakdown: local.contextBreakdown,
    detectionMethod: local.detectionMethod,
    routingDecision: params.routingDecision,
    routingReason: params.routingReason,
    validationIssues: params.validationIssues,
    createdAtIso: params.nowIso,
  };
}

export async function executePromptSubmission(
  input: SubmissionExecutionInput
): Promise<SubmissionExecutionOutcome> {
  const promptText = input.promptText.trim();
  const nowIso = input.nowIso ?? new Date().toISOString();
  const idSeed = input.idSeed ?? String(Date.now());
  const policyProvider = mapTargetToPolicyProvider(input.targetAi);

  if (input.signal.aborted) {
    return { outcome: 'cancelled' };
  }

  // Stage 2A.6: Run deterministic local-first routing engine BEFORE any external AI call.
  // Zero AI calls are ever used just to classify or route a prompt.
  const preAnalysis = analyzePromptIntent(promptText, {
    strategyOverride: input.strategyOverride,
  });
  const routing = evaluateRefinementRouting(promptText, {
    strategyOverride: input.strategyOverride,
  });

  // Contradictions, missing essential context, or prompt-injection payloads ALWAYS stay local.
  if (
    (preAnalysis.contradictions?.length ?? 0) > 0 ||
    routing.signals.promptInjectionDetected
  ) {
    const policyCheck = input.policyCheckEnabled
      ? evaluateLocalPolicyCheck(promptText, policyProvider)
      : null;
    return {
      outcome: 'result',
      result: buildLocalResultCard({
        id: `local-${idSeed}`,
        promptText,
        targetAi: input.targetAi,
        strategyOverride: input.strategyOverride,
        policyCheck,
        provenanceReason: routing.signals.promptInjectionDetected
          ? 'Potential instruction-override phrasing detected — kept local and not sent to external AI.'
          : 'Contradictory instructions detected — stopped before calling external AI so no quota was used.',
        routingDecision: routing.decision,
        routingReason: routing.reason,
        nowIso,
      }),
      rateLimited: false,
      shouldRefreshWorkspace: false,
    };
  }

  // In unified Auto mode, handle NO_CHANGE_REQUIRED, LOCAL_REFINEMENT, and CLARIFICATION_REQUIRED
  // directly with Project 1 local intelligence — zero external AI quota consumed!
  if (input.preference === 'auto' && !routing.shouldCallExternalAi) {
    const policyCheck = input.policyCheckEnabled
      ? evaluateLocalPolicyCheck(promptText, policyProvider)
      : null;
    return {
      outcome: 'result',
      result: buildLocalResultCard({
        id: `local-${idSeed}`,
        promptText,
        targetAi: input.targetAi,
        strategyOverride: input.strategyOverride,
        policyCheck,
        routingDecision: routing.decision,
        routingReason: routing.reason,
        nowIso,
      }),
      rateLimited: false,
      shouldRefreshWorkspace: false,
    };
  }

  const plan = resolveProcessingPlan({
    preference: input.preference,
    externalAvailable: input.externalAvailable,
    externalStateLabel: input.externalStateLabel,
    consentGrantedForScope: input.consentGrantedForScope,
  });

  if (plan.mode === 'blocked') {
    return {
      outcome: 'blocked',
      reason: plan.reason,
      blockReason: plan.blockReason,
      offerConsentPrompt: plan.blockReason === 'consent_required',
      offerLocalAction: true,
    };
  }

  // Strict Local-only OR Auto local mode (no external AI attempted):
  // Policy check runs 100% locally in-browser — zero backend calls, zero DB records.
  if (plan.mode === 'local') {
    const policyCheck = input.policyCheckEnabled
      ? evaluateLocalPolicyCheck(promptText, policyProvider)
      : null;

    return {
      outcome: 'result',
      result: buildLocalResultCard({
        id: `local-${idSeed}`,
        promptText,
        targetAi: input.targetAi,
        strategyOverride: input.strategyOverride,
        policyCheck,
        provenanceReason: plan.autoFallbackToLocal ? plan.reason : undefined,
        routingDecision: routing.decision,
        routingReason: routing.reason,
        nowIso,
      }),
      rateLimited: false,
      shouldRefreshWorkspace: false,
    };
  }

  // plan.mode === 'ai'
  const selection = selectRefinementStrategy(promptText, input.strategyOverride);
  const targetProfile = getTargetAiProfile(input.targetAi);
  const scriptInfo = detectScriptInfo(promptText);

  // Start AT MOST ONE policy check for this entire submission.
  // Any subsequent local fallback strictly reuses this single promise's resolved value.
  let policyCheckSettled: PolicySummarySnapshot | null = null;
  const policyCheckPromise: Promise<PolicySummarySnapshot | null> = input.policyCheckEnabled
    ? input
        .executeServerPolicyCheck({
          promptText,
          policyProvider,
          signal: input.signal,
        })
        .catch(() => null)
        .then((res) => {
          policyCheckSettled = res;
          return res;
        })
    : Promise.resolve(null);

  const settlePolicyCheckSafely = async (): Promise<PolicySummarySnapshot | null> => {
    await policyCheckPromise;
    return policyCheckSettled;
  };

  let refinePayload: ExternalRefineResponsePayload;
  try {
    refinePayload = await input.executeExternalRefine({
      promptText,
      strategy: selection.strategy,
      signal: input.signal,
    });
  } catch (err) {
    if (isAbortError(err) || input.signal.aborted) {
      return { outcome: 'cancelled' };
    }
    const existingPolicyCheck = await settlePolicyCheckSafely();
    if (input.signal.aborted) {
      return { outcome: 'cancelled' };
    }
    if (input.preference === 'auto') {
      return {
        outcome: 'result',
        result: buildLocalResultCard({
          id: `local-${idSeed}`,
          promptText,
          targetAi: input.targetAi,
          strategyOverride: input.strategyOverride,
          policyCheck: existingPolicyCheck,
          provenanceReason:
            'External AI could not be reached — refined locally in your browser without retrying.',
          nowIso,
        }),
        rateLimited: false,
        shouldRefreshWorkspace: false,
      };
    }
    return {
      outcome: 'notice',
      status: 'error',
      text: 'Network issue while refining. Your prompt is preserved and this attempt was not counted. No local substitute was applied because AI only mode is active.',
      offerLocalAction: true,
      rateLimited: false,
    };
  }

  if (input.signal.aborted) {
    return { outcome: 'cancelled' };
  }

  const existingPolicyCheck = await settlePolicyCheckSafely();
  if (input.signal.aborted) {
    return { outcome: 'cancelled' };
  }

  const sanitizedAttempts = sanitizeAttempts(refinePayload.attempts);

  if (refinePayload.status === 429 || refinePayload.stopped) {
    if (input.preference === 'auto') {
      return {
        outcome: 'result',
        result: buildLocalResultCard({
          id: `local-${idSeed}`,
          promptText,
          targetAi: input.targetAi,
          strategyOverride: input.strategyOverride,
          policyCheck: existingPolicyCheck,
          provenanceReason:
            'Usage limit reached — stopped external request without switching models and refined locally instead.',
          fallbackUsed: true,
          providerAttempts: sanitizedAttempts,
          nowIso,
        }),
        rateLimited: true,
        shouldRefreshWorkspace: true,
      };
    }
    return {
      outcome: 'notice',
      status: 'rate_limited',
      text:
        sanitizeClientReason(refinePayload.error, '') ||
        'Usage limit reached. Requests stopped automatically without switching models. No local substitute was applied because AI only mode is active.',
      offerLocalAction: true,
      rateLimited: true,
    };
  }

  if (!refinePayload.ok) {
    if (input.preference === 'auto') {
      return {
        outcome: 'result',
        result: buildLocalResultCard({
          id: `local-${idSeed}`,
          promptText,
          targetAi: input.targetAi,
          strategyOverride: input.strategyOverride,
          policyCheck: existingPolicyCheck,
          provenanceReason:
            'External AI is temporarily unavailable — refined locally in your browser without retrying or switching providers.',
          fallbackUsed: true,
          providerAttempts: sanitizedAttempts,
          nowIso,
        }),
        rateLimited: false,
        shouldRefreshWorkspace: true,
      };
    }
    return {
      outcome: 'notice',
      status: 'error',
      text: `${sanitizeClientReason(refinePayload.error, 'Could not refine prompt right now.')} This attempt was not counted as a successful refinement. No local substitute was applied because AI only mode is active.`,
      offerLocalAction: true,
      rateLimited: false,
    };
  }

  const improved = refinePayload.improvedPrompt || '';
  const localAnalysis = preAnalysis;
  const tokenEstimate = computeTokenEstimateSummary(promptText, improved);
  const actualProvider = refinePayload.refinementProvider || 'unknown';
  const safeFallbackReason = refinePayload.fallbackReason
    ? sanitizeClientReason(
        refinePayload.fallbackReason,
        actualProvider === 'local'
          ? 'AI temporarily unavailable — improved locally.'
          : 'Primary provider unavailable — refined using backup provider.'
      )
    : undefined;

  // If the server itself fell back cleanly to local deterministic refinement
  if (actualProvider === 'local') {
    return {
      outcome: 'result',
      result: buildLocalResultCard({
        id: `local-${idSeed}`,
        promptText,
        targetAi: input.targetAi,
        strategyOverride: input.strategyOverride,
        policyCheck: existingPolicyCheck,
        provenanceReason:
          safeFallbackReason ||
          'AI temporarily unavailable — improved locally without retrying.',
        fallbackUsed: Boolean(refinePayload.fallbackUsed),
        providerAttempts: sanitizedAttempts,
        nowIso,
      }),
      rateLimited: false,
      shouldRefreshWorkspace: true,
    };
  }

  // Local pre-display validation (zero second AI call!)
  const validation = validateRefinedPromptLocally({
    originalPrompt: promptText,
    refinedPrompt: improved,
    source: 'ai',
  });
  const validationMessages = validation.issues.map((i) => i.message);

  if (validation.shouldFallbackToLocal && input.preference === 'auto') {
    return {
      outcome: 'result',
      result: buildLocalResultCard({
        id: `local-${idSeed}`,
        promptText,
        targetAi: input.targetAi,
        strategyOverride: input.strategyOverride,
        policyCheck: existingPolicyCheck,
        provenanceReason:
          'Local quality check caught an issue with the AI draft — used Project 1 local refinement instead.',
        fallbackUsed: true,
        providerAttempts: sanitizedAttempts,
        routingDecision: routing.decision,
        routingReason: routing.reason,
        validationIssues: validationMessages,
        nowIso,
      }),
      rateLimited: false,
      shouldRefreshWorkspace: true,
    };
  }

  return {
    outcome: 'result',
    result: {
      id: `ai-${idSeed}`,
      originalPrompt: promptText,
      improvedPrompt: improved,
      provenance: 'ai_refined',
      provenanceLabel: 'AI-generated refinement',
      refinementEngineLabel: formatProvenanceEngineLabel(
        actualProvider,
        refinePayload.refinementModel
      ),
      refinementProvider: actualProvider,
      refinementModel: refinePayload.refinementModel,
      fallbackUsed: Boolean(refinePayload.fallbackUsed),
      fallbackReason: safeFallbackReason,
      providerAttempts: sanitizedAttempts,
      tokenTelemetry: {
        originalPromptEstimatedTokens: tokenEstimate.originalEstimatedTokens,
        refinedPromptEstimatedTokens: tokenEstimate.refinedEstimatedTokens,
        providerInputTokens:
          typeof refinePayload.inputTokens === 'number' ? refinePayload.inputTokens : null,
        providerOutputTokens:
          typeof refinePayload.outputTokens === 'number' ? refinePayload.outputTokens : null,
        providerInputSource:
          refinePayload.inputTokensSource ??
          (typeof refinePayload.inputTokens === 'number' ? 'provider_reported' : 'none'),
        providerOutputSource:
          refinePayload.outputTokensSource ??
          (typeof refinePayload.outputTokens === 'number' ? 'provider_reported' : 'none'),
        estimatedQuotaUnits: refinePayload.estimatedQuotaUnits ?? null,
        estimatedQuotaUnitLabel: refinePayload.estimatedQuotaUnitLabel,
        quotaSource: refinePayload.quotaSource ?? 'none',
      },
      targetProfile,
      adaptedForTargetId: targetProfile.id,
      strategy: selection,
      explanation: refinePayload.explanation || '',
      keyChanges: Array.isArray(refinePayload.keyChanges) ? refinePayload.keyChanges : [],
      missingInformation: localAnalysis.contextAnalysis.helpfulOptional,
      tokenEstimate,
      scriptInfo,
      recommendedAi: buildRecommendedAiHint(input.targetAi, selection.strategy, {
        primaryTask: refinePayload.detectedTasks?.[0] ?? localAnalysis.primaryTask,
        approxPromptTokens: tokenEstimate.refinedEstimatedTokens,
        hasTamil: scriptInfo.hasTamil,
      }),
      policyCheck: existingPolicyCheck,
      detectedTasks: refinePayload.detectedTasks ?? [localAnalysis.primaryTask, ...localAnalysis.secondaryTasks],
      refinementDepth: refinePayload.refinementDepth ?? localAnalysis.refinementDepth,
      refinementDepthReason: localAnalysis.refinementDepthReason,
      knowledgeBaseVersion: refinePayload.knowledgeBaseVersion ?? localAnalysis.knowledgeBaseVersion,
      isNoChange: improved.trim() === promptText.trim(),
      isContradictory: Boolean(refinePayload.contradictory),
      outcomeKind: refinePayload.contradictory
        ? 'contradictory'
        : improved.trim() === promptText.trim()
          ? 'already_clear'
          : 'refined',
      clarificationQuestions: refinePayload.clarificationQuestions ?? localAnalysis.importantAmbiguities,
      contextBreakdown: localAnalysis.contextAnalysis,
      detectionMethod: refinePayload.detectionMethod ?? localAnalysis.detectionMethod,
      routingDecision: routing.decision,
      routingReason: routing.reason,
      validationIssues: validationMessages.length > 0 ? validationMessages : undefined,
      createdAtIso: nowIso,
    },
    rateLimited: false,
    shouldRefreshWorkspace: true,
  };
}

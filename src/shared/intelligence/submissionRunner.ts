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
import { buildRecommendedAiHint, selectRefinementStrategy } from './strategySelector';
import { getTargetAiProfile } from './targetProfiles';
import { computeTokenEstimateSummary } from './tokenEstimator';
import type {
  PolicySummarySnapshot,
  PromptIntelligenceResult,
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
  refinementModel?: string;
  detectedTasks?: TaskCategoryId[];
  refinementDepth?: RefinementDepthId;
  knowledgeBaseVersion?: string;
  detectionMethod?: 'deterministic_knowledge_heuristic' | 'user_override';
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

function buildLocalResultCard(params: {
  id: string;
  promptText: string;
  targetAi: TargetAiProfileId;
  strategyOverride: RefinementStrategyId | 'auto';
  policyCheck: PolicySummarySnapshot | null;
  provenanceReason?: string;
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
    clarificationQuestions: local.clarificationQuestions,
    contextBreakdown: local.contextBreakdown,
    detectionMethod: local.detectionMethod,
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
          nowIso,
        }),
        rateLimited: true,
        shouldRefreshWorkspace: false,
      };
    }
    return {
      outcome: 'notice',
      status: 'rate_limited',
      text:
        refinePayload.error ||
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
          nowIso,
        }),
        rateLimited: false,
        shouldRefreshWorkspace: false,
      };
    }
    return {
      outcome: 'notice',
      status: 'error',
      text: `${refinePayload.error || 'Could not refine prompt right now.'} This attempt was not counted as a successful refinement. No local substitute was applied because AI only mode is active.`,
      offerLocalAction: true,
      rateLimited: false,
    };
  }

  const improved = refinePayload.improvedPrompt || '';
  const localAnalysis = analyzePromptIntent(promptText, {
    strategyOverride: input.strategyOverride,
  });
  return {
    outcome: 'result',
    result: {
      id: `ai-${idSeed}`,
      originalPrompt: promptText,
      improvedPrompt: improved,
      provenance: 'ai_refined',
      provenanceLabel: 'AI-generated refinement',
      refinementEngineLabel: refinePayload.refinementModel
        ? `Groq (${refinePayload.refinementModel})`
        : 'Groq',
      targetProfile,
      adaptedForTargetId: targetProfile.id,
      strategy: selection,
      explanation: refinePayload.explanation || '',
      keyChanges: Array.isArray(refinePayload.keyChanges) ? refinePayload.keyChanges : [],
      missingInformation: localAnalysis.contextAnalysis.helpfulOptional,
      tokenEstimate: computeTokenEstimateSummary(promptText, improved),
      scriptInfo,
      recommendedAi: buildRecommendedAiHint(input.targetAi, selection.strategy, {
        primaryTask: refinePayload.detectedTasks?.[0] ?? localAnalysis.primaryTask,
        approxPromptTokens: computeTokenEstimateSummary(promptText, improved).refinedEstimatedTokens,
        hasTamil: scriptInfo.hasTamil,
      }),
      policyCheck: existingPolicyCheck,
      detectedTasks: refinePayload.detectedTasks ?? [localAnalysis.primaryTask, ...localAnalysis.secondaryTasks],
      refinementDepth: refinePayload.refinementDepth ?? localAnalysis.refinementDepth,
      refinementDepthReason: localAnalysis.refinementDepthReason,
      knowledgeBaseVersion: refinePayload.knowledgeBaseVersion ?? localAnalysis.knowledgeBaseVersion,
      isNoChange: improved.trim() === promptText.trim(),
      clarificationQuestions: localAnalysis.importantAmbiguities,
      contextBreakdown: localAnalysis.contextAnalysis,
      detectionMethod: refinePayload.detectionMethod ?? localAnalysis.detectionMethod,
      createdAtIso: nowIso,
    },
    rateLimited: false,
    shouldRefreshWorkspace: true,
  };
}

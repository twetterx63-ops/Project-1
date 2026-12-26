import { useState, useEffect, useRef } from 'react';
import {
  ArrowUp,
  Loader2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { PageId, ProviderId } from '../../types';
import { authFetch } from '../../lib/firebase';
import {
  buildRecommendedAiHint,
  computePromptFingerprint,
  computeTokenEstimateSummary,
  evaluateLocalPolicyCheck,
  executePromptSubmission,
  getTargetAiProfile,
  isConsentGrantValid,
  refinePromptLocally,
  shouldSubmitOnComposerKeyDown,
  type ConsentGrant,
  type ConsentScopeKey,
  type PolicySummarySnapshot,
  type ProcessingPreference,
  type PromptIntelligenceResult,
  type ProviderKey,
  type RefinementStrategyId,
  type TargetAiProfileId,
} from '../../shared/intelligence';
import {
  resolveProviderStatus,
  type RawManagedAiStatus,
} from '../../utils/providerStatus';
import {
  buildSafeEngagementPayload,
  type PrivacySafeEngagementEvent,
} from '../../shared/analytics/events';
import { SafeMarkdown } from '../../utils/safeMarkdown';
import { AuthViewStatus } from '../ui/FeatureStatus';
import { ErrorBanner } from '../ui/StateViews';
import { TargetAiSelect } from '../ui/TargetAiSelect';
import { RefinementResultCard } from '../intelligence/RefinementResultCard';

export interface ActiveProjectSummary {
  id: number;
  name: string;
  description: string;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  kind: 'message' | 'result' | 'notice';
  text: string;
  result?: PromptIntelligenceResult;
  originalPrompt?: string;
  offerLocalAction?: boolean;
  offerConsentPrompt?: boolean;
  status?: 'ok' | 'notice' | 'rate_limited' | 'error';
  createdAt: string;
}

interface HomePageProps {
  authStatus: AuthViewStatus;
  authError?: string;
  isAuthenticated: boolean;
  activeProject: ActiveProjectSummary | null;
  managedAi: RawManagedAiStatus | null;
  defaultTargetAi: TargetAiProfileId;
  processingPreference: ProcessingPreference;
  onChangeProcessingPreference: (next: ProcessingPreference) => void;
  consentGrant: ConsentGrant | null;
  currentConsentScope: ConsentScopeKey | null;
  onGrantConsent: () => void;
  onRevokeConsent: () => void;
  chatResetKey: number;
  onRefreshWorkspaceData: () => void;
  onOpenAuth: () => void;
  onRetryAuth?: () => void;
  onNavigate: (page: PageId) => void;
  onLaunchPromptIntelligence: (prompt: string, action?: string) => void;
  onSendToPolicyIntelligence: (prompt: string, provider: ProviderId) => void;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

const WELCOME_SHORTCUTS: { label: string; prompt: string }[] = [
  {
    label: 'Improve a prompt',
    prompt: 'Explain compound interest clearly to someone who is just starting to save money.',
  },
  {
    label: 'Draft an update',
    prompt: 'Draft a clear, concise update email summarizing weekly project progress and next steps.',
  },
  {
    label: 'Research a topic',
    prompt: 'Compare static site generators and server-rendered frameworks for a small personal website.',
  },
  {
    label: 'Work on code',
    prompt: 'Review a TypeScript API handler for input validation gaps, error handling, and edge cases.',
  },
];

function mapTargetToPolicyProvider(targetId: TargetAiProfileId): 'openai' | 'anthropic' | 'gemini' {
  if (targetId === 'anthropic') return 'anthropic';
  if (targetId === 'gemini') return 'gemini';
  return 'openai';
}

function mapStrategyToBackendAction(strategy: RefinementStrategyId): string {
  if (strategy === 'content') return 'improve';
  return strategy;
}

export function HomePage({
  authStatus,
  authError,
  isAuthenticated,
  managedAi,
  defaultTargetAi,
  processingPreference,
  onChangeProcessingPreference,
  consentGrant,
  currentConsentScope,
  onGrantConsent,
  onRevokeConsent,
  chatResetKey,
  onRefreshWorkspaceData,
  onRetryAuth,
  onSendToPolicyIntelligence,
  onNotify,
}: HomePageProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef(0);
  const inFlightPromptRef = useRef<string | null>(null);
  const pendingIdemRef = useRef<{ sig: string; key: string } | null>(null);
  const isComposingRef = useRef(false);

  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  // Zero-friction defaults: Auto target, Auto intelligence, Policy Check OFF
  const [targetAi, setTargetAi] = useState<TargetAiProfileId>(defaultTargetAi || 'auto');
  const [strategyOverride, setStrategyOverride] = useState<RefinementStrategyId | 'auto'>('auto');
  const [selectedStyle, setSelectedStyle] = useState('simple');
  const [policyCheckEnabled, setPolicyCheckEnabled] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);

  const isLive = isAuthenticated && authStatus === 'authenticated';
  const providerStatus = resolveProviderStatus({
    isLive,
    managedAi,
  });

  // Scope-bound consent stays valid across New Chat as long as account/provider/model/scope match
  const consentValid = isConsentGrantValid(consentGrant, currentConsentScope);

  // Sync default Target AI when changed in Settings
  useEffect(() => {
    setTargetAi(defaultTargetAi || 'auto');
  }, [defaultTargetAi]);

  // Reset conversation cleanly on New Chat — deliberately preserves valid unchanged consent!
  useEffect(() => {
    activeRequestIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightPromptRef.current = null;
    isComposingRef.current = false;
    setMessages([]);
    setDraft('');
    setPreferencesOpen(false);
    setPolicyCheckEnabled(false);
    setStrategyOverride('auto');
    setBusy(false);
  }, [chatResetKey]);

  // Auto-scroll when messages arrive
  useEffect(() => {
    if (messages.length > 0) {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, busy]);

  // Auto-size composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft]);

  // Optional server-side deterministic policy check — ONLY invoked in authorised external AI mode
  // when Policy Check is ON. Strict Local-only and local fallback modes run purely in-browser.
  const runServerPolicyCheck = async (params: {
    promptText: string;
    policyProvider: ProviderKey;
    signal: AbortSignal;
  }): Promise<PolicySummarySnapshot | null> => {
    const { promptText, policyProvider, signal } = params;
    if (signal.aborted) return null;
    const submittedFingerprint = computePromptFingerprint(promptText);

    try {
      const endpoint = isLive ? '/api/assessments' : '/api/assessments/preview';
      const fetchFn = isLive ? authFetch : fetch;
      const payload = isLive
        ? { provider: policyProvider, promptText, aiConsent: false }
        : { provider: policyProvider, promptText };

      const res = await fetchFn(endpoint, {
        method: 'POST',
        signal,
        headers: isLive ? undefined : { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (signal.aborted || !res.ok) return null;
      const body = (await res.json().catch(() => ({}))) as {
        assessment?: {
          provider: 'openai' | 'anthropic' | 'gemini';
          severity: 'Low' | 'Medium' | 'High' | 'Critical';
          riskScore: number;
          findingsCount: number;
          category: string;
          saferAlternative: string;
          engineMode: 'deterministic' | 'deterministic_plus_gemini';
          findings: {
            id: number;
            title: string;
            severity: 'Low' | 'Medium' | 'High' | 'Critical';
            explanation: string;
            recommendedAction: string;
          }[];
        };
        preview?: {
          provider: 'openai' | 'anthropic' | 'gemini';
          severity: 'Low' | 'Medium' | 'High' | 'Critical';
          riskScore: number;
          findingsCount: number;
          category: string;
          saferAlternative: string;
          engineMode: 'deterministic' | 'deterministic_plus_gemini';
          findings: {
            id: number;
            title: string;
            severity: 'Low' | 'Medium' | 'High' | 'Critical';
            explanation: string;
            recommendedAction: string;
          }[];
        };
      };
      if (signal.aborted) return null;
      const record = isLive ? body.assessment : body.preview;
      if (!record) return null;
      return {
        provider: record.provider,
        severity: record.severity,
        riskScore: record.riskScore,
        findingsCount: record.findingsCount,
        category: record.category,
        saferAlternative: record.saferAlternative || '',
        engineMode: record.engineMode,
        executionLocation: 'server',
        evaluatedPromptFingerprint: submittedFingerprint,
        findings: (record.findings ?? []).map((f) => ({
          id: String(f.id),
          title: f.title,
          severity: f.severity,
          explanation: f.explanation,
          recommendedAction: f.recommendedAction,
        })),
      };
    } catch {
      return null;
    }
  };

  // Manual local refinement (e.g. from AI-only notice button) — zero backend calls, zero quota used
  const handleRunLocalRefinement = (
    rawText: string,
    options?: { skipUserBubble?: boolean; provenanceReason?: string }
  ) => {
    const promptText = rawText.trim();
    if (!promptText || busy) return;

    const now = new Date().toISOString();
    const policyProvider = mapTargetToPolicyProvider(targetAi);
    if (!options?.skipUserBubble) {
      setDraft('');
      setMessages((prev) => [
        ...prev,
        {
          id: `u-${Date.now()}`,
          role: 'user',
          kind: 'message',
          text: promptText,
          createdAt: now,
        },
      ]);
    }

    const local = refinePromptLocally(promptText, {
      strategyOverride,
      targetProfileId: targetAi,
    });
    const policyCheck = policyCheckEnabled
      ? evaluateLocalPolicyCheck(promptText, policyProvider)
      : null;
    const targetProfile = getTargetAiProfile(targetAi);

    const cardResult: PromptIntelligenceResult = {
      id: `local-${Date.now()}`,
      originalPrompt: promptText,
      improvedPrompt: local.improvedPrompt,
      provenance: 'local_refined',
      provenanceLabel: local.provenanceLabel,
      provenanceReason: options?.provenanceReason,
      targetProfile,
      adaptedForTargetId: targetProfile.id,
      strategy: {
        strategy: local.strategy,
        reason: local.strategyReason,
        method: strategyOverride === 'auto' ? 'deterministic_heuristic' : 'user_override',
      },
      explanation: local.explanation,
      keyChanges: local.keyChanges,
      missingInformation: local.missingInformation,
      sensitiveDataWarnings: local.sensitiveDataWarnings,
      tokenEstimate: local.tokenEstimate,
      scriptInfo: local.scriptInfo,
      recommendedAi: buildRecommendedAiHint(targetAi, local.strategy, {
        primaryTask: local.detectedTasks?.[0],
        approxPromptTokens: local.tokenEstimate.refinedEstimatedTokens,
        hasTamil: local.scriptInfo.hasTamil,
      }),
      policyCheck,
      detectedTasks: local.detectedTasks,
      refinementDepth: local.refinementDepth,
      refinementDepthReason: local.refinementDepthReason,
      knowledgeBaseVersion: local.knowledgeBaseVersion,
      isNoChange: local.isNoChange,
      clarificationQuestions: local.clarificationQuestions,
      contextBreakdown: local.contextBreakdown,
      detectionMethod: local.detectionMethod,
      createdAtIso: now,
    };

    setMessages((prev) => [
      ...prev,
      {
        id: `a-${Date.now() + 1}`,
        role: 'assistant',
        kind: 'result',
        text: local.improvedPrompt,
        result: cardResult,
        originalPrompt: promptText,
        status: 'ok',
        createdAt: now,
      },
    ]);
  };

  // Explicit cancellation — prevents fallback, duplicate notices, or stale state mutations
  const handleCancel = () => {
    activeRequestIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    const promptToRestore = inFlightPromptRef.current;
    inFlightPromptRef.current = null;
    setBusy(false);
    if (promptToRestore) {
      setDraft((curr) => (curr.trim() ? curr : promptToRestore));
    }
  };

  // Single-submission planner honoring Auto / Local only / AI only + scope-bound consent +
  // guaranteed at most one policy check and one external AI call (no retries, no switching).
  const handleSubmit = async () => {
    const promptText = draft.trim();
    if (!promptText || busy) return;

    const reqId = ++activeRequestIdRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    inFlightPromptRef.current = promptText;
    const now = new Date().toISOString();

    const willAttemptExternal =
      processingPreference !== 'local_only' &&
      providerStatus.canCallExternal &&
      consentValid;
    const isBlockedAiOnly =
      processingPreference === 'ai_only' &&
      (!providerStatus.canCallExternal || !consentValid);

    if (!isBlockedAiOnly) {
      setDraft('');
    }
    setMessages((prev) => [
      ...prev,
      {
        id: `u-${Date.now()}`,
        role: 'user',
        kind: 'message',
        text: promptText,
        createdAt: now,
      },
    ]);

    if (willAttemptExternal) {
      setBusy(true);
    }

    try {
      const targetProfile = getTargetAiProfile(targetAi);
      const outcome = await executePromptSubmission({
        promptText,
        preference: processingPreference,
        externalAvailable: providerStatus.canCallExternal,
        externalStateLabel: providerStatus.state,
        consentGrantedForScope: consentValid,
        targetAi,
        strategyOverride,
        policyCheckEnabled,
        signal: controller.signal,
        nowIso: now,
        executeExternalRefine: async ({ strategy, signal }) => {
          const cfAllowed =
            consentValid && (currentConsentScope?.authorizedProviders?.includes('cloudflare') ?? false);
          const groqAllowed =
            consentValid && (currentConsentScope?.authorizedProviders?.includes('groq') ?? false);
          const reqSig = JSON.stringify([
            promptText,
            targetProfile.backendTargetProvider,
            targetProfile.backendTargetModel,
            mapStrategyToBackendAction(strategy),
            selectedStyle,
            processingPreference,
          ]);
          const stableKey =
            pendingIdemRef.current && pendingIdemRef.current.sig === reqSig
              ? pendingIdemRef.current.key
              : `improve-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
          pendingIdemRef.current = { sig: reqSig, key: stableKey };
          const refineRes = await authFetch('/api/prompt-studio/refine', {
            method: 'POST',
            signal,
            body: JSON.stringify({
              mode: 'managed',
              prompt: promptText,
              refinementProvider: cfAllowed ? 'cloudflare' : groqAllowed ? 'groq' : 'auto',
              refinementModel: providerStatus.resolvedModel || 'auto',
              targetMode: 'profile',
              targetProvider: targetProfile.backendTargetProvider,
              targetModel: targetProfile.backendTargetModel,
              action: mapStrategyToBackendAction(strategy),
              style: selectedStyle,
              preference: processingPreference,
              aiConsent: consentValid,
              consentProviders: {
                cloudflare: cfAllowed,
                groq: groqAllowed,
              },
              idempotencyKey: stableKey,
            }),
          });
          if (refineRes.ok) {
            pendingIdemRef.current = null;
          }
          const body = (await refineRes.json().catch(() => ({}))) as {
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
            detectedTasks?: import('../../intelligence-knowledge/schemas').TaskCategoryId[];
            refinementDepth?: import('../../intelligence-knowledge/schemas').RefinementDepthId;
            knowledgeBaseVersion?: string;
            detectionMethod?: 'deterministic_knowledge_heuristic' | 'user_override';
            attempts?: import('../../shared/intelligence/types').ProviderAttemptSummary[];
            error?: string;
            stopped?: boolean;
          };
          return {
            ok: refineRes.ok,
            status: refineRes.status,
            ...body,
          };
        },
        executeServerPolicyCheck: runServerPolicyCheck,
      });

      // Stale request or user cancelled / started New Chat — drop silently
      if (reqId !== activeRequestIdRef.current || controller.signal.aborted || outcome.outcome === 'cancelled') {
        return;
      }

      if (outcome.outcome === 'blocked') {
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now() + 1}`,
            role: 'assistant',
            kind: 'notice',
            text: outcome.reason,
            originalPrompt: promptText,
            offerConsentPrompt: outcome.offerConsentPrompt,
            offerLocalAction: outcome.offerLocalAction,
            status: 'notice',
            createdAt: new Date().toISOString(),
          },
        ]);
        return;
      }

      if (outcome.outcome === 'notice') {
        setDraft(promptText);
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now() + 1}`,
            role: 'assistant',
            kind: 'notice',
            text: outcome.text,
            originalPrompt: promptText,
            offerLocalAction: outcome.offerLocalAction,
            status: outcome.status,
            createdAt: new Date().toISOString(),
          },
        ]);
        onRefreshWorkspaceData();
        return;
      }

      // outcome.outcome === 'result' (unified experience for local or AI-assisted results)
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now() + 1}`,
          role: 'assistant',
          kind: 'result',
          text: outcome.result.improvedPrompt,
          result: outcome.result,
          originalPrompt: promptText,
          status: 'ok',
          createdAt: new Date().toISOString(),
        },
      ]);
      if (isAuthenticated) {
        void authFetch('/api/analytics/event', {
          method: 'POST',
          body: JSON.stringify(
            buildSafeEngagementPayload({
              event: 'refinement_completed',
              routingDecision: outcome.result.routingDecision,
              executionMode:
                outcome.result.provenance === 'ai_refined' ? 'external_ai' : 'local',
              language: outcome.result.scriptInfo?.script,
            })
          ),
        }).catch(() => {});
      }
      if (outcome.shouldRefreshWorkspace) {
        onRefreshWorkspaceData();
      }
    } finally {
      if (reqId === activeRequestIdRef.current) {
        abortRef.current = null;
        inFlightPromptRef.current = null;
        setBusy(false);
      }
    }
  };

  const trackEngagement = (payload: PrivacySafeEngagementEvent) => {
    if (!isAuthenticated) return;
    void authFetch('/api/analytics/event', {
      method: 'POST',
      body: JSON.stringify(buildSafeEngagementPayload(payload)),
    }).catch(() => {});
  };

  const handleEditResultPrompt = (resultId: string, nextPrompt: string) => {
    setMessages((prev) =>
      prev.map((turn) => {
        if (!turn.result || turn.result.id !== resultId) return turn;
        return {
          ...turn,
          text: nextPrompt,
          result: {
            ...turn.result,
            improvedPrompt: nextPrompt,
            tokenEstimate: computeTokenEstimateSummary(turn.result.originalPrompt, nextPrompt),
          },
        };
      })
    );
    trackEngagement({ event: 'edit' });
    onNotify('Updated', 'Refined prompt and estimated tokens updated.', 'info');
  };

  const handleChangeResultTarget = (resultId: string, nextTarget: TargetAiProfileId) => {
    setMessages((prev) =>
      prev.map((turn) => {
        if (!turn.result || turn.result.id !== resultId) return turn;
        const nextProfile = getTargetAiProfile(nextTarget);
        const adaptedId = turn.result.adaptedForTargetId ?? turn.result.targetProfile.id;
        const changedAfterAdaptation = adaptedId !== nextTarget;
        return {
          ...turn,
          result: {
            ...turn.result,
            targetProfile: nextProfile,
            targetChangedNotice: changedAfterAdaptation
              ? `Destination label updated to ${nextProfile.label}. The prompt text above has not been re-adapted for ${nextProfile.label}.`
              : undefined,
            recommendedAi: changedAfterAdaptation
              ? {
                  targetId: nextProfile.id,
                  label: nextProfile.label,
                  reason: `Selected destination changed to ${nextProfile.label} (no API call made; prompt text unchanged).`,
                  websiteUrl: nextProfile.websiteUrl,
                  isHeuristic: false,
                }
              : buildRecommendedAiHint(nextTarget, turn.result.strategy.strategy, {
                  primaryTask: turn.result.detectedTasks?.[0],
                  approxPromptTokens: turn.result.tokenEstimate.refinedEstimatedTokens,
                  hasTamil: turn.result.scriptInfo?.hasTamil,
                }),
          },
        };
      })
    );
    onNotify(
      'Destination label updated',
      `Set to ${getTargetAiProfile(nextTarget).label} — prompt text was not re-adapted.`,
      'info'
    );
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      shouldSubmitOnComposerKeyDown({
        key: e.key,
        shiftKey: e.shiftKey,
        isComposing: isComposingRef.current,
        nativeIsComposing: e.nativeEvent.isComposing,
        keyCode: e.keyCode,
      })
    ) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const isEmpty = messages.length === 0;
  const activeScopeModel = currentConsentScope?.model || 'auto';

  const composerElement = (
    <div className="w-full max-w-[960px] mx-auto space-y-2.5">
      {/* Optional simplified Preferences panel — unified customer experience */}
      {preferencesOpen && (
        <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-4 space-y-3 text-[13px]">
          <div className="flex items-center justify-between">
            <p className="font-medium text-[#E8ECF3]">Preferences</p>
            <button
              type="button"
              onClick={() => setPreferencesOpen(false)}
              className="text-[#8690A2] hover:text-[#E8ECF3] p-1 rounded-md"
              aria-label="Close preferences"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2 text-[#A9B1C0]">
              <span>Destination AI</span>
              <TargetAiSelect
                value={targetAi}
                onChange={(next) => setTargetAi(next)}
                disabled={busy}
              />
            </div>
            <p className="text-[12px] text-[#8690A2]">
              Project 1 automatically selects the most efficient refinement method for each prompt.
            </p>
          </div>

          <label className="flex items-start gap-2.5 pt-2 border-t border-[#2E3440] text-[12.5px] text-[#A9B1C0] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={processingPreference === 'local_only'}
              onChange={(e) =>
                onChangeProcessingPreference(e.target.checked ? 'local_only' : 'auto')
              }
              className="mt-0.5 h-4 w-4 rounded border-[#353B46] bg-[#101217] accent-[#5687ED]"
            />
            <span className="leading-relaxed">
              <strong className="text-[#E8ECF3] font-medium">Keep prompts local only</strong> —
              disable all external AI processing and refine strictly inside your browser.
            </span>
          </label>

          {processingPreference !== 'local_only' && providerStatus.canCallExternal && (
            <label className="flex items-start gap-2.5 pt-2 border-t border-[#2E3440] text-[12.5px] text-[#A9B1C0] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={consentValid}
                onChange={(e) => (e.target.checked ? onGrantConsent() : onRevokeConsent())}
                className="mt-0.5 h-4 w-4 rounded border-[#353B46] bg-[#101217] accent-[#5687ED]"
              />
              <span className="leading-relaxed">
                When a complex prompt benefits from external AI refinement, allow sending it to our
                configured providers (
                <strong className="text-[#E8ECF3] font-medium">
                  {providerStatus.authorizedProviders
                    .map((p) => (p === 'cloudflare' ? 'Cloudflare Workers AI' : 'Groq'))
                    .join(' and ')}
                </strong>
                ). Simple prompts stay local. Session-only, excludes unrelated history, and can be
                revoked anytime.
              </span>
            </label>
          )}
        </div>
      )}

      {/* Minimal clean composer */}
      <div className="rounded-2xl border border-[#353B46] bg-[#20242D] focus-within:border-[#5687ED] transition-colors shadow-lg shadow-black/20">
        <label htmlFor="chat-composer-input" className="sr-only">
          Describe what you want to accomplish
        </label>
        <textarea
          ref={textareaRef}
          id="chat-composer-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={() => {
            isComposingRef.current = false;
          }}
          rows={isEmpty ? 3 : 2}
          disabled={busy}
          placeholder="Describe what you want to accomplish..."
          className="w-full resize-none bg-transparent px-4 pt-4 pb-2 text-[15px] text-[#E8ECF3] placeholder:text-[#8690A2] focus:outline-none disabled:opacity-60 leading-relaxed max-h-[200px]"
        />

        <div className="flex items-center justify-between gap-2 px-3 pb-3 pt-1">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              role="switch"
              aria-checked={policyCheckEnabled}
              onClick={() => setPolicyCheckEnabled((v) => !v)}
              title="Optional safety & policy check (runs locally in your browser in Local only mode)"
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[12.5px] font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED] ${
                policyCheckEnabled
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35'
                  : 'text-[#8690A2] hover:bg-[#282D38] hover:text-[#E8ECF3]'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Policy Check</span>
            </button>

            <button
              type="button"
              onClick={() => setPreferencesOpen((v) => !v)}
              aria-expanded={preferencesOpen}
              aria-label="Preferences"
              title="Optional prompt preferences"
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[12.5px] font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED] ${
                preferencesOpen
                  ? 'bg-[#2E3442] text-[#5687ED]'
                  : 'text-[#8690A2] hover:bg-[#282D38] hover:text-[#E8ECF3]'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Options</span>
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {busy ? (
              <button
                type="button"
                onClick={handleCancel}
                className="inline-flex items-center justify-center h-9 px-3.5 rounded-lg border border-[#353B46] bg-[#171A21] text-[12.5px] font-medium text-[#E8ECF3] hover:bg-[#282D38]"
              >
                Cancel
              </button>
            ) : (
              <button
                type="button"
                disabled={!draft.trim()}
                onClick={() => void handleSubmit()}
                aria-label="Improve prompt"
                title="Improve prompt (Enter · Shift+Enter for new line)"
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] disabled:bg-[#282D38] disabled:text-[#8690A2] disabled:opacity-75 text-[13px] font-medium text-white transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED]"
              >
                <span>Improve</span>
                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Transparent informed consent line when external AI is available */}
      {processingPreference !== 'local_only' && providerStatus.canCallExternal && !preferencesOpen && (
        <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[12px] text-[#8690A2]">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={consentValid}
              onChange={(e) => (e.target.checked ? onGrantConsent() : onRevokeConsent())}
              className="h-3.5 w-3.5 rounded border-[#353B46] bg-[#20242D] accent-[#5687ED]"
            />
            <span>Allow external AI for complex prompts when needed</span>
          </label>
          <span className="text-[11px] text-[#6E7789]">
            Simple prompts stay local · session-only · revocable anytime
          </span>
          {consentValid && (
            <button
              type="button"
              onClick={onRevokeConsent}
              className="text-[#5687ED] hover:underline underline-offset-2"
            >
              Revoke
            </button>
          )}
        </div>
      )}

      {/* Concise local-first reassurance when AI-assisted refinements are unavailable or exhausted */}
      {processingPreference !== 'local_only' &&
        !providerStatus.canCallExternal &&
        providerStatus.statusKind !== 'checking' && (
          <div className="max-w-xl mx-auto text-center text-[12px] text-[#8690A2] space-y-1">
            <p>
              {providerStatus.statusKind === 'internal_monthly_exhausted'
                ? 'AI-assisted refinements are exhausted for this period. Local refinement remains available.'
                : providerStatus.statusKind === 'global_daily_exhausted'
                  ? 'AI-assisted refinements have reached today’s limit. Local refinement remains available.'
                  : 'AI-assisted refinements are currently unavailable. Local refinement remains available.'}
            </p>
            <details className="text-[11px] text-[#6E7789]">
              <summary className="cursor-pointer hover:text-[#A9B1C0] select-none inline-block">
                Details and reset timing
              </summary>
              <div className="mt-1.5 px-3 py-2 rounded-lg border border-[#2B313C] bg-[#171A21] text-left space-y-1 text-[#A9B1C0]">
                <p>
                  <span className="text-[#8690A2]">Status:</span> {providerStatus.label}
                </p>
                <p>{providerStatus.detail}</p>
                {providerStatus.nextRefreshAtIso && (
                  <p>
                    <span className="text-[#8690A2]">Next check / reset:</span>{' '}
                    {new Date(providerStatus.nextRefreshAtIso).toUTCString()}
                  </p>
                )}
              </div>
            </details>
          </div>
        )}
    </div>
  );

  return (
    <div className="flex flex-col min-h-[calc(100vh-5.5rem)] w-full">
      {authStatus === 'error' && (
        <div className="max-w-[960px] w-full mx-auto pb-4">
          <ErrorBanner
            title="Account check failed"
            message={authError || 'Could not verify your session. Retry to access saved features.'}
            onRetry={onRetryAuth}
            retryLabel="Retry"
          />
        </div>
      )}

      {isEmpty ? (
        <div className="flex-1 flex flex-col items-center justify-center py-8 sm:py-12">
          <div className="w-full max-w-[960px] mx-auto space-y-6">
            <div className="text-center space-y-2 max-w-2xl mx-auto">
              <h1 className="text-[28px] sm:text-[32px] font-semibold tracking-tight text-[#E8ECF3] [text-wrap:balance]">
                What are we working on today?
              </h1>
              <p className="text-[15px] text-[#A9B1C0]">
                Better prompts. Smarter AI. More effective work.
              </p>
            </div>

            {composerElement}

            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {WELCOME_SHORTCUTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => {
                    setDraft(item.prompt);
                    textareaRef.current?.focus();
                  }}
                  className="px-3.5 py-2 rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#20242D] hover:border-[#474F5E] text-[13px] font-medium text-[#A9B1C0] hover:text-[#E8ECF3] transition-colors whitespace-nowrap"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="flex-1 w-full max-w-[960px] mx-auto py-4 space-y-6 pb-8">
            {messages.map((turn) =>
              turn.role === 'user' ? (
                <div key={turn.id} className="flex justify-end">
                  <div className="max-w-[85%] lg:max-w-[75ch] rounded-2xl bg-[#282D38] px-4 py-3 text-[15px] text-[#E8ECF3] whitespace-pre-wrap leading-relaxed">
                    {turn.text}
                  </div>
                </div>
              ) : (
                <div key={turn.id} className="flex items-start gap-3">
                  <div className="h-8 w-8 rounded-lg border border-[#353B46] bg-[#20242D] flex items-center justify-center shrink-0 mt-0.5">
                    {turn.result?.provenance === 'local_refined' ? (
                      <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Sparkles className="h-4 w-4 text-[#5687ED]" aria-hidden="true" />
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    {turn.kind === 'result' && turn.result ? (
                      <RefinementResultCard
                        result={turn.result}
                        onCopySuccess={() => {
                          trackEngagement({ event: 'copy' });
                          onNotify('Copied', 'Refined prompt copied.', 'info');
                        }}
                        onCopyError={() =>
                          onNotify(
                            'Clipboard blocked',
                            'Use the manual copy box to copy your prompt.',
                            'warning'
                          )
                        }
                        onEditSave={handleEditResultPrompt}
                        onCompareToggle={(isOpen) => {
                          if (isOpen) trackEngagement({ event: 'compare' });
                        }}
                        onChangeTargetAi={handleChangeResultTarget}
                        onOpenPolicyWorkspace={(orig, prov) =>
                          onSendToPolicyIntelligence(orig, prov)
                        }
                      />
                    ) : (
                      <div
                        className={`rounded-xl border px-4 py-3.5 space-y-3 ${
                          turn.status === 'rate_limited' || turn.status === 'error'
                            ? 'border-amber-500/40 bg-amber-950/20'
                            : 'border-[#353B46] bg-[#20242D]'
                        }`}
                      >
                        <SafeMarkdown content={turn.text} />
                        {turn.originalPrompt && (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {turn.offerLocalAction && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleRunLocalRefinement(turn.originalPrompt!, {
                                    skipUserBubble: true,
                                    provenanceReason: 'Manually refined locally (no AI model called).',
                                  })
                                }
                                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-emerald-500/40 bg-emerald-950/25 hover:bg-emerald-900/35 text-[12.5px] font-medium text-emerald-200 transition-colors"
                              >
                                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Refine locally (no AI call)</span>
                              </button>
                            )}
                            {turn.offerConsentPrompt && providerStatus.canCallExternal && (
                              <button
                                type="button"
                                onClick={() => {
                                  onGrantConsent();
                                  onNotify(
                                    'AI processing allowed',
                                    'Press Enter or click Improve to run AI refinement.',
                                    'info'
                                  );
                                }}
                                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-[#5687ED]/40 bg-[#5687ED]/10 hover:bg-[#5687ED]/20 text-[12.5px] font-medium text-[#8FB2F6] transition-colors"
                              >
                                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Allow AI processing</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )
            )}

            {busy && (
              <div className="flex items-center gap-3 text-[13.5px] text-[#A9B1C0]">
                <div className="h-8 w-8 rounded-lg border border-[#353B46] bg-[#20242D] flex items-center justify-center shrink-0">
                  <Loader2 className="h-4 w-4 text-[#5687ED] animate-spin" aria-hidden="true" />
                </div>
                <span>Improving your prompt...</span>
              </div>
            )}
            <div ref={threadEndRef} />
          </div>

          <div className="sticky bottom-0 pt-3 pb-2 bg-gradient-to-t from-[#101217] via-[#101217] to-transparent">
            {composerElement}
          </div>
        </>
      )}
    </div>
  );
}

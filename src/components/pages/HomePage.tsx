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
  getTargetAiProfile,
  refinePromptLocally,
  selectRefinementStrategy,
  type PolicySummarySnapshot,
  type PromptIntelligenceResult,
  type RefinementStrategyId,
  type TargetAiProfileId,
} from '../../shared/intelligence';
import {
  resolveProviderStatus,
  type RawManagedAiStatus,
} from '../../utils/providerStatus';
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
  sessionRateLimited: boolean;
  onSessionRateLimited: () => void;
  defaultTargetAi: TargetAiProfileId;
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

const STRATEGY_OVERRIDES: { id: RefinementStrategyId | 'auto'; label: string }[] = [
  { id: 'auto', label: 'Auto (recommended)' },
  { id: 'improve', label: 'Improve clarity' },
  { id: 'structured', label: 'Structure task' },
  { id: 'concise', label: 'Make concise' },
  { id: 'detailed', label: 'Add detail' },
  { id: 'reasoning', label: 'Reasoning' },
  { id: 'coding', label: 'Coding' },
  { id: 'research', label: 'Research' },
];

const STYLE_OVERRIDES: { id: string; label: string }[] = [
  { id: 'simple', label: 'Simple' },
  { id: 'professional', label: 'Professional' },
  { id: 'technical', label: 'Technical' },
  { id: 'detailed', label: 'Detailed' },
  { id: 'structured', label: 'Structured' },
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
  sessionRateLimited,
  onSessionRateLimited,
  defaultTargetAi,
  chatResetKey,
  onRefreshWorkspaceData,
  onRetryAuth,
  onSendToPolicyIntelligence,
  onNotify,
}: HomePageProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  // Zero-friction defaults: Auto target, Auto intelligence, Policy Check OFF
  const [targetAi, setTargetAi] = useState<TargetAiProfileId>(defaultTargetAi || 'auto');
  const [strategyOverride, setStrategyOverride] = useState<RefinementStrategyId | 'auto'>('auto');
  const [selectedStyle, setSelectedStyle] = useState('simple');
  const [policyCheckEnabled, setPolicyCheckEnabled] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);

  // Explicit, revocable consent — NEVER preselected
  const [consentChecked, setConsentChecked] = useState(false);
  const prevProviderRef = useRef<string>('');

  const isLive = isAuthenticated && authStatus === 'authenticated';
  const providerStatus = resolveProviderStatus({
    isLive,
    managedAi,
    sessionRateLimited,
  });

  // Sync default Target AI when changed in Settings
  useEffect(() => {
    setTargetAi(defaultTargetAi || 'auto');
  }, [defaultTargetAi]);

  // Reset conversation & consent cleanly on New Chat
  useEffect(() => {
    abortRef.current?.abort();
    setMessages([]);
    setDraft('');
    setPreferencesOpen(false);
    setPolicyCheckEnabled(false);
    setStrategyOverride('auto');
    setConsentChecked(false);
    setBusy(false);
  }, [chatResetKey]);

  // Revoke consent if signed out or provider/model changes
  useEffect(() => {
    if (!isLive) {
      setConsentChecked(false);
    }
    const providerKey = providerStatus.resolvedModel || providerStatus.state;
    if (prevProviderRef.current && prevProviderRef.current !== providerKey && consentChecked) {
      setConsentChecked(false);
    }
    prevProviderRef.current = providerKey;
  }, [isLive, providerStatus.resolvedModel, providerStatus.state, consentChecked]);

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

  // Optional deterministic policy check — ONLY invoked when toggle is ON
  const runOptionalPolicyCheck = async (
    promptText: string,
    targetId: TargetAiProfileId
  ): Promise<PolicySummarySnapshot | null> => {
    if (!policyCheckEnabled) return null;
    const policyProvider = mapTargetToPolicyProvider(targetId);
    const submittedFingerprint = computePromptFingerprint(promptText);

    try {
      const endpoint = isLive ? '/api/assessments' : '/api/assessments/preview';
      const fetchFn = isLive ? authFetch : fetch;
      const payload = isLive
        ? { provider: policyProvider, promptText, aiConsent: false }
        : { provider: policyProvider, promptText };

      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: isLive ? undefined : { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return null;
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

  // Integrated Local Refinement — zero external AI calls, zero quota
  const handleRunLocalRefinement = async (rawText: string, skipUserBubble = false) => {
    const promptText = rawText.trim();
    if (!promptText || busy) return;

    const now = new Date().toISOString();
    setBusy(true);
    if (!skipUserBubble) {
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
    const policyCheck = await runOptionalPolicyCheck(promptText, targetAi);
    const targetProfile = getTargetAiProfile(targetAi);

    const cardResult: PromptIntelligenceResult = {
      id: `local-${Date.now()}`,
      originalPrompt: promptText,
      improvedPrompt: local.improvedPrompt,
      provenance: 'local_refined',
      provenanceLabel: local.provenanceLabel,
      targetProfile,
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
      recommendedAi: buildRecommendedAiHint(targetAi, local.strategy),
      policyCheck,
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
    setBusy(false);
  };

  // Default submit handler: AI refinement (with explicit consent) OR graceful local choice
  const handleSubmit = async () => {
    const promptText = draft.trim();
    if (!promptText || busy) return;

    // If external AI cannot be called right now, run honest local refinement option
    // without silently pretending it was AI output.
    if (!providerStatus.canCallExternal) {
      setMessages((prev) => [
        ...prev,
        {
          id: `u-${Date.now()}`,
          role: 'user',
          kind: 'message',
          text: promptText,
          createdAt: new Date().toISOString(),
        },
        {
          id: `a-${Date.now() + 1}`,
          role: 'assistant',
          kind: 'notice',
          text: `External AI refinement isn't available right now (${providerStatus.state}). Your prompt is preserved below — you can refine it locally with zero external calls.`,
          originalPrompt: promptText,
          offerLocalAction: true,
          status: providerStatus.state === 'Limit reached' ? 'rate_limited' : 'notice',
          createdAt: new Date().toISOString(),
        },
      ]);
      return;
    }

    // Require explicit, revocable permission before sending prompt externally
    if (!consentChecked) {
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          kind: 'notice',
          text: 'Before sending this prompt to the AI refinement service, allow external processing below — or refine it locally with no AI model called.',
          originalPrompt: promptText,
          offerConsentPrompt: true,
          offerLocalAction: true,
          status: 'notice',
          createdAt: new Date().toISOString(),
        },
      ]);
      return;
    }

    const selection = selectRefinementStrategy(promptText, strategyOverride);
    const targetProfile = getTargetAiProfile(targetAi);
    const now = new Date().toISOString();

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

    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);

    try {
      const [refineRes, policyCheck] = await Promise.all([
        authFetch('/api/prompt-studio/refine', {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({
            mode: 'managed',
            prompt: promptText,
            refinementProvider: 'groq',
            refinementModel: providerStatus.resolvedModel || 'auto',
            targetMode: 'profile',
            targetProvider: targetProfile.backendTargetProvider,
            targetModel: targetProfile.backendTargetModel,
            action: mapStrategyToBackendAction(selection.strategy),
            style: selectedStyle,
            aiConsent: true,
            idempotencyKey: `improve-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          }),
        }),
        runOptionalPolicyCheck(promptText, targetAi),
      ]);

      const body = (await refineRes.json().catch(() => ({}))) as {
        improvedPrompt?: string;
        explanation?: string;
        keyChanges?: string[];
        refinementModel?: string;
        error?: string;
        stopped?: boolean;
      };

      if (refineRes.status === 429 || body.stopped) {
        onSessionRateLimited();
        setConsentChecked(false);
        setDraft(promptText);
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            kind: 'notice',
            text:
              body.error ||
              'Usage limit reached. Requests stopped automatically without switching models. You can refine this prompt locally below.',
            originalPrompt: promptText,
            offerLocalAction: true,
            status: 'rate_limited',
            createdAt: new Date().toISOString(),
          },
        ]);
        return;
      }

      if (!refineRes.ok) {
        setDraft(promptText);
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            kind: 'notice',
            text: `${body.error || 'Could not refine prompt right now.'} Your prompt is preserved and you can refine it locally below.`,
            originalPrompt: promptText,
            offerLocalAction: true,
            status: 'error',
            createdAt: new Date().toISOString(),
          },
        ]);
        return;
      }

      const improved = body.improvedPrompt || '';
      const cardResult: PromptIntelligenceResult = {
        id: `ai-${Date.now()}`,
        originalPrompt: promptText,
        improvedPrompt: improved,
        provenance: 'ai_refined',
        provenanceLabel: 'AI-generated refinement',
        refinementEngineLabel: body.refinementModel ? `Groq (${body.refinementModel})` : 'Groq',
        targetProfile,
        strategy: selection,
        explanation: body.explanation || '',
        keyChanges: Array.isArray(body.keyChanges) ? body.keyChanges : [],
        tokenEstimate: computeTokenEstimateSummary(promptText, improved),
        recommendedAi: buildRecommendedAiHint(targetAi, selection.strategy),
        policyCheck,
        createdAtIso: new Date().toISOString(),
      };

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          kind: 'result',
          text: improved,
          result: cardResult,
          originalPrompt: promptText,
          status: 'ok',
          createdAt: new Date().toISOString(),
        },
      ]);
      onRefreshWorkspaceData();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setDraft(promptText);
        return;
      }
      setDraft(promptText);
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          kind: 'notice',
          text: 'Network issue while refining. Your prompt is preserved and you can refine it locally below.',
          originalPrompt: promptText,
          offerLocalAction: true,
          status: 'error',
          createdAt: new Date().toISOString(),
        },
      ]);
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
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
    onNotify('Updated', 'Refined prompt updated in this session.', 'info');
  };

  const handleChangeResultTarget = (resultId: string, nextTarget: TargetAiProfileId) => {
    setMessages((prev) =>
      prev.map((turn) => {
        if (!turn.result || turn.result.id !== resultId) return turn;
        const nextProfile = getTargetAiProfile(nextTarget);
        return {
          ...turn,
          result: {
            ...turn.result,
            targetProfile: nextProfile,
            recommendedAi: buildRecommendedAiHint(nextTarget, turn.result.strategy.strategy),
          },
        };
      })
    );
    onNotify(
      'Destination updated',
      `Prepared label updated to ${getTargetAiProfile(nextTarget).label} (no external API call).`,
      'info'
    );
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const isEmpty = messages.length === 0;

  const composerElement = (
    <div className="w-full max-w-[760px] mx-auto space-y-2.5">
      {/* Optional collapsed Preferences panel */}
      {preferencesOpen && (
        <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-4 space-y-3 text-[13px]">
          <div className="flex items-center justify-between">
            <p className="font-medium text-[#E8ECF3]">Preferences (optional)</p>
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

            <label className="flex items-center gap-2 text-[#A9B1C0]">
              <span>Strategy</span>
              <select
                value={strategyOverride}
                onChange={(e) =>
                  setStrategyOverride(e.target.value as RefinementStrategyId | 'auto')
                }
                className="h-9 rounded-lg border border-[#353B46] bg-[#101217] px-2.5 text-[13px] text-[#E8ECF3] focus:border-[#5687ED] focus:outline-none"
              >
                {STRATEGY_OVERRIDES.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-2 text-[#A9B1C0]">
              <span>Style</span>
              <select
                value={selectedStyle}
                onChange={(e) => setSelectedStyle(e.target.value)}
                className="h-9 rounded-lg border border-[#353B46] bg-[#101217] px-2.5 text-[13px] text-[#E8ECF3] focus:border-[#5687ED] focus:outline-none"
              >
                {STYLE_OVERRIDES.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {providerStatus.canCallExternal && (
            <label className="flex items-start gap-2.5 pt-2 border-t border-[#2E3440] text-[12.5px] text-[#A9B1C0] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#353B46] bg-[#101217] accent-[#5687ED]"
              />
              <span className="leading-relaxed">
                Allow sending my prompt to external AI refinement (you can turn this off anytime).
                Leave unchecked to refine locally in your browser.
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
              title="Optional deterministic safety & policy check (off by default)"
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
              title="Optional preferences (Destination AI, Strategy, Style)"
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[12.5px] font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED] ${
                preferencesOpen
                  ? 'bg-[#2E3442] text-[#5687ED]'
                  : 'text-[#8690A2] hover:bg-[#282D38] hover:text-[#E8ECF3]'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Preferences</span>
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {busy ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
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

      {/* Single quiet consent line only when external AI is available */}
      {providerStatus.canCallExternal && !preferencesOpen && (
        <div className="flex items-center justify-center gap-2.5 text-[12px] text-[#8690A2]">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[#353B46] bg-[#20242D] accent-[#5687ED]"
            />
            <span>Allow AI processing</span>
          </label>
          {consentChecked && (
            <button
              type="button"
              onClick={() => setConsentChecked(false)}
              className="text-[#5687ED] hover:underline underline-offset-2"
            >
              Revoke
            </button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex flex-col min-h-[calc(100vh-5.5rem)] w-full">
      {authStatus === 'error' && (
        <div className="max-w-[760px] w-full mx-auto pb-4">
          <ErrorBanner
            title="Account check failed"
            message={authError || 'Could not verify your session. Retry to access saved features.'}
            onRetry={onRetryAuth}
            retryLabel="Retry"
          />
        </div>
      )}

      {isEmpty ? (
        <div className="flex-1 flex flex-col items-center justify-center py-8 sm:py-12 px-2">
          <div className="w-full max-w-[760px] space-y-6">
            <div className="text-center space-y-2">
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
          <div className="flex-1 w-full max-w-[760px] mx-auto py-4 space-y-6 pb-8">
            {messages.map((turn) =>
              turn.role === 'user' ? (
                <div key={turn.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl bg-[#282D38] px-4 py-3 text-[15px] text-[#E8ECF3] whitespace-pre-wrap leading-relaxed">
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
                        onCopy={() => onNotify('Copied', 'Refined prompt copied.', 'info')}
                        onEditSave={handleEditResultPrompt}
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
                                  void handleRunLocalRefinement(turn.originalPrompt!, true)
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
                                  setConsentChecked(true);
                                  onNotify(
                                    'AI processing allowed',
                                    'Click Improve or press Enter to refine your prompt.',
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

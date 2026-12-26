import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Wand2,
  ShieldCheck,
  Copy,
  Check,
  Settings,
  ArrowRight,
  Columns2,
  AlignLeft,
  History,
  FolderKanban,
  BarChart3,
  KeyRound,
  AlertCircle,
  Loader2,
  Trash2,
  Save,
  LogIn,
  Info,
  CheckCircle2,
  Star,
  RefreshCw,
  FileText,
  Sparkles,
  Laptop,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
} from 'lucide-react';
import { PageId, ProviderId } from '../../types';
import { authFetch } from '../../lib/firebase';
import { formatINR, providerDisplayName } from '../../utils/format';
import { AuthViewStatus, EnvironmentIndicator } from '../ui/FeatureStatus';
import { EmptyState, ErrorBanner, SkeletonBlock } from '../ui/StateViews';
import { ConnectedProviderView } from '../settings/ConnectedProvidersSection';
import { ManualPromptBuilder } from '../studio/ManualPromptBuilder';

type AnyRefinementProvider = ProviderId | 'groq' | 'ollama';
type AnyTargetProvider = ProviderId | 'generic';
type StudioMode = 'managed' | 'byok' | 'manual' | 'ollama';

function anyProviderLabel(p: AnyRefinementProvider | AnyTargetProvider): string {
  if (p === 'groq') return 'Groq (Free tier)';
  if (p === 'ollama') return 'Local Ollama (Dev)';
  if (p === 'generic') return 'Generic Target Profile';
  return providerDisplayName(p);
}

interface DiscoveredManagedModel {
  id: string;
  displayName: string;
  provider: 'groq' | 'ollama';
  source: 'groq_api_allowlisted' | 'ollama_local';
}

interface TargetProfileOption {
  id: string;
  label: string;
  description: string;
}

interface ManagedAiStatusPayload {
  provider: 'groq';
  managedAiProvider?: string;
  isGroqManagedProvider?: boolean;
  byokEnabled?: boolean;
  singleModelMode?: boolean;
  allowlistIsExplicit?: boolean;
  billingLabel: string;
  configured: boolean;
  status:
    | 'not_configured'
    | 'invalid_primary_model'
    | 'needs_model_discovery'
    | 'ready'
    | 'rate_limited'
    | 'daily_cap_reached'
    | 'monthly_quota_reached';
  configuredModel: string;
  allowlist: string[];
  discoveredModels: DiscoveredManagedModel[];
  modelsDiscoveredAt: string | null;
  quotas: {
    scope: 'development_single_allowance';
    monthlyLimit: number;
    monthlyUsed: number;
    monthlyReserved: number;
    monthlyRemaining: number;
    monthlyResetAt: string;
    globalDailyCap: number;
    globalDailyUsed: number;
    globalDailyReserved: number;
    globalDailyRemaining: number;
    globalDailyResetAt: string;
    globalRpm: number;
    globalTpm: number;
    perUserRpm: number;
    maxInputTokens: number;
    maxOutputTokens: number;
  };
  providerRateLimit: {
    limitRequests: number | null;
    remainingRequests: number | null;
    limitTokens: number | null;
    remainingTokens: number | null;
    resetRequests: string;
    resetTokens: string;
    rateLimitHitsToday: number;
    rateLimitedUntil: string | null;
  };
  ollama: {
    available: boolean;
    configuredModel: string;
    discoveredModels: DiscoveredManagedModel[];
    modelsDiscoveredAt: string | null;
  };
  targetProfiles: TargetProfileOption[];
}

interface PromptHistoryItem {
  id: number;
  refinementMode?: 'managed' | 'byok' | 'ollama' | 'manual';
  billingSource?: 'free_tier_groq' | 'local_ollama' | 'user_byok' | 'none';
  targetMode?: 'verified_model' | 'profile';
  refinementProvider: AnyRefinementProvider;
  refinementModel: string;
  targetProvider: AnyTargetProvider;
  targetModel: string;
  actionType: string;
  style: string;
  originalPrompt: string;
  improvedPrompt: string;
  promptStored: boolean;
  promptPreview: string;
  explanation: string;
  keyChanges: string[];
  targetedAspects: string[];
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostInr: number | null;
  aiConsentUsed: boolean;
  linkedAssessmentId: number | null;
  createdAt: string;
}

interface HubSummaryPayload {
  encryptionConfigured: boolean;
  user: {
    displayName: string;
    email: string;
    aiConsentDefault: boolean;
    storePromptContent: boolean;
    promptRetentionDays: number;
  };
  planTier: string;
  connectedProviders: ConnectedProviderView[];
  managedAi?: ManagedAiStatusPayload;
  assessmentsCount: number;
  highRiskCount: number;
  recordedSpendInr: number;
  usageRecordsCount: number;
  projectsCount: number;
  recentAssessments: {
    id: number;
    provider: ProviderId;
    category: string;
    severity: string;
    riskScore: number;
    createdAt: string;
  }[];
  recentPrompts: PromptHistoryItem[];
}

interface StudioResult {
  historyId: number;
  idempotentReplay: boolean;
  refinementMode?: 'managed' | 'byok' | 'ollama' | 'manual';
  billingSource?: 'free_tier_groq' | 'local_ollama' | 'user_byok' | 'none';
  targetMode?: 'verified_model' | 'profile';
  refinementProvider: AnyRefinementProvider;
  refinementModel: string;
  targetProvider: AnyTargetProvider;
  targetModel: string;
  actionType: string;
  style: string;
  originalPrompt: string;
  improvedPrompt: string;
  explanation: string;
  keyChanges: string[];
  targetedAspects: string[];
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostInr: number | null;
  promptStored: boolean;
  createdAt: string;
}

interface PersonalAiHubPageProps {
  authStatus: AuthViewStatus;
  authError?: string;
  isAuthenticated: boolean;
  userName?: string;
  userEmail?: string;
  initialPrompt?: string;
  initialAction?: string;
  onClearInitialPrompt?: () => void;
  onOpenAuth: () => void;
  onRetryAuth?: () => void;
  onNavigate: (page: PageId) => void;
  onSendToPolicyIntelligence: (prompt: string, provider: ProviderId) => void;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

const PROMPT_ACTION_OPTIONS: { id: string; label: string }[] = [
  { id: 'improve', label: 'Improve my prompt' },
  { id: 'detailed', label: 'Make it more detailed' },
  { id: 'concise', label: 'Make it concise' },
  { id: 'context_constraints', label: 'Add context & constraints' },
  { id: 'structured', label: 'Structured prompt' },
  { id: 'reasoning', label: 'Improve reasoning' },
  { id: 'coding', label: 'Adapt for coding' },
  { id: 'content', label: 'Adapt for content' },
  { id: 'research', label: 'Adapt for research' },
  { id: 'adapt_target', label: 'Adapt for target LLM' },
];

const PROMPT_STYLE_OPTIONS: { id: string; label: string }[] = [
  { id: 'simple', label: 'Simple' },
  { id: 'detailed', label: 'Detailed' },
  { id: 'professional', label: 'Professional' },
  { id: 'technical', label: 'Technical' },
  { id: 'structured', label: 'Structured' },
];

const EXAMPLE_PROMPT = 'Explain Advaita Vedanta to someone who has never studied philosophy.';

function generateIdempotencyKey(): string {
  return `ps-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildLineDiff(original: string, improved: string) {
  const origLines = original.split('\n');
  const impLines = improved.split('\n');
  const origSet = new Set(origLines.map((l) => l.trim()).filter(Boolean));
  return impLines.map((line, i) => ({
    index: i,
    text: line,
    isNew: line.trim().length > 0 && !origSet.has(line.trim()),
  }));
}

export function PersonalAiHubPage({
  authStatus,
  authError,
  isAuthenticated,
  userName,
  userEmail,
  initialPrompt,
  initialAction,
  onClearInitialPrompt,
  onOpenAuth,
  onRetryAuth,
  onNavigate,
  onSendToPolicyIntelligence,
  onNotify,
}: PersonalAiHubPageProps) {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const historyRef = useRef<HTMLElement>(null);

  const [summary, setSummary] = useState<HubSummaryPayload | null>(null);
  const [historyList, setHistoryList] = useState<PromptHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  // Prompt Intelligence controls (Project 1 AI managed free-tier is default)
  const [studioMode, setStudioMode] = useState<StudioMode>('managed');
  const [promptInput, setPromptInput] = useState(initialPrompt || EXAMPLE_PROMPT);
  const [action, setAction] = useState(initialAction || 'improve');
  const [style, setStyle] = useState('simple');
  const [managedModel, setManagedModel] = useState('');
  const [ollamaModel, setOllamaModel] = useState('');
  const [discoveringManaged, setDiscoveringManaged] = useState(false);
  const [refinementProvider, setRefinementProvider] = useState<ProviderId | ''>('');
  const [refinementModel, setRefinementModel] = useState('');
  const [targetMode, setTargetMode] = useState<'profile' | 'verified_model'>('profile');
  const [targetProfileId, setTargetProfileId] = useState('general-chat');
  const [targetProvider, setTargetProvider] = useState<ProviderId>('openai');
  const [targetModel, setTargetModel] = useState('');
  const [aiConsent, setAiConsent] = useState(false);
  const [running, setRunning] = useState(false);
  const [studioError, setStudioError] = useState('');
  const [activeIdemKey, setActiveIdemKey] = useState('');

  // Result state
  const [result, setResult] = useState<StudioResult | null>(null);
  const [editedImproved, setEditedImproved] = useState('');
  const [compareMode, setCompareMode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [switchingDefault, setSwitchingDefault] = useState(false);
  const [advancedEngineOpen, setAdvancedEngineOpen] = useState(false);

  const isLive = isAuthenticated && authStatus === 'authenticated';

  const refinementProviderRef = useRef<ProviderId | ''>(refinementProvider);
  useEffect(() => {
    refinementProviderRef.current = refinementProvider;
  }, [refinementProvider]);

  useEffect(() => {
    if (initialPrompt && initialPrompt.trim().length > 0) {
      setPromptInput(initialPrompt);
      if (initialAction) setAction(initialAction);
      onClearInitialPrompt?.();
      window.setTimeout(() => editorRef.current?.focus(), 60);
    }
  }, [initialPrompt, initialAction, onClearInitialPrompt]);

  const loadHub = useCallback(async () => {
    if (!isLive) {
      setSummary(null);
      setHistoryList([]);
      setLoadError('');
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const [sumRes, histRes] = await Promise.all([
        authFetch('/api/hub/summary'),
        authFetch('/api/prompt-studio/history'),
      ]);
      if (!sumRes.ok) {
        const body = (await sumRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Failed to load AI Hub (HTTP ${sumRes.status}).`);
      }
      const sumData = (await sumRes.json()) as HubSummaryPayload;
      setSummary(sumData);
      setAiConsent(Boolean(sumData.user.aiConsentDefault));

      const verifiedProviders = sumData.connectedProviders.filter((p) => p.status === 'verified');
      const def = verifiedProviders.find((p) => p.isDefault) ?? verifiedProviders[0];
      if (def) {
        const currentProv = refinementProviderRef.current;
        const nextProv =
          currentProv && verifiedProviders.some((p) => p.provider === currentProv)
            ? currentProv
            : def.provider;
        setRefinementProvider(nextProv);
        setRefinementModel((prev) => {
          const activeConn =
            verifiedProviders.find((p) => p.provider === nextProv) ?? def;
          if (prev && activeConn.availableModels.some((m) => m.id === prev)) return prev;
          return activeConn.defaultModel || activeConn.availableModels[0]?.id || '';
        });
      } else {
        setRefinementProvider('');
        setRefinementModel('');
      }

      if (sumData.managedAi) {
        const m = sumData.managedAi;
        setManagedModel((prev) => {
          if (prev && (m.discoveredModels.some((x) => x.id === prev) || m.configuredModel === prev)) {
            return prev;
          }
          return m.configuredModel || m.discoveredModels[0]?.id || '';
        });
        if (m.ollama.available) {
          setOllamaModel((prev) => {
            if (prev && (m.ollama.discoveredModels.some((x) => x.id === prev) || m.ollama.configuredModel === prev)) {
              return prev;
            }
            return m.ollama.configuredModel || m.ollama.discoveredModels[0]?.id || '';
          });
        }
      }

      if (histRes.ok) {
        const hData = (await histRes.json()) as { history: PromptHistoryItem[] };
        setHistoryList(hData.history ?? []);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load Prompt Intelligence.');
    } finally {
      setLoading(false);
    }
  }, [isLive]);

  useEffect(() => {
    void loadHub();
  }, [loadHub]);

  const managedAi = summary?.managedAi ?? null;
  const connectedProviders = summary?.connectedProviders ?? [];
  const verifiedProviders = connectedProviders.filter((p) => p.status === 'verified');
  const activeRefinementConn = verifiedProviders.find((p) => p.provider === refinementProvider) ?? null;
  const targetProfiles = managedAi?.targetProfiles ?? [
    { id: 'general-chat', label: 'General chat assistant (profile)', description: 'Balanced phrasing.' },
    { id: 'coding-assistant', label: 'Coding / IDE assistant (profile)', description: 'Precise technical specs.' },
    { id: 'reasoning-model', label: 'Analytical / reasoning model (profile)', description: 'Step-by-step checks.' },
    { id: 'long-context-writer', label: 'Long-form writer / editor (profile)', description: 'Audience and tone.' },
  ];
  const selectedProfile = targetProfiles.find((p) => p.id === targetProfileId) ?? targetProfiles[0];
  const targetConnectedConn = verifiedProviders.find((p) => p.provider === targetProvider) ?? null;

  const handleDiscoverManagedModels = async (provider: 'groq' | 'ollama') => {
    setDiscoveringManaged(true);
    setStudioError('');
    try {
      const res = await authFetch('/api/managed-ai/discover-models', {
        method: 'POST',
        body: JSON.stringify({ provider }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        models?: DiscoveredManagedModel[];
      };
      if (!res.ok) {
        setStudioError(data.error || `Model discovery failed (HTTP ${res.status}).`);
        if (res.status === 429) {
          await loadHub();
        }
        return;
      }
      const list = data.models ?? [];
      if (provider === 'groq') {
        setManagedModel(list[0]?.id ?? '');
      } else {
        setOllamaModel(list[0]?.id ?? '');
      }
      onNotify(
        list.length > 0 ? 'Models discovered' : 'No allowlisted models found',
        list.length > 0
          ? `Found ${list.length} verified ${provider === 'groq' ? 'free-tier Groq' : 'local Ollama'} model(s).`
          : 'Check your allowlist or provider console limits.',
        list.length > 0 ? 'success' : 'warning'
      );
      await loadHub();
    } catch {
      setStudioError('Network error while discovering models.');
    } finally {
      setDiscoveringManaged(false);
    }
  };

  const handleChangeRefinementProvider = (nextProv: ProviderId) => {
    setRefinementProvider(nextProv);
    const conn = verifiedProviders.find((p) => p.provider === nextProv);
    setRefinementModel(conn?.defaultModel || conn?.availableModels[0]?.id || '');
    setStudioError('');
  };

  const handleSwitchWorkspaceDefault = async (provider: ProviderId, model: string) => {
    setSwitchingDefault(true);
    try {
      const res = await authFetch(`/api/providers/${provider}`, {
        method: 'PATCH',
        body: JSON.stringify({ isDefault: true, defaultModel: model }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        onNotify('Could not update default AI', body.error || 'Try refreshing providers.', 'danger');
        return;
      }
      setRefinementProvider(provider);
      setRefinementModel(model);
      await loadHub();
      onNotify('Default AI updated', `${providerDisplayName(provider)} · ${model}`, 'success');
    } finally {
      setSwitchingDefault(false);
    }
  };

  const handleRefine = async () => {
    setStudioError('');
    if (!isLive) {
      onOpenAuth();
      return;
    }
    if (promptInput.trim().length < 3) {
      setStudioError('Enter at least 3 characters in the prompt editor.');
      return;
    }

    const resolvedTargetProvider: AnyTargetProvider =
      targetMode === 'verified_model' && targetConnectedConn ? targetProvider : 'generic';
    const resolvedTargetModel =
      targetMode === 'verified_model' && targetConnectedConn
        ? targetModel || targetConnectedConn.defaultModel || targetConnectedConn.availableModels[0]?.id || ''
        : selectedProfile.label;

    let reqMode: 'managed' | 'byok' | 'ollama' = 'managed';
    let reqRefProvider: AnyRefinementProvider = 'groq';
    let reqRefModel = managedModel;

    if (studioMode === 'managed') {
      if (!managedAi?.configured) {
        setStudioError(
          'Managed AI (Groq free tier) is not configured yet. Switch to Manual Prompt Builder to craft prompts offline with no API calls.'
        );
        return;
      }
      if (
        managedAi.status === 'rate_limited' ||
        managedAi.status === 'daily_cap_reached' ||
        managedAi.status === 'monthly_quota_reached'
      ) {
        setStudioError(
          managedAi.status === 'rate_limited'
            ? 'Groq usage limit reached — further requests are paused until the cooldown expires. Use Manual Prompt Builder instead.'
            : managedAi.status === 'daily_cap_reached'
              ? 'Shared daily free-tier limit reached. Further requests are stopped until the UTC daily reset. Use Manual Prompt Builder instead.'
              : 'Your monthly AI-assisted refinements allowance is exhausted. Further requests are stopped until the UTC monthly reset. Use Manual Prompt Builder instead.'
        );
        return;
      }
      if (!aiConsent) {
        setStudioError(
          `Please confirm consent to send this prompt to Groq${managedModel ? ` (model: ${managedModel})` : ''}.`
        );
        return;
      }
      reqMode = 'managed';
      reqRefProvider = 'groq';
      reqRefModel = managedModel || 'auto';
    } else if (studioMode === 'ollama') {
      if (!managedAi?.ollama.available) {
        setStudioError('Local Ollama is disabled in this environment.');
        return;
      }
      if (!ollamaModel) {
        setStudioError('Discover and select a local Ollama model first.');
        return;
      }
      if (!aiConsent) {
        setStudioError(`Please confirm consent to send this prompt to local Ollama (${ollamaModel}).`);
        return;
      }
      reqMode = 'ollama';
      reqRefProvider = 'ollama';
      reqRefModel = ollamaModel;
    } else {
      if (!managedAi?.byokEnabled) {
        setStudioError(
          'BYOK (OpenAI, Anthropic, and Gemini) is disabled in this Groq-only free-tier configuration.'
        );
        return;
      }
      if (!activeRefinementConn || !refinementModel) {
        setStudioError(
          'Connect and verify a personal API key in Settings → Connected AI Providers to use BYOK mode.'
        );
        return;
      }
      if (!aiConsent) {
        setStudioError(
          `Please confirm consent to send this prompt to ${providerDisplayName(activeRefinementConn.provider)} using your personal API key.`
        );
        return;
      }
      reqMode = 'byok';
      reqRefProvider = activeRefinementConn.provider;
      reqRefModel = refinementModel;
    }

    const idemKey = activeIdemKey || generateIdempotencyKey();
    setActiveIdemKey(idemKey);
    setRunning(true);
    try {
      const res = await authFetch('/api/prompt-studio/refine', {
        method: 'POST',
        body: JSON.stringify({
          mode: reqMode,
          prompt: promptInput.trim(),
          refinementProvider: reqRefProvider,
          refinementModel: reqRefModel,
          targetMode: targetMode === 'verified_model' && targetConnectedConn ? 'verified_model' : 'profile',
          targetProvider: resolvedTargetProvider,
          targetModel: resolvedTargetModel,
          action,
          style,
          aiConsent: true,
          idempotencyKey: idemKey,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as StudioResult & { error?: string };
      if (!res.ok) {
        setStudioError(data.error || `Prompt refinement failed (HTTP ${res.status}).`);
        if (res.status === 429) {
          await loadHub();
        }
        return;
      }

      const fullResult: StudioResult = { ...data, originalPrompt: promptInput.trim() };
      setResult(fullResult);
      setEditedImproved(data.improvedPrompt);
      setActiveIdemKey('');
      onNotify(
        data.idempotentReplay ? 'Loaded previous result' : 'Prompt refined',
        `Processed via ${anyProviderLabel(data.refinementProvider)} (${data.refinementModel}). Target destination was not called.`,
        'success'
      );
      await loadHub();
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Network error reaching Project 1 API.');
    } finally {
      setRunning(false);
    }
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
      onNotify('Copied to clipboard', 'Improved prompt ready to paste into your target LLM.', 'info');
    } catch {
      onNotify('Copy failed', 'Select the text manually and copy.', 'warning');
    }
  };

  const handleSaveEdit = async () => {
    if (!result || !result.promptStored) return;
    setSavingEdit(true);
    try {
      const res = await authFetch(`/api/prompt-studio/history/${result.historyId}`, {
        method: 'PATCH',
        body: JSON.stringify({ improvedPrompt: editedImproved.trim() }),
      });
      if (!res.ok) {
        onNotify('Save failed', 'Could not update saved prompt.', 'danger');
        return;
      }
      setResult((prev) => (prev ? { ...prev, improvedPrompt: editedImproved.trim() } : prev));
      onNotify('Saved edited prompt', 'Updated in your private prompt history.', 'success');
      await loadHub();
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteHistory = async (id: number) => {
    const res = await authFetch(`/api/prompt-studio/history/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      onNotify('Delete failed', 'Could not delete prompt history record.', 'danger');
      return;
    }
    setHistoryList((prev) => prev.filter((item) => item.id !== id));
    if (result?.historyId === id) {
      setResult(null);
      setEditedImproved('');
    }
    onNotify('History item deleted', 'Removed permanently from PostgreSQL.', 'info');
  };

  const greetingName =
    (summary?.user.displayName && summary.user.displayName.trim()) ||
    (userName && userName.trim()) ||
    (userEmail ? userEmail.split('@')[0] : '') ||
    'Developer';

  return (
    <div className="space-y-6">
      {/* A. Personal Greeting & Account Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <EnvironmentIndicator authStatus={authStatus} />
            {isLive && summary && (
              <>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="text-slate-400 capitalize">{summary.planTier} preview plan</span>
              </>
            )}
          </div>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1.5">
            Prompt Intelligence
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-2xl">
            {isLive ? `Welcome back, ${greetingName}. ` : ''}
            Describe the work and turn rough instructions into clear, structured prompts using
            Project 1 AI (free tier when configured) or the offline Manual Prompt Builder.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto shrink-0">
          {!isLive && (
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white whitespace-nowrap"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sign in</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-[#353B46] bg-[#20242D] hover:bg-[#252A35] text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            <Settings className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            <span>Provider settings</span>
          </button>
        </div>
      </div>

      {authStatus === 'error' && (
        <ErrorBanner
          title="Authentication verification failed"
          message={authError || 'Could not verify your session. Retry to load your personal AI hub.'}
          onRetry={onRetryAuth}
          retryLabel="Retry verification"
        />
      )}

      {isLive && loadError && (
        <ErrorBanner
          title="Could not load Prompt Intelligence"
          message={loadError}
          onRetry={() => void loadHub()}
        />
      )}

      {/* B. Project 1 AI (Default Free-Tier Experience) & AI Access Selector */}
      <section
        aria-label="Project 1 AI status and access options"
        className="rounded-xl border border-[#353B46] bg-[#20242D] p-4 sm:p-5 space-y-3"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg border border-blue-500/35 bg-blue-500/10 flex items-center justify-center shrink-0">
              <Sparkles className="h-4 w-4 text-blue-400" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-white">Project 1 AI</span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="text-slate-300">
                  Groq (Free-tier dev access)
                </span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                {!isLive ? (
                  <span className="text-slate-400">Sign in to view quota</span>
                ) : !managedAi ? (
                  <span className="text-slate-400">Loading status…</span>
                ) : managedAi.status === 'ready' ? (
                  <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    Ready
                  </span>
                ) : managedAi.status === 'not_configured' ? (
                  <span className="inline-flex items-center gap-1 text-amber-400 font-medium">
                    <AlertCircle className="h-3 w-3" aria-hidden="true" />
                    Not configured
                  </span>
                ) : managedAi.status === 'invalid_primary_model' ? (
                  <span className="inline-flex items-center gap-1 text-red-400 font-medium">
                    <AlertCircle className="h-3 w-3" aria-hidden="true" />
                    Ineligible primary model
                  </span>
                ) : managedAi.status === 'needs_model_discovery' ? (
                  <span className="inline-flex items-center gap-1 text-amber-400 font-medium">
                    <Info className="h-3 w-3" aria-hidden="true" />
                    Auto-resolves on first request
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-red-400 font-medium">
                    <AlertCircle className="h-3 w-3" aria-hidden="true" />
                    {managedAi.status === 'rate_limited'
                      ? 'Rate limited'
                      : managedAi.status === 'daily_cap_reached'
                        ? 'Daily cap reached'
                        : 'Monthly quota reached'}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                {!isLive
                  ? 'Groq-only managed mode (MANAGED_AI_PROVIDER=groq). Manual Prompt Builder works without any API key. BYOK, OpenAI, Anthropic, and Ollama are disabled.'
                  : managedAi?.configured
                    ? `Model: ${managedModel || 'Not selected yet'} · Monthly dev allowance: ${managedAi.quotas.monthlyRemaining}/${managedAi.quotas.monthlyLimit} left (per user across all workspaces) · Shared daily cap: ${managedAi.quotas.globalDailyRemaining}/${managedAi.quotas.globalDailyCap} left.`
                    : 'GROQ_API_KEY is not detected in server secrets yet. Zero external API calls will be made. Use Manual Prompt Builder below.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isLive && verifiedProviders.length > 0 && (
              <select
                aria-label="Switch default BYOK provider"
                disabled={switchingDefault}
                value={verifiedProviders.find((p) => p.isDefault)?.provider ?? verifiedProviders[0].provider}
                onChange={(e) => {
                  const p = e.target.value as ProviderId;
                  const conn = verifiedProviders.find((c) => c.provider === p);
                  const m = conn?.defaultModel || conn?.availableModels[0]?.id || '';
                  if (m) void handleSwitchWorkspaceDefault(p, m);
                }}
                className="h-9 rounded-lg border border-[#353B46] bg-[#101217] px-2.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
              >
                {verifiedProviders.map((conn) => (
                  <option key={conn.provider} value={conn.provider}>
                    BYOK: {providerDisplayName(conn.provider)}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#252A35] text-xs font-medium text-slate-200 whitespace-nowrap"
            >
              <KeyRound className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              <span>Manage AI connections</span>
            </button>
          </div>
        </div>

        <div className="pt-2.5 border-t border-[#2E3440] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>
            Separate from your personal ChatGPT, Claude, or Google AI Pro subscriptions. Free-tier
            quotas are shared at the organisation level and are <strong className="text-slate-400 font-medium">not</strong> unlimited
            or intended for unrestricted commercial traffic.
          </span>
          {isLive && managedAi && (
            <span className="font-mono tabular-nums text-slate-400">
              Resets {new Date(managedAi.quotas.monthlyResetAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' })} UTC
            </span>
          )}
        </div>
      </section>

      {/* C. Prompt Engineering Studio — PRIMARY FEATURE */}
      <section
        aria-labelledby="prompt-studio-heading"
        className="rounded-xl border border-[#243B64] bg-[#20242D] p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-[#2E3440]">
          <div>
            <div className="flex items-center gap-2">
              <Wand2 className="h-4 w-4 text-blue-400" aria-hidden="true" />
              <h2 id="prompt-studio-heading" className="text-lg font-semibold text-white">
                Prompt Workspace
              </h2>
            </div>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl leading-relaxed">
              Advanced prompt workspace. For quick day-to-day refinement, you can work directly from the{' '}
              <button
                type="button"
                onClick={() => onNavigate('overview')}
                className="text-[#6E9BF2] hover:text-[#8FB2F6] underline underline-offset-2"
              >
                Home composer
              </button>
              .
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setPromptInput(EXAMPLE_PROMPT);
              editorRef.current?.focus();
            }}
            className="text-xs font-medium text-[#6E9BF2] hover:text-[#8FB2F6] whitespace-nowrap self-start"
          >
            Load example prompt
          </button>
        </div>

        {/* Collapsible Advanced engine & mode settings */}
        <div className="rounded-lg border border-[#353B46] bg-[#171A21] overflow-hidden">
          <button
            type="button"
            onClick={() => setAdvancedEngineOpen((v) => !v)}
            aria-expanded={advancedEngineOpen}
            className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#20242D] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#5687ED]"
          >
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs min-w-0">
              <SlidersHorizontal className="h-3.5 w-3.5 text-[#5687ED] shrink-0" aria-hidden="true" />
              <span className="font-medium text-[#E8ECF3]">Advanced engine settings</span>
              <span className="text-[#8690A2]">·</span>
              <span className="text-[#A9B1C0] truncate">
                Mode: {studioMode === 'managed' ? 'Project 1 AI (Free tier)' : studioMode === 'manual' ? 'Manual Builder' : studioMode === 'ollama' ? 'Local Ollama' : 'BYOK'}
                {studioMode === 'managed' && managedAi?.configuredModel ? ` · ${managedAi.configuredModel}` : ''}
              </span>
            </div>
            {advancedEngineOpen ? (
              <ChevronUp className="h-4 w-4 text-[#A9B1C0] shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4 text-[#A9B1C0] shrink-0" aria-hidden="true" />
            )}
          </button>

          {advancedEngineOpen && (
          <div className="p-4 pt-3 border-t border-[#2E3440] space-y-4">
        {/* Three Refinement Modes Switcher (+ optional dev-only Ollama) */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex flex-wrap items-center p-1 rounded-lg bg-[#101217] border border-[#353B46]" role="tablist" aria-label="Refinement mode">
            <button
              type="button"
              role="tab"
              aria-selected={studioMode === 'managed'}
              onClick={() => {
                setStudioMode('managed');
                setStudioError('');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                studioMode === 'managed' ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 text-blue-400" aria-hidden="true" />
              <span>Project 1 AI (Free tier)</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={studioMode === 'byok'}
              disabled={!managedAi?.byokEnabled}
              title={
                managedAi?.byokEnabled
                  ? 'Use your own API key'
                  : 'BYOK (OpenAI, Anthropic, Gemini) is disabled in Groq-only free-tier mode.'
              }
              onClick={() => {
                if (!managedAi?.byokEnabled) return;
                setStudioMode('byok');
                setStudioError('');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed ${
                studioMode === 'byok' ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
              <span>{managedAi?.byokEnabled ? 'Bring Your Own Key' : 'BYOK (Disabled)'}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={studioMode === 'manual'}
              onClick={() => {
                setStudioMode('manual');
                setStudioError('');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                studioMode === 'manual' ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <FileText className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span>Manual Prompt Builder</span>
            </button>
            {managedAi?.ollama.available && (
              <button
                type="button"
                role="tab"
                aria-selected={studioMode === 'ollama'}
                onClick={() => {
                  setStudioMode('ollama');
                  setStudioError('');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  studioMode === 'ollama' ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Laptop className="h-3.5 w-3.5 text-purple-400" aria-hidden="true" />
                <span>Local Ollama (Dev)</span>
              </button>
            )}
          </div>
          <span className="text-[11px] text-slate-500">
            Zero silent fallback across providers or modes.
          </span>
        </div>
          </div>
          )}
        </div>

        {studioMode === 'manual' ? (
          <ManualPromptBuilder
            initialDraft={promptInput}
            targetProvider={targetMode === 'verified_model' && targetConnectedConn ? targetProvider : 'generic'}
            onSendToPolicyIntelligence={onSendToPolicyIntelligence}
            onNotify={onNotify}
          />
        ) : (
        <>
        {/* Independent Refinement Model vs Target Destination selectors (shown when advanced panel is open) */}
        {advancedEngineOpen && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-lg border border-[#353B46] bg-[#171A21] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">
                {studioMode === 'managed'
                  ? 'Refinement Model (Groq Free Tier)'
                  : studioMode === 'ollama'
                    ? 'Refinement Model (Local Ollama)'
                    : 'Refinement Model (Your BYOK Key)'}
              </span>
              {studioMode === 'managed' && isLive && managedAi?.configured && (
                <span className="text-[11px] text-slate-400">
                  Managed automatically
                </span>
              )}
              {studioMode === 'ollama' && isLive && managedAi?.ollama.available && (
                <button
                  type="button"
                  disabled={discoveringManaged}
                  onClick={() => void handleDiscoverManagedModels('ollama')}
                  className="inline-flex items-center gap-1 text-[11px] text-blue-400 hover:text-blue-300 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${discoveringManaged ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span>Scan local</span>
                </button>
              )}
            </div>

            {studioMode === 'managed' ? (
              !isLive ? (
                <p className="text-xs text-slate-400 leading-relaxed">
                  Sign in to check free-tier Groq status or switch to{' '}
                  <button
                    type="button"
                    onClick={() => setStudioMode('manual')}
                    className="text-emerald-400 hover:text-emerald-300 underline"
                  >
                    Manual Prompt Builder
                  </button>{' '}
                  to craft prompts offline with zero API calls.
                </p>
              ) : !managedAi?.configured ? (
                <p className="text-xs text-amber-200/90 leading-relaxed">
                  <strong>Not configured:</strong> Set <code>GROQ_API_KEY</code> in server secrets to
                  enable free-tier refinements. No Stage 2 or BYOK keys are reused.{' '}
                  <button
                    type="button"
                    onClick={() => setStudioMode('manual')}
                    className="text-emerald-300 underline"
                  >
                    Use Manual Prompt Builder
                  </button>
                </p>
              ) : managedAi.singleModelMode && managedAi.configuredModel ? (
                <div className="space-y-1.5">
                  <div className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-2.5 py-2 text-xs font-mono text-slate-100 flex items-center justify-between gap-2">
                    <span className="truncate">{managedAi.configuredModel}</span>
                    <span className="text-[10.5px] font-sans text-emerald-400 shrink-0">
                      Primary model (locked)
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Single primary model mode — no backup model or automatic switching enabled.
                  </p>
                  {managedAi.providerRateLimit.remainingRequests !== null && (
                    <p className="text-[11px] text-slate-500 font-mono">
                      Groq header: {managedAi.providerRateLimit.remainingRequests}
                      {managedAi.providerRateLimit.limitRequests !== null
                        ? `/${managedAi.providerRateLimit.limitRequests}`
                        : ''}{' '}
                      req left · {managedAi.providerRateLimit.remainingTokens ?? '—'} tok left
                    </p>
                  )}
                </div>
              ) : managedAi.discoveredModels.length > 0 || managedAi.configuredModel ? (
                <div className="space-y-1.5">
                  <select
                    aria-label="Groq free-tier model"
                    value={managedModel}
                    onChange={(e) => {
                      setManagedModel(e.target.value);
                      setActiveIdemKey('');
                    }}
                    className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-2.5 py-2 text-xs font-mono text-slate-100 focus:border-blue-500 focus:outline-none"
                  >
                    {!managedModel && <option value="">Select allowlisted Groq model…</option>}
                    {Array.from(
                      new Set([
                        ...(managedAi.configuredModel ? [managedAi.configuredModel] : []),
                        ...managedAi.discoveredModels.map((m) => m.id),
                      ])
                    ).map((id) => (
                      <option key={id} value={id}>
                        {id} (allowlisted free tier)
                      </option>
                    ))}
                  </select>
                  {managedAi.providerRateLimit.remainingRequests !== null && (
                    <p className="text-[11px] text-slate-500 font-mono">
                      Groq header: {managedAi.providerRateLimit.remainingRequests}
                      {managedAi.providerRateLimit.limitRequests !== null
                        ? `/${managedAi.providerRateLimit.limitRequests}`
                        : ''}{' '}
                      req left · {managedAi.providerRateLimit.remainingTokens ?? '—'} tok left
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-400 leading-relaxed">
                  An eligible Groq model is resolved automatically when you submit an authorised
                  request. Manual troubleshooting discovery is available in{' '}
                  <strong>Settings &gt; AI Providers &gt; Developer Information</strong>.
                </p>
              )
            ) : studioMode === 'ollama' ? (
              managedAi?.ollama.discoveredModels.length || managedAi?.ollama.configuredModel ? (
                <select
                  aria-label="Local Ollama model"
                  value={ollamaModel}
                  onChange={(e) => {
                    setOllamaModel(e.target.value);
                    setActiveIdemKey('');
                  }}
                  className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-2.5 py-2 text-xs font-mono text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {Array.from(
                    new Set([
                      ...(managedAi?.ollama.configuredModel ? [managedAi.ollama.configuredModel] : []),
                      ...(managedAi?.ollama.discoveredModels.map((m) => m.id) ?? []),
                    ])
                  ).map((id) => (
                    <option key={id} value={id}>
                      {id} (local loopback)
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-xs text-slate-400">
                  Click <strong>Scan local</strong> to list models installed in your local Ollama instance.
                </p>
              )
            ) : verifiedProviders.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  aria-label="Refinement provider"
                  value={refinementProvider}
                  onChange={(e) => handleChangeRefinementProvider(e.target.value as ProviderId)}
                  className="rounded-lg border border-[#353B46] bg-[#101217] px-2.5 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {verifiedProviders.map((conn) => (
                    <option key={conn.provider} value={conn.provider}>
                      {providerDisplayName(conn.provider)}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Refinement model"
                  value={refinementModel}
                  onChange={(e) => {
                    setRefinementModel(e.target.value);
                    setActiveIdemKey('');
                  }}
                  className="rounded-lg border border-[#353B46] bg-[#101217] px-2.5 py-2 text-xs font-mono text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {(activeRefinementConn?.availableModels ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p className="text-xs text-slate-400 leading-relaxed">
                No verified personal API key connected yet.{' '}
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="text-blue-400 hover:text-blue-300 underline"
                >
                  Add a key in Settings
                </button>{' '}
                or use{' '}
                <button
                  type="button"
                  onClick={() => setStudioMode('manual')}
                  className="text-emerald-400 hover:text-emerald-300 underline"
                >
                  Manual Prompt Builder
                </button>.
              </p>
            )}
          </div>

          <div className="rounded-lg border border-[#353B46] bg-[#171A21] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">Target Destination</span>
              <div className="inline-flex items-center text-[11px] gap-2">
                <button
                  type="button"
                  onClick={() => setTargetMode('profile')}
                  className={targetMode === 'profile' ? 'text-blue-300 font-medium' : 'text-slate-500 hover:text-slate-300'}
                >
                  Target profile
                </button>
                <span className="text-slate-600">·</span>
                <button
                  type="button"
                  onClick={() => setTargetMode('verified_model')}
                  className={targetMode === 'verified_model' ? 'text-blue-300 font-medium' : 'text-slate-500 hover:text-slate-300'}
                >
                  Verified model
                </button>
              </div>
            </div>

            {targetMode === 'profile' || !verifiedProviders.length ? (
              <div className="space-y-1">
                <select
                  aria-label="Generic target profile"
                  value={targetProfileId}
                  onChange={(e) => setTargetProfileId(e.target.value)}
                  className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-2.5 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {targetProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-500">
                  Generic target profile (not a verified API model connection; destination is not called).
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  aria-label="Target verified provider"
                  value={targetProvider}
                  onChange={(e) => {
                    const p = e.target.value as ProviderId;
                    setTargetProvider(p);
                    const c = verifiedProviders.find((x) => x.provider === p);
                    setTargetModel(c?.defaultModel || c?.availableModels[0]?.id || '');
                  }}
                  className="rounded-lg border border-[#353B46] bg-[#101217] px-2.5 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {verifiedProviders.map((conn) => (
                    <option key={conn.provider} value={conn.provider}>
                      {providerDisplayName(conn.provider)}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Target verified model"
                  value={targetModel}
                  onChange={(e) => setTargetModel(e.target.value)}
                  className="rounded-lg border border-[#353B46] bg-[#101217] px-2.5 py-2 text-xs font-mono text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {(targetConnectedConn?.availableModels ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>
        )}

        {/* Prompt Editor */}
        <div>
          <label htmlFor="pg-studio-prompt" className="block text-xs font-medium text-slate-300 mb-1.5">
            Your prompt
          </label>
          <textarea
            ref={editorRef}
            id="pg-studio-prompt"
            rows={5}
            value={promptInput}
            onChange={(e) => {
              setPromptInput(e.target.value);
              setActiveIdemKey('');
            }}
            placeholder="Describe what you want the AI to do in natural language..."
            className="w-full rounded-xl border border-[#353B46] bg-[#101217] px-4 py-3 text-sm text-white placeholder:text-slate-500 leading-relaxed focus:border-blue-500 focus:outline-none resize-y"
          />
          <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1">
            <span>
              Tip: avoid pasting real API keys, passwords, or private customer identifiers.
            </span>
            <span className="font-mono tabular-nums">{promptInput.length} / 8000</span>
          </div>
        </div>

        {/* 10 Refinement Actions */}
        <div className="space-y-2">
          <p className="text-xs font-medium text-slate-300">Refinement action</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Prompt refinement actions">
            {PROMPT_ACTION_OPTIONS.map((opt) => {
              const active = action === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setAction(opt.id);
                    setActiveIdemKey('');
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                    active
                      ? 'border-blue-500/70 bg-blue-600/20 text-blue-200'
                      : 'border-[#353B46] bg-[#171A21] text-slate-300 hover:border-[#2A3E63] hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 5 Prompt Styles */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-400">Style:</span>
            <div className="inline-flex flex-wrap items-center p-1 rounded-lg bg-[#171A21] border border-[#353B46]">
              {PROMPT_STYLE_OPTIONS.map((s) => {
                const active = style === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setStyle(s.id);
                      setActiveIdemKey('');
                    }}
                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      active ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {s.label}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={() => onSendToPolicyIntelligence(promptInput, targetProvider)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <span>Check policy risks first</span>
          </button>
        </div>

        {/* Consent & Privacy Transparency Bar + Primary CTA */}
        <div className="rounded-lg border border-[#353B46] bg-[#171A21] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <label className="flex items-start gap-2.5 text-xs text-slate-300 leading-relaxed cursor-pointer">
            <input
              type="checkbox"
              checked={aiConsent}
              onChange={(e) => setAiConsent(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-[#3F4654] bg-[#101217] accent-blue-600 shrink-0"
            />
            <span>
              {studioMode === 'managed' ? (
                <>
                  I consent to sending this prompt externally to{' '}
                  <strong className="text-white font-medium">Groq</strong>{' '}
                  {managedModel ? `(${managedModel})` : '(allowlisted free-tier model)'} via
                  Project 1’s free-tier dev connection. No paid fallback or billing upgrade is enabled.
                </>
              ) : studioMode === 'ollama' ? (
                <>
                  I consent to sending this prompt to my local{' '}
                  <strong className="text-white font-medium">Ollama</strong> instance{' '}
                  {ollamaModel ? `(${ollamaModel})` : ''} on loopback only.
                </>
              ) : activeRefinementConn ? (
                <>
                  I consent to sending this prompt to{' '}
                  <strong className="text-white font-medium">
                    {providerDisplayName(activeRefinementConn.provider)}
                  </strong>{' '}
                  ({refinementModel}) using my personal API key (billed directly by the provider).
                </>
              ) : (
                'I understand prompt refinement sends prompt text to the selected external provider only after explicit consent.'
              )}
              {isLive && summary && (
                <span className="block text-slate-500 mt-0.5">
                  History retention: {summary.user.storePromptContent ? `storing prompts for ${summary.user.promptRetentionDays} days` : 'storePromptContent is OFF (only redacted preview stored)'}.
                </span>
              )}
            </span>
          </label>

          <button
            type="button"
            disabled={
              running ||
              (studioMode === 'managed' &&
                (managedAi?.status === 'rate_limited' ||
                  managedAi?.status === 'daily_cap_reached' ||
                  managedAi?.status === 'monthly_quota_reached'))
            }
            onClick={() => void handleRefine()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
          >
            {running ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Wand2 className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              {!isLive
                ? 'Sign in to refine'
                : studioMode === 'managed' &&
                    (managedAi?.status === 'rate_limited' ||
                      managedAi?.status === 'daily_cap_reached' ||
                      managedAi?.status === 'monthly_quota_reached')
                  ? 'Usage limit reached'
                  : running
                    ? 'Refining prompt...'
                    : 'Refine prompt'}
            </span>
          </button>
        </div>

        {studioError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-950/20 px-3.5 py-2.5 text-xs text-red-200"
          >
            <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{studioError}</span>
          </div>
        )}

        {/* Result Panel */}
        {result && (
          <div className="pt-4 border-t border-[#2E3440] space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-white">Refined Prompt Result</h3>
                <p className="text-[11.5px] text-slate-400 mt-0.5">
                  Refined by {anyProviderLabel(result.refinementProvider)} ({result.refinementModel}) · Intended for{' '}
                  {anyProviderLabel(result.targetProvider)} ({result.targetModel})
                  {result.inputTokens !== null && result.outputTokens !== null
                    ? ` · ${result.inputTokens} in / ${result.outputTokens} out tokens`
                    : ''}
                  {result.estimatedCostInr !== null
                    ? ` · Estimated: ${formatINR(result.estimatedCostInr)} (not billed statement)`
                    : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setCompareMode((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#3F4654] bg-[#171A21] hover:bg-[#252A35] text-xs font-medium text-slate-200"
                >
                  {compareMode ? (
                    <>
                      <AlignLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Edit view</span>
                    </>
                  ) : (
                    <>
                      <Columns2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Compare</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopy(editedImproved)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#3F4654] bg-[#171A21] hover:bg-[#252A35] text-xs font-medium text-slate-200"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onSendToPolicyIntelligence(
                      editedImproved,
                      result.targetProvider === 'generic' ? 'openai' : result.targetProvider
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/30 text-xs font-medium text-emerald-200"
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Assess in Policy Intelligence</span>
                </button>
              </div>
            </div>

            {compareMode ? (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-lg border border-[#353B46] bg-[#101217] p-4 space-y-2">
                  <p className="text-xs font-medium text-slate-400">Original prompt</p>
                  <pre className="text-xs text-slate-300 whitespace-pre-wrap font-sans leading-relaxed">
                    {result.originalPrompt}
                  </pre>
                </div>
                <div className="rounded-lg border border-[#353B46] bg-[#101217] p-4 space-y-2">
                  <p className="text-xs font-medium text-blue-300">Improved prompt (highlighted additions)</p>
                  <div className="space-y-0.5 text-xs leading-relaxed">
                    {buildLineDiff(result.originalPrompt, editedImproved).map((line) => (
                      <div
                        key={line.index}
                        className={
                          line.isNew
                            ? 'bg-emerald-950/35 text-emerald-100 px-1.5 py-0.5 rounded-xs'
                            : 'text-slate-200 px-1.5 py-0.5'
                        }
                      >
                        {line.text || '\u00A0'}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <label htmlFor="pg-improved-prompt" className="block text-xs font-medium text-slate-300">
                  Improved prompt (editable)
                </label>
                <textarea
                  id="pg-improved-prompt"
                  rows={6}
                  value={editedImproved}
                  onChange={(e) => setEditedImproved(e.target.value)}
                  className="w-full rounded-xl border border-[#3F4654] bg-[#101217] px-4 py-3 text-sm text-white leading-relaxed focus:border-blue-500 focus:outline-none resize-y"
                />
                {result.promptStored && editedImproved.trim() !== result.improvedPrompt.trim() && (
                  <button
                    type="button"
                    disabled={savingEdit}
                    onClick={() => void handleSaveEdit()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Save edit to history</span>
                  </button>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2">
              <div className="rounded-lg border border-[#353B46] bg-[#171A21] p-4 space-y-1.5">
                <p className="text-xs font-semibold text-white">Why these changes help</p>
                <p className="text-xs text-slate-300 leading-relaxed">{result.explanation}</p>
                {result.targetedAspects.length > 0 && (
                  <p className="text-[11px] text-slate-400 pt-1">
                    Strengthened: {result.targetedAspects.join(' · ')}
                  </p>
                )}
              </div>

              <div className="rounded-lg border border-[#353B46] bg-[#171A21] p-4 space-y-1.5">
                <p className="text-xs font-semibold text-white">Key changes</p>
                <ul className="space-y-1 text-xs text-slate-300 list-disc list-inside">
                  {result.keyChanges.map((change, idx) => (
                    <li key={idx}>{change}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="flex items-start gap-2 text-[11px] text-slate-500">
              <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <p>
                Improved prompts aim for clearer structure and intent, but do not guarantee better
                model outputs or provider policy compliance. Estimated costs (when shown) come from
                reference pricing and are not provider-billed statements.
              </p>
            </div>
          </div>
        )}
        </>
        )}
      </section>

      {/* D. Quick Access Shortcuts */}
      <section aria-label="Quick access shortcuts" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          {
            label: 'Improve Prompt',
            desc: 'Focus studio editor',
            icon: Wand2,
            onClick: () => editorRef.current?.focus(),
          },
          {
            label: 'Check Policy Risks',
            desc: 'Policy Intelligence',
            icon: ShieldCheck,
            onClick: () => onNavigate('policy'),
          },
          {
            label: 'Compare Prompts',
            desc: 'Diff original vs refined',
            icon: Columns2,
            onClick: () => {
              if (result) setCompareMode(true);
              else editorRef.current?.focus();
            },
          },
          {
            label: 'Prompt History',
            desc: `${historyList.length} saved item(s)`,
            icon: History,
            onClick: () => historyRef.current?.scrollIntoView({ behavior: 'smooth' }),
          },
          {
            label: 'My AI Projects',
            desc: isLive ? `${summary?.projectsCount ?? 0} project(s)` : 'Manage workspaces',
            icon: FolderKanban,
            onClick: () => onNavigate('projects'),
          },
          {
            label: 'AI Spending',
            desc: isLive ? formatINR(summary?.recordedSpendInr ?? 0) : 'Usage & analytics',
            icon: BarChart3,
            onClick: () => onNavigate('usage'),
          },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.label}
              type="button"
              onClick={item.onClick}
              className="rounded-xl border border-[#353B46] bg-[#20242D] hover:bg-[#252A35] hover:border-[#2A3E63] p-3.5 text-left transition-colors space-y-1.5"
            >
              <Icon className="h-4 w-4 text-blue-400" aria-hidden="true" />
              <p className="text-xs font-semibold text-white">{item.label}</p>
              <p className="text-[11px] text-slate-500 truncate">{item.desc}</p>
            </button>
          );
        })}
      </section>

      {/* E. Compact Personal AI Activity + Recent History */}
      <section className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Compact Insights */}
        <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#2E3440]">
            <h2 className="text-[15px] font-semibold text-white">Personal AI Activity</h2>
            <button
              type="button"
              onClick={() => onNavigate('analytics')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap"
            >
              <span>Analytics</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {loading && !summary ? (
            <div className="space-y-3">
              {[1, 2, 3].map((n) => (
                <SkeletonBlock key={n} className="h-10 w-full" />
              ))}
            </div>
          ) : !isLive ? (
            <EmptyState
              compact
              icon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
              title="Sign in for personal metrics"
              description="Real assessment counts, recorded INR spend, and connected providers appear after signing in."
              action={
                <button
                  type="button"
                  onClick={onOpenAuth}
                  className="text-xs font-medium text-blue-400 hover:text-blue-300"
                >
                  Sign in →
                </button>
              }
            />
          ) : (
            <div className="divide-y divide-[#2E3440] text-sm">
              <div className="flex items-center justify-between py-2.5">
                <span className="text-xs text-slate-400">Completed assessments</span>
                <span className="font-mono tabular-nums font-medium text-white">
                  {summary?.assessmentsCount ?? 0}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-xs text-slate-400">Recorded API expenditure</span>
                <span className="font-mono tabular-nums font-medium text-white">
                  {formatINR(summary?.recordedSpendInr ?? 0)}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-xs text-slate-400">Connected providers</span>
                <span className="font-mono tabular-nums font-medium text-white">
                  {connectedProviders.length}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-xs text-slate-400">High/Critical assessments</span>
                <span className="font-mono tabular-nums font-medium text-amber-300">
                  {summary?.highRiskCount ?? 0}
                </span>
              </div>
              <div className="pt-3 text-[11px] text-slate-500">
                API expenditure reflects CSV imports &amp; manual entries only, not direct provider
                billing statements.
              </div>
            </div>
          )}
        </div>

        {/* Recent Prompt History */}
        <section
          ref={historyRef}
          aria-label="Recent prompt history"
          className="xl:col-span-2 rounded-xl border border-[#353B46] bg-[#20242D] p-5 space-y-3"
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#2E3440]">
            <div>
              <h2 className="text-[15px] font-semibold text-white">Recent Prompt History</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Private to your account · Respects your prompt retention setting
              </p>
            </div>
            {verifiedProviders.length > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                <Star className="h-3 w-3" aria-hidden="true" />
                {verifiedProviders.length} verified key(s)
              </span>
            )}
          </div>

          {!isLive ? (
            <EmptyState
              compact
              icon={<History className="h-4 w-4" aria-hidden="true" />}
              title="No prompt history in Preview Mode"
              description="Sign in to run Prompt Intelligence refinements and manage your private prompt history."
            />
          ) : historyList.length === 0 ? (
            <EmptyState
              compact
              icon={<Wand2 className="h-4 w-4" aria-hidden="true" />}
              title="No prompt refinements yet"
              description="Connect a personal API key and run your first prompt improvement above."
            />
          ) : (
            <div className="divide-y divide-[#2E3440]">
              {historyList.slice(0, 6).map((item) => (
                <div key={item.id} className="py-3 flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-400">
                      <span className="font-medium text-slate-200">
                        {anyProviderLabel(item.refinementProvider)} → {anyProviderLabel(item.targetProvider)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{item.style}</span>
                      {item.estimatedCostInr !== null && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">Est. {formatINR(item.estimatedCostInr)}</span>
                        </>
                      )}
                    </div>
                    <p className="text-xs text-slate-300 truncate max-w-xl">
                      {item.promptPreview || 'Prompt text scrubbed / not stored'}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {new Date(item.createdAt).toLocaleString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                      {' · '}
                      {item.promptStored ? 'Prompt stored' : 'Metadata only'}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.promptStored && item.improvedPrompt && (
                      <button
                        type="button"
                        onClick={() => {
                          setResult({
                            historyId: item.id,
                            idempotentReplay: true,
                            refinementProvider: item.refinementProvider,
                            refinementModel: item.refinementModel,
                            targetProvider: item.targetProvider,
                            targetModel: item.targetModel,
                            actionType: item.actionType,
                            style: item.style,
                            originalPrompt: item.originalPrompt,
                            improvedPrompt: item.improvedPrompt,
                            explanation: item.explanation,
                            keyChanges: item.keyChanges,
                            targetedAspects: item.targetedAspects,
                            inputTokens: item.inputTokens,
                            outputTokens: item.outputTokens,
                            estimatedCostInr: item.estimatedCostInr,
                            promptStored: item.promptStored,
                            createdAt: item.createdAt,
                          });
                          setEditedImproved(item.improvedPrompt);
                        }}
                        className="px-2.5 py-1 rounded-md border border-[#3F4654] text-[11px] text-slate-200 hover:bg-[#252A35]"
                      >
                        Load
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDeleteHistory(item.id)}
                      aria-label={`Delete prompt history item ${item.id}`}
                      className="p-1.5 rounded-md text-slate-500 hover:text-red-300 hover:bg-red-950/30 transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </section>
    </div>
  );
}

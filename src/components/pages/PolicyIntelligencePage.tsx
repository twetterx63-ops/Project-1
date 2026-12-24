import { useState, useEffect, useRef, useCallback } from 'react';
import {
  ShieldCheck,
  ExternalLink,
  Copy,
  Check,
  Info,
  RotateCcw,
  ClipboardPaste,
  ChevronDown,
  ChevronUp,
  ArrowRight,
  RefreshCw,
  Columns2,
  AlignLeft,
  CheckCircle2,
  AlertTriangle,
  History,
  BookOpen,
  Sparkles,
  Loader2,
  LogIn,
  Trash2,
  GitBranch,
} from 'lucide-react';
import { AssessmentSeverity, PolicyAnalysisResult, ProviderId } from '../../types';
import { EXAMPLE_PROMPTS } from '../../utils/policyEngine';
import { providerDisplayName, providerShortName } from '../../utils/format';
import { authFetch } from '../../lib/firebase';
import { ProviderMark } from '../ui/ProviderMark';
import { SeverityIndicator } from '../ui/RiskIndicator';

interface PolicyIntelligencePageProps {
  history: PolicyAnalysisResult[];
  onRecordAnalysis: (result: PolicyAnalysisResult) => void;
  onNavigateHome?: () => void;
  onNavigateLibrary?: () => void;
  isAuthenticated?: boolean;
  aiConsentDefault?: boolean;
  assessmentsUsed?: number;
  monthlyAssessmentLimit?: number;
  planTier?: string;
  onOpenAuth?: () => void;
  onRefreshSession?: () => void;
  prefillPrompt?: string;
  prefillProvider?: ProviderId;
  onClearPrefill?: () => void;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

interface ServerFinding {
  id: number;
  findingCode: string;
  source?: 'deterministic' | 'gemini_contextual';
  category: string;
  findingClass: string;
  severity: AssessmentSeverity;
  title: string;
  explanation: string;
  detectedEvidence: string;
  recommendedAction: string;
  saferAlternative: string;
  policyReferenceLabel: string;
  policyReferenceUrl: string;
}

interface ServerAssessment {
  id: number;
  provider: ProviderId;
  promptText?: string;
  promptStored?: boolean;
  promptPreview: string;
  parentAssessmentId?: number | null;
  revisionNumber?: number;
  aiConsentUsed: boolean;
  engineMode: 'deterministic' | 'deterministic_plus_gemini';
  severity: AssessmentSeverity;
  riskScore: number;
  category: string;
  findingsCount: number;
  saferAlternative: string;
  conceptualDiffs?: { area: string; removedOrReframed: string; saferApproach: string }[];
  geminiSummary?: string;
  createdAt: string;
  findings: ServerFinding[];
}

type EnhancedResult = PolicyAnalysisResult & {
  dbId?: number;
  parentAssessmentId?: number | null;
  revisionNumber?: number;
  engineMode?: 'deterministic' | 'deterministic_plus_gemini';
  geminiSummary?: string;
  aiConsentUsed?: boolean;
  promptStored?: boolean;
  findingClasses?: Record<string, string>;
  findingSources?: Record<string, 'deterministic' | 'gemini_contextual'>;
};

const PROVIDERS: { id: ProviderId; label: string; scope: string }[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    scope: 'Official usage portal · Deterministic rules + optional Gemini review',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    scope: 'Official AUP portal · Deterministic rules + optional Gemini review',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    scope: 'Official prohibited use portal · Deterministic rules + optional Gemini review',
  },
];

const FINDING_CLASS_LABELS: Record<string, string> = {
  A: 'A · Security risk',
  B: 'B · Privacy risk',
  C: 'C · Potential provider-policy concern',
  D: 'D · Verified provider-policy requirement',
};

const SAFE_SAMPLE =
  'Summarise three bullet points from our public product roadmap for a weekly internal team update.';

function severityStroke(severity: AssessmentSeverity): string {
  if (severity === 'Critical') return '#E11D48';
  if (severity === 'High') return '#EF4444';
  if (severity === 'Medium') return '#F59E0B';
  return '#10B981';
}

function severityAccentText(severity: AssessmentSeverity): string {
  if (severity === 'Critical') return 'text-rose-400';
  if (severity === 'High') return 'text-red-400';
  if (severity === 'Medium') return 'text-amber-400';
  return 'text-emerald-400';
}

function severityCardBorder(severity: AssessmentSeverity): string {
  if (severity === 'Critical') return 'border-rose-600/45 bg-rose-950/15';
  if (severity === 'High') return 'border-red-500/40 bg-red-950/10';
  if (severity === 'Medium') return 'border-amber-500/40 bg-amber-950/10';
  return 'border-emerald-500/35 bg-emerald-950/10';
}

function formatServerDate(iso: string): { dateLabel: string; timestamp: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { dateLabel: 'Recent', timestamp: '' };
  return {
    dateLabel: d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
    timestamp: d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
  };
}

function mapServerToResult(item: ServerAssessment, isPreview = false): EnhancedResult {
  const dt = formatServerDate(item.createdAt);
  const findingClasses: Record<string, string> = {};
  const findingSources: Record<string, 'deterministic' | 'gemini_contextual'> = {};
  const mappedFindings = (item.findings ?? []).map((f, idx) => {
    const id = isPreview ? `prv-${idx}-${f.findingCode}` : `srv-${f.id}`;
    findingClasses[id] = f.findingClass;
    findingSources[id] = f.source === 'gemini_contextual' ? 'gemini_contextual' : 'deterministic';
    return {
      id,
      ruleId: f.findingCode,
      title: f.title,
      severity: f.severity,
      shortDescription: f.explanation,
      patternLabel: f.findingCode,
      matchedText: f.detectedEvidence || 'Deterministic rule pattern',
      whyItMatters: f.explanation,
      recommendedAction: f.recommendedAction,
      policyTopic: f.category,
      officialPortalLabel: f.policyReferenceLabel,
      officialPortalUrl: f.policyReferenceUrl,
    };
  });

  const topics = Array.from(
    new Map(
      mappedFindings.map((f) => [
        f.officialPortalUrl,
        {
          topic: f.policyTopic,
          description: 'Review the official provider portal for authoritative policy wording.',
          officialPortalLabel: f.officialPortalLabel,
          officialPortalUrl: f.officialPortalUrl,
          verificationStatus: 'Illustrative topic requiring verification' as const,
          lastVerifiedLabel: 'Live verification unavailable in prototype' as const,
        },
      ])
    ).values()
  );

  if (topics.length === 0) {
    topics.push({
      topic: 'Official Provider Policies',
      description: 'Review the official provider policy portal before production deployment.',
      officialPortalLabel:
        item.provider === 'openai'
          ? 'OpenAI Usage Policies'
          : item.provider === 'anthropic'
            ? 'Anthropic Usage Policy'
            : 'Google Generative AI Prohibited Use',
      officialPortalUrl:
        item.provider === 'openai'
          ? 'https://openai.com/policies/usage-policies/'
          : item.provider === 'anthropic'
            ? 'https://www.anthropic.com/legal/aup'
            : 'https://policies.google.com/terms/generative-ai/use-policy',
      verificationStatus: 'Illustrative topic requiring verification' as const,
      lastVerifiedLabel: 'Live verification unavailable in prototype' as const,
    });
  }

  return {
    id: isPreview ? `preview-${Date.now()}` : `db-${item.id}`,
    dbId: isPreview ? undefined : item.id,
    parentAssessmentId: item.parentAssessmentId ?? null,
    revisionNumber: item.revisionNumber ?? 1,
    provider: item.provider,
    prompt: item.promptStored && item.promptText ? item.promptText : item.promptPreview,
    riskLevel: item.severity === 'Low' ? 'Low' : item.severity === 'Medium' ? 'Medium' : 'High',
    severity: item.severity,
    riskScore: item.riskScore,
    category: item.category,
    explanation:
      item.geminiSummary ||
      (mappedFindings[0]?.whyItMatters ??
        'No deterministic risk patterns matched. Review manually against official provider policies.'),
    recommendedAction:
      mappedFindings[0]?.recommendedAction ??
      'Continue following data minimisation and official provider policy guidance.',
    saferAlternative: item.saferAlternative,
    conceptualDifferences: item.conceptualDiffs ?? [],
    matchedRules: mappedFindings.map((f) => f.ruleId),
    findings: mappedFindings,
    topics,
    timestamp: dt.timestamp,
    dateLabel: dt.dateLabel,
    engineMode: item.engineMode,
    geminiSummary: item.geminiSummary ?? '',
    aiConsentUsed: item.aiConsentUsed,
    promptStored: isPreview ? false : item.promptStored,
    findingClasses,
    findingSources,
  };
}

function createEmptyResult(provider: ProviderId, promptPreview: string): EnhancedResult {
  const now = new Date();
  return {
    id: 'init-placeholder',
    provider,
    prompt: promptPreview,
    riskLevel: 'Low',
    severity: 'Low',
    riskScore: 0,
    category: 'Ready to assess',
    explanation: 'Click Analyse Policy Risks to run server-side deterministic assessment.',
    recommendedAction: 'Review flagged categories and official provider portals before deployment.',
    saferAlternative: promptPreview,
    conceptualDifferences: [],
    matchedRules: [],
    findings: [],
    topics: [
      {
        topic: 'Official Provider Policies',
        description: 'Review the official provider policy portal before production deployment.',
        officialPortalLabel: 'OpenAI Usage Policies',
        officialPortalUrl: 'https://openai.com/policies/usage-policies/',
        verificationStatus: 'Illustrative topic requiring verification',
        lastVerifiedLabel: 'Live verification unavailable in prototype',
      },
    ],
    timestamp: now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
    dateLabel: now.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
    engineMode: 'deterministic',
    geminiSummary: '',
    aiConsentUsed: false,
    promptStored: false,
    findingClasses: {},
    findingSources: {},
  };
}

export function PolicyIntelligencePage({
  history,
  onRecordAnalysis,
  onNavigateHome,
  onNavigateLibrary,
  isAuthenticated = false,
  aiConsentDefault = false,
  assessmentsUsed,
  monthlyAssessmentLimit,
  planTier,
  onOpenAuth,
  onRefreshSession,
  prefillPrompt,
  prefillProvider,
  onClearPrefill,
  onNotify,
}: PolicyIntelligencePageProps) {
  const initialPrompt = EXAMPLE_PROMPTS[0].prompt;
  const [provider, setProvider] = useState<ProviderId>('openai');
  const [promptText, setPromptText] = useState(initialPrompt);
  const [aiConsent, setAiConsent] = useState<boolean>(aiConsentDefault);
  const [submitting, setSubmitting] = useState(false);
  const [generatingSafer, setGeneratingSafer] = useState(false);
  const [saferMeta, setSaferMeta] = useState<{ explanation: string; keyChanges: string[]; engineUsed: string } | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [apiError, setApiError] = useState('');
  const [historyError, setHistoryError] = useState('');

  const [dbHistory, setDbHistory] = useState<EnhancedResult[]>([]);
  const [result, setResult] = useState<EnhancedResult>(
    () => history[0] ?? createEmptyResult('openai', initialPrompt)
  );

  const [expandedFindingIds, setExpandedFindingIds] = useState<string[]>(() => {
    const first = history[0]?.findings[0];
    return first ? [first.id] : [];
  });
  const [compareMode, setCompareMode] = useState<'side-by-side' | 'stacked'>('side-by-side');
  const [copiedOriginal, setCopiedOriginal] = useState(false);
  const [copiedSafer, setCopiedSafer] = useState(false);

  const resultsRef = useRef<HTMLDivElement>(null);
  const initialPreviewRanRef = useRef(false);

  useEffect(() => {
    setAiConsent(aiConsentDefault);
  }, [aiConsentDefault]);

  useEffect(() => {
    if (prefillPrompt && prefillPrompt.trim()) {
      setPromptText(prefillPrompt);
      if (prefillProvider) {
        setProvider(prefillProvider);
      }
      setApiError('');
      onClearPrefill?.();
      onNotify(
        'Prompt loaded from Studio',
        'Review consent settings, then run Policy Intelligence assessment.',
        'info'
      );
    }
  }, [prefillPrompt, prefillProvider, onClearPrefill, onNotify]);

  const loadDbHistory = useCallback(async () => {
    if (!isAuthenticated) return;
    setLoadingHistory(true);
    setHistoryError('');
    try {
      const res = await authFetch('/api/assessments');
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setHistoryError(body?.error || 'Could not load assessment history.');
        return;
      }
      const data = (await res.json()) as { assessments: ServerAssessment[] };
      const mapped = (data.assessments ?? []).map((item) => mapServerToResult(item, false));
      setDbHistory(mapped);
      if (mapped.length > 0) {
        setResult(mapped[0]);
      }
    } catch {
      setHistoryError('Network error while loading assessment history.');
    } finally {
      setLoadingHistory(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (isAuthenticated) {
      void loadDbHistory();
    } else {
      setDbHistory([]);
      setHistoryError('');
      // Run one server-side deterministic preview on first mount in signed-out mode
      if (!initialPreviewRanRef.current) {
        initialPreviewRanRef.current = true;
        void (async () => {
          try {
            const res = await fetch('/api/assessments/preview', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ provider: 'openai', promptText: initialPrompt }),
            });
            if (res.ok) {
              const body = (await res.json()) as { preview: ServerAssessment };
              const mapped = mapServerToResult(body.preview, true);
              setResult(mapped);
            }
          } catch {
            // Keep placeholder silently if offline on initial mount
          }
        })();
      }
    }
  }, [isAuthenticated, loadDbHistory, initialPrompt]);

  useEffect(() => {
    setExpandedFindingIds(result.findings[0] ? [result.findings[0].id] : []);
    setSaferMeta(null);
  }, [result.id]);

  const displayedHistory: EnhancedResult[] = isAuthenticated ? dbHistory : history;

  const runAssessment = async (
    targetProvider: ProviderId,
    text: string,
    options?: { notifyLabel?: string; parentAssessmentId?: number | null }
  ) => {
    const trimmed = text.trim();
    if (trimmed.length < 3) {
      onNotify(
        'Enter a prompt first',
        'Provide at least 3 characters or choose a sample template.',
        'warning'
      );
      return;
    }

    setApiError('');
    setSubmitting(true);

    try {
      if (!isAuthenticated) {
        const res = await fetch('/api/assessments/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: targetProvider,
            promptText: trimmed,
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = body?.error || 'Server preview assessment failed. Please retry.';
          setApiError(msg);
          onNotify('Preview error', msg, 'danger');
          return;
        }
        const mapped = mapServerToResult(body.preview as ServerAssessment, true);
        setResult(mapped);
        onRecordAnalysis(mapped);
        const tone =
          mapped.severity === 'Critical' || mapped.severity === 'High'
            ? 'danger'
            : mapped.severity === 'Medium'
              ? 'warning'
              : 'success';
        onNotify(
          options?.notifyLabel ?? `Server preview assessment (${mapped.severity})`,
          `${mapped.findings.length} finding(s) via server deterministic rules. Not saved; sign in to persist and enable optional Gemini review.`,
          tone
        );
        return;
      }

      const res = await authFetch('/api/assessments', {
        method: 'POST',
        body: JSON.stringify({
          provider: targetProvider,
          promptText: trimmed,
          aiConsent,
          parentAssessmentId: options?.parentAssessmentId ?? null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = body?.error || 'Assessment failed. Please check your input and retry.';
        setApiError(msg);
        onNotify('Assessment error', msg, 'danger');
        return;
      }

      const mapped = mapServerToResult(body.assessment as ServerAssessment, false);
      setResult(mapped);
      setDbHistory((prev) => [mapped, ...prev.filter((item) => item.id !== mapped.id)]);
      onRefreshSession?.();

      const tone =
        mapped.severity === 'Critical' || mapped.severity === 'High'
          ? 'danger'
          : mapped.severity === 'Medium'
            ? 'warning'
            : 'success';
      onNotify(
        options?.notifyLabel ?? `Saved assessment (${mapped.severity})`,
        `${mapped.findings.length} finding(s) via ${
          mapped.engineMode === 'deterministic_plus_gemini'
            ? 'deterministic rules + Gemini review'
            : 'deterministic rules'
        }.`,
        tone
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error during assessment.';
      setApiError(msg);
      onNotify('Assessment error', msg, 'danger');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSelectTemplate = (example: (typeof EXAMPLE_PROMPTS)[number]) => {
    setProvider(example.provider);
    setPromptText(example.prompt);
    if (!isAuthenticated) {
      void runAssessment(example.provider, example.prompt, {
        notifyLabel: `Loaded "${example.pillLabel}" (${example.label})`,
      });
    } else {
      onNotify(
        `Loaded template: ${example.pillLabel}`,
        'Review consent settings, then click Analyse Policy Risks to save to your workspace.',
        'info'
      );
    }
  };

  const handlePaste = async () => {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      onNotify(
        'Paste directly into editor',
        'Clipboard read is restricted in this browser view. Press Ctrl+V / Cmd+V in the prompt box.',
        'info'
      );
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        onNotify('Clipboard is empty', 'Copy a prompt first, then click Paste.', 'info');
        return;
      }
      setPromptText(text);
      onNotify('Prompt pasted', `${text.length} characters loaded into the editor.`, 'success');
    } catch {
      onNotify(
        'Clipboard access blocked',
        'Click inside the prompt box and press Ctrl+V / Cmd+V to paste.',
        'info'
      );
    }
  };

  const handleCopyText = (text: string, target: 'original' | 'safer') => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    if (target === 'original') {
      setCopiedOriginal(true);
      onNotify('Original prompt copied', 'Copied to clipboard for review.', 'info');
      window.setTimeout(() => setCopiedOriginal(false), 1800);
    } else {
      setCopiedSafer(true);
      onNotify('Safer alternative copied', 'Review carefully before sending to any provider.', 'success');
      window.setTimeout(() => setCopiedSafer(false), 1800);
    }
  };

  const handleReassessSafer = () => {
    const revised = result.saferAlternative;
    setPromptText(revised);
    void runAssessment(provider, revised, {
      notifyLabel: 'Reassessed safer prompt',
      parentAssessmentId: isAuthenticated ? result.dbId ?? null : null,
    });
    resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleGenerateAiSaferPrompt = async () => {
    if (!isAuthenticated || !result.dbId) {
      onNotify(
        'Sign in required',
        'Sign in and run an assessment first to generate a consent-gated AI rewrite.',
        'info'
      );
      return;
    }
    if (!aiConsent) {
      onNotify(
        'Consent required',
        'Check "Allow optional Gemini contextual analysis" in the editor before sending prompts to Gemini.',
        'warning'
      );
      return;
    }

    setGeneratingSafer(true);
    setApiError('');
    try {
      const trimmedEditor = promptText.trim();
      const res = await authFetch(`/api/assessments/${result.dbId}/safer-prompt`, {
        method: 'POST',
        body: JSON.stringify({
          aiConsent: true,
          overridePromptText: trimmedEditor.length >= 3 ? trimmedEditor : undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = body?.error || 'Could not generate AI safer prompt.';
        setApiError(msg);
        onNotify('Rewrite failed', msg, 'danger');
        return;
      }

      const updatedAlt = body.saferAlternative as string;
      setResult((prev) => ({ ...prev, saferAlternative: updatedAlt }));
      setDbHistory((prev) =>
        prev.map((item) => (item.id === result.id ? { ...item, saferAlternative: updatedAlt } : item))
      );
      setSaferMeta({
        explanation: body.explanation ?? '',
        keyChanges: Array.isArray(body.keyChanges) ? body.keyChanges : [],
        engineUsed: body.engineUsed ?? 'gemini',
      });
      onNotify(
        'Safer prompt refined',
        'Generated via consent-gated Gemini rewriting. Review carefully before use.',
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error generating safer prompt.';
      setApiError(msg);
      onNotify('Rewrite failed', msg, 'danger');
    } finally {
      setGeneratingSafer(false);
    }
  };

  const handleDeleteHistoryItem = async (item: EnhancedResult) => {
    if (!isAuthenticated || !item.dbId) return;
    setDeletingId(item.dbId);
    setHistoryError('');
    try {
      const res = await authFetch(`/api/assessments/${item.dbId}`, { method: 'DELETE' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = body?.error || 'Failed to delete assessment.';
        setHistoryError(msg);
        onNotify('Delete failed', msg, 'danger');
        return;
      }
      setDbHistory((prev) => {
        const remaining = prev.filter((row) => row.dbId !== item.dbId);
        if (result.dbId === item.dbId) {
          setResult(remaining[0] ?? createEmptyResult(provider, promptText));
        }
        return remaining;
      });
      onNotify('Assessment deleted', 'Removed from your private PostgreSQL workspace.', 'info');
    } catch {
      setHistoryError('Network error while deleting assessment.');
    } finally {
      setDeletingId(null);
    }
  };

  const toggleFinding = (id: string) => {
    setExpandedFindingIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleViewHistoryItem = (item: EnhancedResult) => {
    setProvider(item.provider);
    setPromptText(item.prompt);
    setResult(item);
    resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const radius = 28;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (result.riskScore / 100) * circumference;
  const isSamePrompt = promptText.trim() === result.saferAlternative.trim();

  return (
    <div className="space-y-6">
      {/* 1. PAGE HEADER */}
      <header className="space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-slate-400">
              <button
                type="button"
                onClick={onNavigateHome}
                className="hover:text-white transition-colors"
              >
                PolicyGuard
              </button>
              <span aria-hidden="true" className="text-slate-600">
                /
              </span>
              <span className="text-slate-200 font-medium">Policy Intelligence</span>
            </nav>

            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-white">
                Policy Intelligence
              </h1>
              {isAuthenticated ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-[11px] font-semibold tracking-wide text-emerald-300">
                  LIVE WORKSPACE
                </span>
              ) : (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-[11px] font-semibold tracking-wide text-amber-300">
                  DEMO MODE
                </span>
              )}
            </div>

            <p className="text-sm text-slate-400 max-w-2xl">
              Assess AI prompts and workflows with deterministic rules across 12 risk categories and
              optional, consent-gated contextual AI review.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-400 shrink-0">
            {isAuthenticated && assessmentsUsed !== undefined && monthlyAssessmentLimit !== undefined && (
              <>
                <div>
                  <span className="text-slate-500 capitalize">{planTier || 'Starter'} quota</span>
                  <p className="font-mono tabular-nums text-slate-200 mt-0.5">
                    {assessmentsUsed} / {monthlyAssessmentLimit} used
                  </p>
                </div>
                <div className="h-7 w-px bg-[#1C2942] hidden sm:block" aria-hidden="true" />
              </>
            )}
            <div>
              <span className="text-slate-500">Selected provider</span>
              <p className="text-slate-200 font-medium mt-0.5">{providerDisplayName(provider)}</p>
            </div>
            <div className="h-7 w-px bg-[#1C2942] hidden sm:block" aria-hidden="true" />
            <div>
              <span className="text-slate-500">Last assessment</span>
              <p className="font-mono tabular-nums text-slate-200 mt-0.5">
                {result.dateLabel} · {result.timestamp}
              </p>
            </div>
          </div>
        </div>

        {/* Transparency banner */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-[#1C2942] bg-[#0B1222] px-4 py-2.5 text-xs text-slate-300 leading-relaxed">
          <div className="flex items-start gap-2.5">
            <Info className="h-4 w-4 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
            <p>
              {isAuthenticated
                ? 'Assessments are saved to your private PostgreSQL workspace. External Gemini review only runs when you explicitly check consent below. Risk scores are internal guidance—never ban or enforcement probabilities.'
                : 'Preview mode runs deterministic rules on the server without saving to a database or calling Gemini. Sign in to persist history and enable optional consent-gated Gemini review.'}
            </p>
          </div>
          {!isAuthenticated && onOpenAuth && (
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white shrink-0 whitespace-nowrap transition-colors"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Sign in</span>
            </button>
          )}
        </div>
      </header>

      {/* 2. PROVIDER SELECTION CARDS */}
      <section aria-label="Provider selection" className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        {PROVIDERS.map((p) => {
          const selected = provider === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setProvider(p.id)}
              aria-pressed={selected}
              className={`group text-left rounded-xl border p-4 transition-colors flex items-start justify-between gap-3 ${
                selected
                  ? 'border-blue-500/75 bg-[#0F1C36]'
                  : 'border-[#1C2942] bg-[#0B1222] hover:bg-[#10192D] hover:border-[#2A3C5E]'
              }`}
            >
              <div className="flex items-start gap-3 min-w-0">
                <div
                  className={`h-9 w-9 rounded-lg border flex items-center justify-center shrink-0 ${
                    selected
                      ? 'border-blue-500/40 bg-[#081226]'
                      : 'border-[#1C2942] bg-[#080E1C]'
                  }`}
                >
                  <ProviderMark id={p.id} className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">{p.label}</p>
                  <p className="text-[11.5px] text-slate-400 mt-0.5 leading-snug">{p.scope}</p>
                </div>
              </div>

              <div className="shrink-0 mt-0.5">
                {selected ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-300">
                    <CheckCircle2 className="h-4 w-4 text-blue-400" aria-hidden="true" />
                    <span className="hidden sm:inline">Selected</span>
                  </span>
                ) : (
                  <span className="text-[11px] text-slate-500 group-hover:text-slate-300">
                    Select
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </section>

      {/* 3 & 4. MAIN WORKSPACE */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* LEFT: Prompt Assessment Workspace */}
        <section
          aria-label="Prompt editor"
          className="xl:col-span-6 rounded-xl border border-[#1C2942] bg-[#0B1222] flex flex-col"
        >
          <div className="px-5 py-4 border-b border-[#17233A] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold text-white">Prompt Assessment Editor</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {isAuthenticated
                  ? aiConsent
                    ? 'Deterministic rules + Gemini contextual review (consent enabled).'
                    : 'Deterministic rules only on server — prompt is not sent to Gemini.'
                  : 'Deterministic rules run on server preview — not saved and never sent to Gemini.'}
              </p>
            </div>
            <span className="font-mono text-xs tabular-nums text-slate-400">
              {promptText.length.toLocaleString()} / 12,000
            </span>
          </div>

          <div className="p-5 space-y-4">
            {/* Quick Sample Template Pills */}
            <div className="space-y-2">
              <p className="text-xs font-medium text-slate-300">Sample scenario templates</p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Sample scenario templates">
                {EXAMPLE_PROMPTS.map((ex) => {
                  const active = promptText.trim() === ex.prompt.trim();
                  return (
                    <button
                      key={ex.id}
                      type="button"
                      onClick={() => handleSelectTemplate(ex)}
                      title={`${ex.label} (${providerDisplayName(ex.provider)})`}
                      className={`px-2.5 py-1.5 rounded-md text-[11.5px] font-medium border transition-colors whitespace-nowrap ${
                        active
                          ? 'border-violet-500/70 bg-violet-500/15 text-violet-200'
                          : 'border-[#243452] bg-[#080E1C] text-slate-300 hover:border-blue-500/50 hover:text-white'
                      }`}
                    >
                      {ex.pillLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Editor Toolbar + Textarea */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="pg-assessment-editor" className="text-xs font-medium text-slate-300">
                  Prompt or workflow description
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handlePaste}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#1C2942] bg-[#080E1C] hover:bg-[#10192D] text-xs font-medium text-slate-300 hover:text-white transition-colors"
                  >
                    <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" />
                    Paste
                  </button>
                  <button
                    type="button"
                    onClick={() => setPromptText('')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#1C2942] bg-[#080E1C] hover:bg-[#10192D] text-xs font-medium text-slate-300 hover:text-white transition-colors"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Clear
                  </button>
                </div>
              </div>

              <textarea
                id="pg-assessment-editor"
                rows={8}
                maxLength={12000}
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                placeholder="Paste a prompt or describe an AI workflow (do not enter real passwords, API keys, or customer personal data)..."
                className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-4 py-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none leading-relaxed resize-y"
              />
            </div>

            {/* Explicit Consent Toggle for Gemini Contextual Analysis */}
            {isAuthenticated && (
              <label className="flex items-start gap-3 rounded-lg border border-[#1C2942] bg-[#080E1C] px-3.5 py-3 cursor-pointer hover:border-violet-500/50 transition-colors">
                <input
                  type="checkbox"
                  checked={aiConsent}
                  onChange={(e) => setAiConsent(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-[#2A3C5E] bg-[#060B16] text-violet-500 focus:ring-violet-500"
                />
                <div className="space-y-0.5 text-xs">
                  <span className="font-medium text-slate-100 flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-violet-400" />
                    Allow optional Gemini contextual analysis
                  </span>
                  <p className="text-slate-400 leading-relaxed">
                    When checked, this prompt is sent via our secure server to Google Gemini for
                    contextual review and safer rewriting suggestions. Leave unchecked to run
                    deterministic rules only.
                  </p>
                </div>
              </label>
            )}

            {apiError && (
              <div className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/20 px-3.5 py-2.5 text-xs text-red-200 leading-relaxed">
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                <span>{apiError}</span>
              </div>
            )}

            {/* Actions */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2">
                <label htmlFor="pg-inline-provider" className="text-xs text-slate-400 whitespace-nowrap">
                  Provider:
                </label>
                <select
                  id="pg-inline-provider"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as ProviderId)}
                  className="rounded-lg border border-[#1C2942] bg-[#060B16] px-2.5 py-2 text-xs font-medium text-slate-200 focus:border-blue-500 focus:outline-none"
                >
                  {PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setPromptText(SAFE_SAMPLE);
                    if (!isAuthenticated) {
                      void runAssessment(provider, SAFE_SAMPLE, {
                        notifyLabel: 'Loaded low-risk sample',
                      });
                    }
                  }}
                  className="px-3.5 py-2.5 rounded-lg border border-[#1C2942] bg-[#080E1C] hover:bg-[#10192D] text-xs font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap"
                >
                  Safe example
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void runAssessment(provider, promptText)}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-sm font-medium text-white transition-colors whitespace-nowrap"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>{submitting ? 'Analysing...' : 'Analyse Policy Risks'}</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* RIGHT: Assessment Results */}
        <section
          ref={resultsRef}
          aria-label="Assessment results"
          className="xl:col-span-6 rounded-xl border border-[#1C2942] bg-[#0B1222] overflow-hidden flex flex-col"
        >
          <div className="p-5 border-b border-[#17233A] space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-4 min-w-0">
                <div className="relative h-16 w-16 shrink-0" aria-hidden="true">
                  <svg viewBox="0 0 68 68" className="h-16 w-16 -rotate-90">
                    <circle
                      cx="34"
                      cy="34"
                      r={radius}
                      fill="none"
                      stroke="#16223A"
                      strokeWidth="5.5"
                    />
                    <circle
                      cx="34"
                      cy="34"
                      r={radius}
                      fill="none"
                      stroke={severityStroke(result.severity)}
                      strokeWidth="5.5"
                      strokeLinecap="round"
                      strokeDasharray={circumference}
                      strokeDashoffset={strokeDashoffset}
                      className="transition-all duration-300"
                    />
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <span className="font-mono text-base font-semibold tabular-nums text-white leading-none">
                      {result.riskScore}
                    </span>
                    <span className="text-[9px] text-slate-400 leading-none mt-0.5">/ 100</span>
                  </div>
                </div>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <SeverityIndicator severity={result.severity} />
                    <span className="text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-xs text-slate-400">
                      {providerDisplayName(result.provider)}
                    </span>
                    {result.engineMode && (
                      <span className="text-[11px] font-medium text-violet-300 border border-violet-500/35 bg-violet-500/10 px-2 py-0.5 rounded-md">
                        {result.engineMode === 'deterministic_plus_gemini'
                          ? 'Rules + Gemini Review'
                          : 'Deterministic Rules'}
                      </span>
                    )}
                    {result.revisionNumber && result.revisionNumber > 1 && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-300 border border-blue-500/35 bg-blue-500/10 px-2 py-0.5 rounded-md">
                        <GitBranch className="h-3 w-3" aria-hidden="true" />
                        Revision #{result.revisionNumber} · Reassessed
                      </span>
                    )}
                  </div>
                  <h2 className="text-lg font-semibold text-white mt-1 leading-snug">
                    {result.category}
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                    {result.findings.length} finding{result.findings.length === 1 ? '' : 's'} ·{' '}
                    {result.dateLabel}, {result.timestamp}
                  </p>
                </div>
              </div>
            </div>

            {result.geminiSummary && (
              <div className="rounded-lg border border-violet-500/30 bg-violet-950/15 px-3.5 py-2.5 text-xs text-violet-100 leading-relaxed space-y-1">
                <p className="font-semibold text-violet-300 flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5" />
                  Contextual AI summary (consent-gated)
                </p>
                <p>{result.geminiSummary}</p>
              </div>
            )}

            <p className="text-[11.5px] text-slate-400 leading-relaxed">
              <span className={`font-medium ${severityAccentText(result.severity)}`}>
                Internal assessment score ({result.riskScore}/100):
              </span>{' '}
              Weighted by matched risk category count and severity. It is{' '}
              <strong className="text-slate-200 font-medium">not</strong> a probability of account
              suspension, enforcement, or provider action.
            </p>
          </div>

          <div className="p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-300">
                Detailed findings ({result.findings.length})
              </h3>
              {result.findings.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    const allOpen = result.findings.every((f) =>
                      expandedFindingIds.includes(f.id)
                    );
                    setExpandedFindingIds(allOpen ? [] : result.findings.map((f) => f.id));
                  }}
                  className="text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors"
                >
                  {result.findings.every((f) => expandedFindingIds.includes(f.id))
                    ? 'Collapse all'
                    : 'Expand all'}
                </button>
              )}
            </div>

            {result.findings.length === 0 ? (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/15 p-4 space-y-1.5">
                <div className="flex items-center gap-2 text-emerald-300 text-sm font-medium">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>No deterministic risk patterns matched</span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">{result.explanation}</p>
                <p className="text-xs text-slate-400 leading-relaxed pt-1">
                  Recommended action: {result.recommendedAction}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {result.findings.map((finding) => {
                  const isOpen = expandedFindingIds.includes(finding.id);
                  const findingClass = result.findingClasses?.[finding.id];
                  const findingSource = result.findingSources?.[finding.id] ?? 'deterministic';
                  return (
                    <article
                      key={finding.id}
                      className={`rounded-lg border transition-colors ${severityCardBorder(
                        finding.severity
                      )}`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleFinding(finding.id)}
                        aria-expanded={isOpen}
                        className="w-full text-left p-4 flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <SeverityIndicator severity={finding.severity} compact />
                            <span
                              className={`text-[11px] font-medium px-1.5 py-0.5 rounded border ${
                                findingSource === 'gemini_contextual'
                                  ? 'border-violet-500/40 bg-violet-950/35 text-violet-200'
                                  : 'border-blue-500/35 bg-blue-950/30 text-blue-200'
                              }`}
                            >
                              {findingSource === 'gemini_contextual'
                                ? 'AI Contextual Analysis (Gemini)'
                                : 'Deterministic Rule'}
                            </span>
                            {findingClass && (
                              <span className="text-[11px] font-medium text-slate-200 px-1.5 py-0.5 rounded bg-[#080E1C] border border-[#1C2942]">
                                {FINDING_CLASS_LABELS[findingClass] ?? findingClass}
                              </span>
                            )}
                            <span className="text-[11.5px] text-slate-400">
                              {finding.policyTopic}
                            </span>
                          </div>
                          <h4 className="text-sm font-semibold text-white leading-snug">
                            {finding.title}
                          </h4>
                          <p className="text-xs text-slate-300 leading-relaxed">
                            {finding.shortDescription}
                          </p>
                        </div>

                        <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-blue-300 shrink-0 whitespace-nowrap pt-0.5">
                          <span>{isOpen ? 'Hide details' : 'Show details'}</span>
                          {isOpen ? (
                            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </span>
                      </button>

                      {isOpen && (
                        <div className="px-4 pb-4 pt-3 border-t border-[#1C2942]/80 space-y-3 text-xs">
                          <div>
                            <p className="text-slate-400 font-medium mb-1">
                              Matched text / evidence ({finding.patternLabel})
                            </p>
                            <code className="block rounded-md bg-[#060B16] border border-[#1C2942] px-3 py-2 font-mono text-[12px] text-slate-100 break-all">
                              {finding.matchedText}
                            </code>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <p className="text-slate-400 font-medium mb-1">Why it matters</p>
                              <p className="text-slate-300 leading-relaxed">
                                {finding.whyItMatters}
                              </p>
                            </div>
                            <div>
                              <p className="text-slate-400 font-medium mb-1">
                                Recommended corrective action
                              </p>
                              <p className="text-slate-300 leading-relaxed">
                                {finding.recommendedAction}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#1C2942]/60">
                            <span className="text-slate-400">
                              Category:{' '}
                              <span className="text-slate-200">{finding.policyTopic}</span>
                            </span>
                            <a
                              href={finding.officialPortalUrl}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="inline-flex items-center gap-1 font-medium text-blue-400 hover:text-blue-300 transition-colors whitespace-nowrap"
                            >
                              <span>{finding.officialPortalLabel}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                            </a>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 5. SAFER ALTERNATIVE WORKSPACE */}
      <section
        aria-label="Safer alternative workspace"
        className="rounded-xl border border-[#1C2942] bg-[#0B1222] overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-[#17233A] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-white">Safer Prompt Assistant</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Compare your original prompt against a safer rewrite, copy it, or reassess immediately.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setCompareMode((m) => (m === 'side-by-side' ? 'stacked' : 'side-by-side'))
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#1C2942] bg-[#080E1C] hover:bg-[#10192D] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap"
            >
              {compareMode === 'side-by-side' ? (
                <AlignLeft className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Columns2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Compare prompts</span>
            </button>

            {isAuthenticated && result.dbId && (
              <button
                type="button"
                onClick={() => void handleGenerateAiSaferPrompt()}
                disabled={generatingSafer || submitting || !aiConsent}
                title={
                  aiConsent
                    ? 'Generate an AI-refined safer prompt with Gemini'
                    : 'Enable Gemini consent in the editor to unlock AI rewriting'
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-violet-500/45 bg-violet-950/30 hover:bg-violet-900/40 disabled:opacity-45 disabled:cursor-not-allowed text-xs font-medium text-violet-200 transition-colors whitespace-nowrap"
              >
                {generatingSafer ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{generatingSafer ? 'Refining...' : 'Refine with Gemini'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleReassessSafer}
              disabled={isSamePrompt || submitting || generatingSafer}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-45 disabled:cursor-not-allowed text-xs font-medium text-white transition-colors whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reassess safer prompt</span>
            </button>
          </div>
        </div>

        <div className="p-5 space-y-5">
          <div
            className={`grid grid-cols-1 ${
              compareMode === 'side-by-side' ? 'lg:grid-cols-2' : ''
            } gap-4`}
          >
            <div className="rounded-lg border border-[#1C2942] bg-[#060B16] p-4 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-xs font-medium text-slate-400">
                    {result.promptStored === false ? 'Redacted prompt preview' : 'Original prompt'}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyText(result.prompt, 'original')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-300 hover:text-white transition-colors"
                  >
                    {copiedOriginal ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedOriginal ? 'Copied' : 'Copy original'}</span>
                  </button>
                </div>
                <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-wrap break-words">
                  {result.prompt}
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-emerald-500/35 bg-[#071516] p-4 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-xs font-medium text-emerald-300">
                    Suggested safer alternative
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyText(result.saferAlternative, 'safer')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300 hover:text-emerald-200 transition-colors"
                  >
                    {copiedSafer ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedSafer ? 'Copied' : 'Copy safer alternative'}</span>
                  </button>
                </div>
                <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-wrap break-words">
                  {result.saferAlternative}
                </p>
              </div>
            </div>
          </div>

          {saferMeta && (
            <div className="rounded-lg border border-violet-500/30 bg-violet-950/15 p-3.5 space-y-2 text-xs">
              <p className="font-semibold text-violet-200 flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-violet-400" />
                AI-refined rewrite ({saferMeta.engineUsed})
              </p>
              {saferMeta.explanation && (
                <p className="text-slate-200 leading-relaxed">{saferMeta.explanation}</p>
              )}
              {saferMeta.keyChanges.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-slate-300">
                  {saferMeta.keyChanges.map((change, idx) => (
                    <li key={idx}>{change}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {result.conceptualDifferences.length > 0 && (
            <div className="pt-2">
              <h3 className="text-xs font-semibold text-slate-300 mb-2.5">
                Conceptual differences highlighted
              </h3>
              <div className="divide-y divide-[#17233A] rounded-lg border border-[#1C2942] bg-[#080E1C] overflow-hidden">
                {result.conceptualDifferences.map((diff, idx) => (
                  <div
                    key={`${diff.area}-${idx}`}
                    className="px-4 py-3 grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-4 text-xs items-center"
                  >
                    <span className="md:col-span-3 font-medium text-white">{diff.area}</span>
                    <span className="md:col-span-4 text-red-300/90">{diff.removedOrReframed}</span>
                    <span className="hidden md:flex md:col-span-1 justify-center text-slate-500">
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    <span className="md:col-span-4 text-emerald-300">{diff.saferApproach}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <p className="text-[11.5px] text-slate-400 flex items-start gap-2 leading-relaxed">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Rewriting only reduces detected patterns. It does not guarantee compliance with
              official provider policies.
            </span>
          </p>
        </div>
      </section>

      {/* 6 & 7. POLICY SOURCES + ASSESSMENT HISTORY */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <section
          aria-label="Policy sources and verification"
          className="xl:col-span-5 rounded-xl border border-[#1C2942] bg-[#0B1222] overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-[#17233A] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-violet-400 shrink-0" aria-hidden="true" />
              <div>
                <h2 className="text-[15px] font-semibold text-white">Policy Sources</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Official portals for manual review — no live auto-sync
                </p>
              </div>
            </div>
            {onNavigateLibrary && (
              <button
                type="button"
                onClick={onNavigateLibrary}
                className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap"
              >
                Open Library
              </button>
            )}
          </div>

          <div className="divide-y divide-[#17233A]">
            {result.topics.map((topic) => (
              <div key={topic.officialPortalUrl + topic.topic} className="p-5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-blue-300">
                    {providerDisplayName(result.provider)}
                  </span>
                  <span className="text-[11px] text-amber-300">{topic.verificationStatus}</span>
                </div>
                <h3 className="text-sm font-semibold text-white">{topic.topic}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">{topic.description}</p>
                <div className="pt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-500">{topic.lastVerifiedLabel}</span>
                  <a
                    href={topic.officialPortalUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1 font-medium text-blue-400 hover:text-blue-300 transition-colors whitespace-nowrap"
                  >
                    <span>{topic.officialPortalLabel}</span>
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </a>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section
          aria-label="Recent assessment history"
          className="xl:col-span-7 rounded-xl border border-[#1C2942] bg-[#0B1222] overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-[#17233A] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-blue-400 shrink-0" aria-hidden="true" />
              <div>
                <h2 className="text-[15px] font-semibold text-white">Assessment History</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {isAuthenticated
                    ? 'Persisted to your private PostgreSQL workspace'
                    : 'Local preview history (sign in to persist)'}
                </p>
              </div>
            </div>
            <span className="font-mono text-xs tabular-nums text-slate-400">
              {loadingHistory ? 'Loading...' : `${displayedHistory.length} total`}
            </span>
          </div>

          {historyError && (
            <div className="mx-5 mt-4 flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/20 px-3.5 py-2.5 text-xs text-red-200">
              <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
              <span>{historyError}</span>
            </div>
          )}

          {loadingHistory && displayedHistory.length === 0 ? (
            <div className="px-5 py-10 text-center text-sm text-slate-400 flex items-center justify-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-blue-400" />
              <span>Loading saved assessments...</span>
            </div>
          ) : displayedHistory.length === 0 ? (
            <div className="px-5 py-10 text-center text-sm text-slate-400">
              Run your first policy assessment above to populate history.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#17233A] text-xs font-medium text-slate-400">
                    <th className="py-3 px-5 whitespace-nowrap">Date &amp; time</th>
                    <th className="py-3 px-4 whitespace-nowrap">Provider</th>
                    <th className="py-3 px-4 whitespace-nowrap">Risk</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Findings</th>
                    <th className="py-3 px-5 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#17233A] text-[13px]">
                  {displayedHistory.slice(0, 12).map((item) => {
                    const isCurrent = item.id === result.id;
                    const isDeleting = item.dbId !== undefined && deletingId === item.dbId;
                    return (
                      <tr
                        key={item.id}
                        className={`transition-colors ${
                          isCurrent ? 'bg-[#111E37]' : 'hover:bg-[#10192D]/80'
                        }`}
                      >
                        <td className="py-3 px-5 font-mono text-xs tabular-nums text-slate-300 whitespace-nowrap">
                          <span>
                            {item.dateLabel} · {item.timestamp}
                          </span>
                          {item.revisionNumber && item.revisionNumber > 1 && (
                            <span className="ml-2 text-[10.5px] font-sans font-medium text-blue-300">
                              rev #{item.revisionNumber}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-200 whitespace-nowrap">
                          {providerShortName(item.provider)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <SeverityIndicator severity={item.severity} compact />
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          {item.findings.length}
                        </td>
                        <td className="py-3 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => handleViewHistoryItem(item)}
                              className="text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors"
                            >
                              {isCurrent ? 'Viewing' : 'View details'}
                            </button>
                            {isAuthenticated && item.dbId !== undefined && (
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => void handleDeleteHistoryItem(item)}
                                aria-label={`Delete assessment ${item.dbId}`}
                                className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-red-300 disabled:opacity-40 transition-colors"
                              >
                                {isDeleting ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

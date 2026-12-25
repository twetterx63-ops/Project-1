import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import {
  ArrowRight,
  TrendingUp,
  AlertTriangle,
  ShieldCheck,
  Activity,
  CheckCircle2,
  Circle,
  LogIn,
  FolderKanban,
  Upload,
  RefreshCw,
  Info,
  BarChart3,
} from 'lucide-react';
import {
  AgentActivity,
  DateRangeId,
  PageId,
  PolicyAlert,
  ProviderId,
  Workspace,
} from '../../types';
import {
  MODEL_SPEND_BREAKDOWN,
  MONTHLY_SPEND_SERIES,
  OVERVIEW_BASE_STATS,
  PROVIDER_SUMMARY_30D,
} from '../../data/mockData';
import { authFetch } from '../../lib/firebase';
import {
  formatCompactTokens,
  formatINR,
  formatNumber,
  providerDisplayName,
  providerShortName,
} from '../../utils/format';
import { DecisionIndicator, RiskIndicator } from '../ui/RiskIndicator';
import {
  AuthViewStatus,
  EnvironmentIndicator,
  FEATURE_STATUS_MAP,
  FeatureStatusLabel,
} from '../ui/FeatureStatus';
import { EmptyState, ErrorBanner, SkeletonBlock } from '../ui/StateViews';

interface OverviewPageProps {
  dateRange: DateRangeId;
  onChangeDateRange: (range: DateRangeId) => void;
  workspace: Workspace;
  connectedProvidersCount: number;
  monthlyBudget: number;
  alerts: PolicyAlert[];
  agentActivities: AgentActivity[];
  onNavigate: (page: PageId) => void;
  authStatus: AuthViewStatus;
  authError?: string;
  isAuthenticated?: boolean;
  onOpenAuth?: () => void;
  onRetryAuth?: () => void;
}

interface LiveUsageRecord {
  id: number;
  provider: ProviderId;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  recordedCostInr: number;
  usageDate: string;
  source?: string;
}

interface LiveOverviewPayload {
  assessmentsCount: number;
  highRiskCount: number;
  projectsCount: number;
  pendingApprovalsCount: number;
  budget: { monthlyCapInr: number };
  subscription: {
    planTier: string;
    assessmentsUsed: number;
    monthlyAssessmentLimit: number;
  };
  usageRecords: LiveUsageRecord[];
  recentAssessments: {
    id: number;
    provider: ProviderId;
    category: string;
    severity: string;
    riskScore: number;
    createdAt: string;
  }[];
  recentEvents: {
    id: number;
    agentName: string;
    actionSummary: string;
    detail: string;
    riskSeverity: string;
    decision: 'Allowed' | 'Review' | 'Blocked';
    createdAt: string;
  }[];
}

const DATE_OPTIONS: { id: DateRangeId; label: string; days: number }[] = [
  { id: '7d', label: '7 days', days: 7 },
  { id: '30d', label: '30 days', days: 30 },
  { id: '90d', label: '90 days', days: 90 },
];

const PROVIDER_META = [
  { id: 'openai' as const, name: 'OpenAI', color: '#3B82F6' },
  { id: 'anthropic' as const, name: 'Anthropic Claude', color: '#8B5CF6' },
  { id: 'gemini' as const, name: 'Google Gemini', color: '#10B981' },
];

function getCutoffDateIso(days: number): string {
  const dt = new Date();
  dt.setHours(0, 0, 0, 0);
  dt.setDate(dt.getDate() - (days - 1));
  return dt.toISOString().slice(0, 10);
}

function formatShortDate(iso: string): string {
  const parsed = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

export function OverviewPage({
  dateRange,
  onChangeDateRange,
  workspace,
  monthlyBudget,
  alerts,
  agentActivities,
  onNavigate,
  authStatus,
  authError,
  isAuthenticated = false,
  onOpenAuth,
  onRetryAuth,
}: OverviewPageProps) {
  const [live, setLive] = useState<LiveOverviewPayload | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveError, setLiveError] = useState('');
  const [hideOnboarding, setHideOnboarding] = useState(false);

  const isLive = isAuthenticated && authStatus === 'authenticated';

  const fetchLiveOverview = useCallback(async () => {
    if (!isLive) {
      setLive(null);
      setLiveError('');
      setLiveLoading(false);
      return;
    }
    setLiveLoading(true);
    setLiveError('');
    try {
      const res = await authFetch('/api/overview');
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body?.error || `Failed to load workspace overview (HTTP ${res.status}).`);
      }
      const data = (await res.json()) as LiveOverviewPayload;
      setLive(data);
    } catch (err) {
      setLiveError(
        err instanceof Error ? err.message : 'Unable to reach the Project 1 API. Please retry.'
      );
    } finally {
      setLiveLoading(false);
    }
  }, [isLive]);

  useEffect(() => {
    void fetchLiveOverview();
  }, [fetchLiveOverview]);

  const selectedRangeMeta = DATE_OPTIONS.find((d) => d.id === dateRange) ?? DATE_OPTIONS[1];
  const cutoffIso = useMemo(() => getCutoffDateIso(selectedRangeMeta.days), [selectedRangeMeta.days]);
  const periodLabel = `Last ${selectedRangeMeta.days} days`;

  const m = workspace.spendMultiplier;
  const base = OVERVIEW_BASE_STATS[dateRange];

  const allLiveUsage = live?.usageRecords ?? [];
  const filteredLiveUsage = useMemo(
    () => allLiveUsage.filter((r) => r.usageDate >= cutoffIso),
    [allLiveUsage, cutoffIso]
  );

  const liveRangeSpend = useMemo(
    () => filteredLiveUsage.reduce((s, r) => s + Number(r.recordedCostInr || 0), 0),
    [filteredLiveUsage]
  );
  const liveRangeTokens = useMemo(
    () =>
      filteredLiveUsage.reduce(
        (s, r) => s + Number(r.inputTokens || 0) + Number(r.outputTokens || 0),
        0
      ),
    [filteredLiveUsage]
  );

  const currentMonthPrefix = new Date().toISOString().slice(0, 7);
  const liveCurrentMonthSpend = useMemo(
    () =>
      allLiveUsage
        .filter((r) => r.usageDate.startsWith(currentMonthPrefix))
        .reduce((s, r) => s + Number(r.recordedCostInr || 0), 0),
    [allLiveUsage, currentMonthPrefix]
  );

  const effectiveBudget =
    isLive && live?.budget?.monthlyCapInr ? live.budget.monthlyCapInr : monthlyBudget;

  const totalSpend = isLive ? liveRangeSpend : Math.round(base.spend * m);
  const usageMetricCount = isLive ? filteredLiveUsage.length : Math.round(base.requests * m);
  const policyChecks = isLive ? live?.assessmentsCount ?? 0 : Math.round(base.policyChecks * m);
  const highCriticalCount = isLive ? live?.highRiskCount ?? 0 : Math.max(1, Math.round(base.warnings * m));
  const projectsMetricCount = isLive ? live?.projectsCount ?? 0 : 0;

  const capReferenceSpend = isLive ? liveCurrentMonthSpend : Math.round(base.forecastSpend * m);
  const budgetPct =
    effectiveBudget > 0 ? Math.min(140, Math.round((capReferenceSpend / effectiveBudget) * 100)) : 0;

  const spendSeries = useMemo(() => {
    if (isLive) {
      const map = new Map<
        string,
        { dateKey: string; label: string; openai: number; anthropic: number; gemini: number; total: number }
      >();
      for (const r of filteredLiveUsage) {
        const cur = map.get(r.usageDate) ?? {
          dateKey: r.usageDate,
          label: formatShortDate(r.usageDate),
          openai: 0,
          anthropic: 0,
          gemini: 0,
          total: 0,
        };
        const cost = Number(r.recordedCostInr || 0);
        cur[r.provider] += cost;
        cur.total += cost;
        map.set(r.usageDate, cur);
      }
      return Array.from(map.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
    }
    return MONTHLY_SPEND_SERIES[dateRange].map((p) => ({
      dateKey: p.label,
      label: p.label,
      openai: Math.round(p.openai * m),
      anthropic: Math.round(p.anthropic * m),
      gemini: Math.round(p.gemini * m),
      total: Math.round(p.total * m),
      forecast: p.forecast ? Math.round(p.forecast * m) : undefined,
    }));
  }, [isLive, filteredLiveUsage, dateRange, m]);

  const dateRangeSpanLabel = useMemo(() => {
    if (isLive && spendSeries.length > 0) {
      const first = spendSeries[0].label;
      const last = spendSeries[spendSeries.length - 1].label;
      return first === last ? `${first} (${periodLabel})` : `${first} – ${last} (${periodLabel})`;
    }
    return isLive ? `${periodLabel} · ${cutoffIso} to today` : `${periodLabel} · Sample demo series`;
  }, [isLive, spendSeries, periodLabel, cutoffIso]);

  const rangeFactor = dateRange === '7d' ? 0.255 : dateRange === '90d' ? 2.8 : 1;

  const providerData = useMemo(() => {
    if (isLive) {
      return PROVIDER_META.map((p) => {
        const recordsForProvider = filteredLiveUsage.filter((r) => r.provider === p.id);
        const spend = recordsForProvider.reduce((s, r) => s + Number(r.recordedCostInr || 0), 0);
        return {
          ...p,
          spend,
          recordCount: recordsForProvider.length,
          sharePercent: liveRangeSpend > 0 ? Math.round((spend / liveRangeSpend) * 100) : 0,
        };
      });
    }
    return PROVIDER_SUMMARY_30D.map((p) => ({
      ...p,
      spend: Math.round(p.spend * rangeFactor * m),
      recordCount: Math.round(p.requests * rangeFactor * m),
    }));
  }, [isLive, filteredLiveUsage, liveRangeSpend, rangeFactor, m]);

  const modelData = useMemo(() => {
    if (isLive) {
      return Array.from(
        filteredLiveUsage
          .reduce((map, r) => {
            const cur = map.get(r.model) ?? {
              model: r.model,
              shortName: r.model,
              spend: 0,
              color:
                r.provider === 'openai'
                  ? '#3B82F6'
                  : r.provider === 'anthropic'
                    ? '#8B5CF6'
                    : '#10B981',
            };
            cur.spend += Number(r.recordedCostInr || 0);
            map.set(r.model, cur);
            return map;
          }, new Map<string, { model: string; shortName: string; spend: number; color: string }>())
          .values()
      ).sort((a, b) => b.spend - a.spend);
    }
    return MODEL_SPEND_BREAKDOWN.map((item) => ({
      ...item,
      spend: Math.round(item.spend * rangeFactor * m),
      shortName: item.model.replace(' (demo)', ''),
    })).sort((a, b) => b.spend - a.spend);
  }, [isLive, filteredLiveUsage, rangeFactor, m]);

  const onboardingSteps: {
    id: string;
    label: string;
    actionLabel: string;
    done: boolean;
    page?: PageId;
    onAction?: () => void;
  }[] = [
    {
      id: 'connect',
      label: 'Connect and verify workspace',
      actionLabel: isLive ? 'Verified' : 'Sign in',
      done: isLive && Boolean(live),
      onAction: !isLive ? onOpenAuth : undefined,
    },
    {
      id: 'project',
      label: 'Create first project',
      actionLabel: 'Create project',
      done: (live?.projectsCount ?? 0) > 0,
      page: 'projects',
    },
    {
      id: 'assessment',
      label: 'Run first policy assessment',
      actionLabel: 'Assess prompt',
      done: (live?.assessmentsCount ?? 0) > 0,
      page: 'policy',
    },
    {
      id: 'usage',
      label: 'Import or record API usage',
      actionLabel: 'Add usage',
      done: allLiveUsage.length > 0,
      page: 'usage',
    },
    {
      id: 'governance',
      label: 'Explore agent governance simulation',
      actionLabel: 'Open simulator',
      done: (live?.recentEvents?.length ?? 0) > 0,
      page: 'agents',
    },
  ];
  const completedStepsCount = onboardingSteps.filter((s) => s.done).length;
  const allStepsDone = completedStepsCount === onboardingSteps.length;

  const isLoadingView = authStatus === 'loading' || (isLive && liveLoading && !live);

  return (
    <div className="w-full max-w-[1600px] mx-auto space-y-6">
      {/* Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <EnvironmentIndicator authStatus={authStatus} workspaceName={workspace.name} />
            <span className="text-slate-600" aria-hidden="true">·</span>
            <FeatureStatusLabel status={FEATURE_STATUS_MAP.overview.status} />
          </div>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1.5">
            AI Governance Overview
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-2xl">
            Monitor recorded API expenditure, policy assessments, and simulated governance activity
            across OpenAI, Anthropic Claude, and Google Gemini.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto shrink-0">
          {isLive && (
            <button
              type="button"
              onClick={() => void fetchLiveOverview()}
              disabled={liveLoading}
              aria-label="Refresh workspace metrics"
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[#353B46] bg-[#20242D] hover:bg-[#252A35] text-xs font-medium text-slate-300 hover:text-white transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 shrink-0 ${liveLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          )}
          {authStatus === 'signed-out' && onOpenAuth && (
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition-colors whitespace-nowrap"
            >
              <LogIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Sign in for Live Workspace</span>
            </button>
          )}
          <div
            className="inline-flex items-center p-1 rounded-lg bg-[#20242D] border border-[#353B46]"
            role="tablist"
            aria-label="Reporting period filter"
          >
            {DATE_OPTIONS.map((opt) => {
              const active = dateRange === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onChangeDateRange(opt.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    active ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Explicit Environment / Error Banners */}
      {authStatus === 'error' && (
        <ErrorBanner
          title="Authentication verification failed"
          message={
            authError ||
            'Could not verify your Firebase session with the Project 1 server. Live workspace metrics are hidden until verification succeeds.'
          }
          onRetry={onRetryAuth}
          retryLabel="Retry verification"
        />
      )}

      {authStatus === 'signed-out' && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/25 bg-amber-950/15 px-4 py-3 text-xs text-amber-100/90 leading-relaxed">
          <Info className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
          <p>
            <strong className="font-semibold text-amber-200">Demo Environment:</strong> Figures
            below are local sample data for preview only and do not represent live customer usage,
            billing, or policy scans. Sign in to view your private PostgreSQL-backed Live Workspace.
          </p>
        </div>
      )}

      {isLive && liveError && (
        <ErrorBanner
          title="Unable to load workspace metrics"
          message={liveError}
          onRetry={() => void fetchLiveOverview()}
          retryLabel="Retry loading"
        />
      )}

      {/* Getting Started Checklist (5 steps derived from real session/backend state) */}
      {isLive && live && !hideOnboarding && !allStepsDone && (
        <section
          aria-label="Getting Started Checklist"
          className="rounded-xl border border-[#243B64] bg-[#0B1426] p-5 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Getting Started Checklist</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {completedStepsCount} of {onboardingSteps.length} steps complete · Progress reflects
                saved PostgreSQL records in your workspace.
              </p>
            </div>
            <div className="flex items-center gap-4 shrink-0">
              <div className="w-28 h-1.5 rounded-full bg-[#16223A] overflow-hidden" aria-hidden="true">
                <div
                  className="h-full rounded-full bg-blue-500 transition-all duration-300"
                  style={{ width: `${(completedStepsCount / onboardingSteps.length) * 100}%` }}
                />
              </div>
              <button
                type="button"
                onClick={() => setHideOnboarding(true)}
                className="text-xs font-medium text-slate-400 hover:text-white transition-colors whitespace-nowrap"
              >
                Dismiss
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {onboardingSteps.map((step, idx) => (
              <div
                key={step.id}
                className={`flex flex-col justify-between gap-3 p-3.5 rounded-lg border transition-colors ${
                  step.done
                    ? 'border-emerald-500/30 bg-emerald-950/15'
                    : 'border-[#353B46] bg-[#171A21]'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {step.done ? (
                    <CheckCircle2
                      className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                  ) : (
                    <Circle
                      className="h-4 w-4 text-slate-600 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                  )}
                  <div className="min-w-0">
                    <p className="text-[11px] font-mono text-slate-500">Step {idx + 1}</p>
                    <p
                      className={`text-xs font-medium mt-0.5 leading-snug ${
                        step.done ? 'text-emerald-200' : 'text-slate-100'
                      }`}
                    >
                      {step.label}
                    </p>
                  </div>
                </div>

                {step.done ? (
                  <span className="text-[11px] font-medium text-emerald-400">Completed</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      if (step.page) onNavigate(step.page);
                      else if (step.onAction) step.onAction();
                    }}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-blue-400 hover:text-blue-300 transition-colors self-start"
                  >
                    <span>{step.actionLabel}</span>
                    <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Five Main KPI Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4" aria-label="Key metrics">
        {isLoadingView ? (
          [1, 2, 3, 4, 5].map((n) => (
            <div key={n} className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 space-y-3">
              <SkeletonBlock className="h-3.5 w-28" />
              <SkeletonBlock className="h-7 w-24" />
              <SkeletonBlock className="h-3 w-36" />
              <SkeletonBlock className="h-2.5 w-24" />
            </div>
          ))
        ) : (
          <>
            {/* 1. Recorded API expenditure */}
            <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 flex flex-col justify-between">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                <span>Recorded API expenditure</span>
                <TrendingUp className="h-3.5 w-3.5 text-blue-400 shrink-0" aria-hidden="true" />
              </div>
              <p className="text-2xl font-semibold font-mono tabular-nums text-white mt-2.5">
                {isLive && liveError ? '—' : formatINR(totalSpend)}
              </p>
              <div className="mt-2 space-y-0.5 text-[11px] text-slate-400">
                <p>{periodLabel}</p>
                <p className="text-slate-500">
                  {isLive ? 'Source: CSV & manual usage records' : 'Source: Sample demo dataset'}
                </p>
              </div>
            </div>

            {/* 2. API usage */}
            <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 flex flex-col justify-between">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                <span>API usage</span>
                <Activity className="h-3.5 w-3.5 text-violet-400 shrink-0" aria-hidden="true" />
              </div>
              <p className="text-2xl font-semibold font-mono tabular-nums text-white mt-2.5">
                {isLive && liveError ? '—' : formatNumber(usageMetricCount)}
              </p>
              <div className="mt-2 space-y-0.5 text-[11px] text-slate-400">
                <p>
                  {isLive
                    ? `${liveRangeTokens > 0 ? `${formatCompactTokens(liveRangeTokens)} tokens · ` : ''}${periodLabel}`
                    : `Requests (demo) · ${periodLabel}`}
                </p>
                <p className="text-slate-500">
                  {isLive ? 'Source: Recorded usage rows' : 'Source: Sample demo dataset'}
                </p>
              </div>
            </div>

            {/* 3. Policy assessments */}
            <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 flex flex-col justify-between">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                <span>Policy assessments</span>
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
              </div>
              <p className="text-2xl font-semibold font-mono tabular-nums text-white mt-2.5">
                {isLive && liveError ? '—' : formatNumber(policyChecks)}
              </p>
              <div className="mt-2 space-y-0.5 text-[11px] text-slate-400">
                <p>{isLive ? 'All time · Workspace total' : `Demo rule scans · ${periodLabel}`}</p>
                <p className="text-slate-500">
                  {isLive ? 'Source: Saved PostgreSQL scans' : 'Source: Sample demo dataset'}
                </p>
              </div>
            </div>

            {/* 4. High/Critical findings */}
            <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 flex flex-col justify-between">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                <span>High/Critical findings</span>
                <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" aria-hidden="true" />
              </div>
              <p className="text-2xl font-semibold font-mono tabular-nums text-amber-300 mt-2.5">
                {isLive && liveError ? '—' : formatNumber(highCriticalCount)}
              </p>
              <div className="mt-2 space-y-0.5 text-[11px] text-slate-400">
                <p>
                  {isLive ? 'All time · Rated High/Critical' : `Sample flags · ${periodLabel}`}
                </p>
                <p className="text-slate-500">
                  {isLive ? 'Source: Policy assessments table' : 'Source: Sample demo dataset'}
                </p>
              </div>
            </div>

            {/* 5. Workspace projects */}
            <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 flex flex-col justify-between">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                <span>Workspace projects</span>
                <FolderKanban className="h-3.5 w-3.5 text-blue-400 shrink-0" aria-hidden="true" />
              </div>
              <p className="text-2xl font-semibold font-mono tabular-nums text-white mt-2.5">
                {isLive && liveError ? '—' : isLive ? formatNumber(projectsMetricCount) : '—'}
              </p>
              <div className="mt-2 space-y-0.5 text-[11px] text-slate-400">
                <p>{isLive ? 'Active projects · Workspace total' : 'Requires Live Workspace'}</p>
                <p className="text-slate-500">
                  {isLive ? 'Source: PostgreSQL projects table' : 'Sign in to create projects'}
                </p>
              </div>
            </div>
          </>
        )}
      </section>

      {/* Main Charts Row */}
      <section className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Recorded AI Expenditure by Date */}
        <div className="xl:col-span-2 rounded-xl border border-[#353B46] bg-[#20242D] p-5 flex flex-col">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-[#2E3440]">
            <div>
              <h2 className="text-[15px] font-semibold text-white">
                {isLive
                  ? 'Recorded AI Expenditure by Date'
                  : 'Sample AI Expenditure Trend (Demo)'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {dateRangeSpanLabel} · INR across OpenAI, Anthropic Claude, and Google Gemini
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300 shrink-0">
              {PROVIDER_META.map((p) => (
                <span key={p.id} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span
                    className="h-2.5 w-2.5 rounded-xs shrink-0"
                    style={{ backgroundColor: p.color }}
                    aria-hidden="true"
                  />
                  <span>{p.id === 'anthropic' ? 'Anthropic' : p.id === 'gemini' ? 'Gemini' : 'OpenAI'}</span>
                </span>
              ))}
            </div>
          </div>

          {isLoadingView ? (
            <div className="h-72 flex flex-col justify-end gap-3 pt-6">
              <SkeletonBlock className="h-44 w-full" />
              <SkeletonBlock className="h-4 w-full" />
            </div>
          ) : spendSeries.length === 0 ? (
            <EmptyState
              icon={<BarChart3 className="h-5 w-5" aria-hidden="true" />}
              title={`No recorded usage in ${periodLabel.toLowerCase()}`}
              description="API usage data requires supported CSV imports or manual entries. Project 1 does not automatically pull live provider billing yet."
              action={
                <button
                  type="button"
                  onClick={() => onNavigate('usage')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition-colors"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Import CSV or add usage record</span>
                </button>
              }
            />
          ) : (
            <div className="h-72 w-full mt-4" aria-label="AI expenditure chart by date">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={spendSeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="pgOpenaiFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3B82F6" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#3B82F6" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="pgAnthropicFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#8B5CF6" stopOpacity={0.26} />
                      <stop offset="95%" stopColor="#8B5CF6" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="pgGeminiFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10B981" stopOpacity={0.22} />
                      <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#18243B" vertical={false} />
                  <XAxis
                    dataKey="label"
                    stroke="#64748B"
                    fontSize={12}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    stroke="#64748B"
                    fontSize={12}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v) => `₹${v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v}`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E172A',
                      border: '1px solid #3F4654',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#F1F5F9',
                    }}
                    formatter={(value: unknown, name: unknown) => {
                      const label =
                        name === 'openai'
                          ? 'OpenAI'
                          : name === 'anthropic'
                            ? 'Anthropic Claude'
                            : name === 'gemini'
                              ? 'Google Gemini'
                              : String(name);
                      return [formatINR(Number(value)), label];
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="openai"
                    name="openai"
                    stackId="1"
                    stroke="#3B82F6"
                    strokeWidth={2}
                    fill="url(#pgOpenaiFill)"
                  />
                  <Area
                    type="monotone"
                    dataKey="anthropic"
                    name="anthropic"
                    stackId="1"
                    stroke="#8B5CF6"
                    strokeWidth={2}
                    fill="url(#pgAnthropicFill)"
                  />
                  <Area
                    type="monotone"
                    dataKey="gemini"
                    name="gemini"
                    stackId="1"
                    stroke="#10B981"
                    strokeWidth={2}
                    fill="url(#pgGeminiFill)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}

          <p className="text-[11px] text-slate-500 mt-3 pt-3 border-t border-[#2E3440]">
            {isLive
              ? 'Note: API usage data requires supported CSV imports or manual entries in AI Usage Intelligence.'
              : 'Demo chart displays illustrative sample figures only. Sign in to track your own imported usage.'}
          </p>
        </div>

        {/* Provider Usage Breakdown */}
        <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 flex flex-col justify-between">
          <div>
            <div className="pb-4 border-b border-[#2E3440]">
              <h2 className="text-[15px] font-semibold text-white">Provider Usage Breakdown</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {isLive
                  ? `Share of recorded spend · ${periodLabel}`
                  : `Share of sample demo spend · ${periodLabel}`}
              </p>
            </div>

            {isLoadingView ? (
              <div className="h-44 flex items-center justify-center">
                <SkeletonBlock className="h-32 w-32 rounded-full" />
              </div>
            ) : providerData.every((p) => p.spend === 0) ? (
              <EmptyState
                compact
                icon={<Activity className="h-4 w-4" aria-hidden="true" />}
                title="No provider spend yet"
                description="Upload a CSV or log usage rows to compare OpenAI, Anthropic, and Gemini spend."
                action={
                  <button
                    type="button"
                    onClick={() => onNavigate('usage')}
                    className="text-xs font-medium text-blue-400 hover:text-blue-300"
                  >
                    Go to AI Usage Intelligence →
                  </button>
                }
              />
            ) : (
              <div className="h-44 w-full mt-3" aria-label="Provider usage share chart">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={providerData}
                      dataKey="spend"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={48}
                      outerRadius={70}
                      paddingAngle={3}
                      stroke="none"
                    >
                      {providerData.map((entry) => (
                        <Cell key={entry.id} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0E172A',
                        border: '1px solid #3F4654',
                        borderRadius: '8px',
                        fontSize: '12px',
                        color: '#F1F5F9',
                      }}
                      formatter={(val: unknown, name: unknown) => [formatINR(Number(val)), String(name)]}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            )}

            <div className="divide-y divide-[#2E3440] mt-1">
              {providerData.map((p) => (
                <div key={p.id} className="flex items-center justify-between py-2.5 text-sm">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="h-2.5 w-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: p.color }}
                      aria-hidden="true"
                    />
                    <span className="text-slate-200 truncate">{p.name}</span>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <span className="text-white text-[13px]">{formatINR(p.spend)}</span>
                    <span className="text-slate-500 text-[11.5px] ml-2">{p.sharePercent}%</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-4 pt-4 border-t border-[#2E3440]">
            <div className="flex items-center justify-between text-xs gap-2">
              <span className="text-slate-400">
                {isLive ? 'Current month cap' : 'Demo cap utilisation'}
              </span>
              <span className="font-mono tabular-nums text-white font-medium whitespace-nowrap">
                {formatINR(capReferenceSpend)} / {formatINR(effectiveBudget)}
              </span>
            </div>
            <div
              className="mt-2 h-2 rounded-full bg-[#16223A] overflow-hidden"
              role="progressbar"
              aria-valuenow={Math.min(100, budgetPct)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Monthly budget utilisation"
            >
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  budgetPct >= 90 ? 'bg-red-500' : budgetPct >= 75 ? 'bg-amber-500' : 'bg-blue-500'
                }`}
                style={{ width: `${Math.min(100, budgetPct)}%` }}
              />
            </div>
            <p className="text-[11.5px] text-slate-400 mt-2">
              {budgetPct >= 90
                ? 'Approaching or exceeding configured monthly cap.'
                : `${budgetPct}% of configured monthly budget.`}
            </p>
          </div>
        </div>
      </section>

      {/* Model spend + Recent Policy Assessments / Demo Alerts */}
      <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5">
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#2E3440]">
            <div>
              <h2 className="text-[15px] font-semibold text-white">Model-wise Expenditure</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {isLive
                  ? `Cost by model (INR) · ${periodLabel}`
                  : `Sample model spend (INR) · ${periodLabel}`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('usage')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors whitespace-nowrap"
            >
              <span>Deep dive</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          {isLoadingView ? (
            <div className="h-64 flex flex-col justify-center gap-3 pt-4">
              {[1, 2, 3, 4].map((n) => (
                <SkeletonBlock key={n} className="h-6 w-full" />
              ))}
            </div>
          ) : modelData.length === 0 ? (
            <EmptyState
              compact
              icon={<BarChart3 className="h-4 w-4" aria-hidden="true" />}
              title="No model expenditure yet"
              description="Model breakdown populates once you import or record API usage rows."
            />
          ) : (
            <div className="h-64 w-full mt-4" aria-label="Model-wise expenditure bar chart">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={modelData}
                  layout="vertical"
                  margin={{ top: 4, right: 20, left: 10, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#18243B" horizontal={false} />
                  <XAxis
                    type="number"
                    stroke="#64748B"
                    fontSize={11}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v) => `₹${v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v}`}
                  />
                  <YAxis
                    type="category"
                    dataKey="shortName"
                    stroke="#CBD5E1"
                    fontSize={11.5}
                    tickLine={false}
                    axisLine={false}
                    width={132}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E172A',
                      border: '1px solid #3F4654',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#F1F5F9',
                    }}
                    formatter={(value: unknown) => [formatINR(Number(value)), 'Spend']}
                  />
                  <Bar dataKey="spend" radius={[0, 4, 4, 0]} barSize={20}>
                    {modelData.map((entry) => (
                      <Cell key={entry.model} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5">
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#2E3440]">
            <div>
              <h2 className="text-[15px] font-semibold text-white">
                {isLive ? 'Recent Policy Assessments' : 'Sample Policy Alerts (Demo)'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {isLive
                  ? 'Most recent workspace scans saved in PostgreSQL'
                  : 'Illustrative signals from local demo rules'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('policy')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors whitespace-nowrap"
            >
              <span>Assess prompt</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="divide-y divide-[#2E3440] mt-1">
            {isLoadingView ? (
              <div className="py-4 space-y-4">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="space-y-2">
                    <SkeletonBlock className="h-3 w-40" />
                    <SkeletonBlock className="h-4 w-64" />
                  </div>
                ))}
              </div>
            ) : isLive ? (
              (live?.recentAssessments ?? []).length === 0 ? (
                <EmptyState
                  compact
                  icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}
                  title="No policy assessments yet"
                  description="Run your first prompt scan in Policy Intelligence to build assessment history."
                  action={
                    <button
                      type="button"
                      onClick={() => onNavigate('policy')}
                      className="text-xs font-medium text-blue-400 hover:text-blue-300"
                    >
                      Open Policy Intelligence →
                    </button>
                  }
                />
              ) : (
                (live?.recentAssessments ?? []).map((item) => (
                  <div key={item.id} className="py-3.5 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <RiskIndicator
                          level={
                            item.severity === 'Critical' || item.severity === 'High'
                              ? 'High'
                              : item.severity === 'Medium'
                                ? 'Medium'
                                : 'Low'
                          }
                        />
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="text-slate-400">{providerDisplayName(item.provider)}</span>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-slate-400">
                          {item.riskScore}/100
                        </span>
                      </div>
                      <p className="text-sm font-medium text-slate-100 mt-1">{item.category}</p>
                    </div>
                    <span className="text-[11.5px] font-mono tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                      {new Date(item.createdAt).toLocaleDateString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                      })}
                    </span>
                  </div>
                ))
              )
            ) : (
              alerts.map((alert) => (
                <div key={alert.id} className="py-3.5 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                      <RiskIndicator level={alert.risk} />
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="text-slate-400">{providerShortName(alert.provider)}</span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="text-slate-400">{alert.project}</span>
                    </div>
                    <p className="text-sm font-medium text-slate-100 mt-1">{alert.title}</p>
                    <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">{alert.summary}</p>
                  </div>
                  <span className="text-[11.5px] font-mono tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                    {alert.timestamp}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      {/* Recent Agent Activity */}
      <section className="rounded-xl border border-[#353B46] bg-[#20242D] overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-4 border-b border-[#2E3440]">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-[15px] font-semibold text-white">
                Recent Agent Governance Events
              </h2>
              <FeatureStatusLabel status="beta" compact />
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Simulated test events evaluated against workspace rules — not live external agent
              monitoring or blocking.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('agents')}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors whitespace-nowrap shrink-0"
          >
            <span>Open simulator</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#2E3440] text-xs font-medium text-slate-400">
                <th scope="col" className="py-3 px-5 whitespace-nowrap">Agent</th>
                <th scope="col" className="py-3 px-4 whitespace-nowrap">Simulated action</th>
                <th scope="col" className="py-3 px-4 whitespace-nowrap">Risk</th>
                <th scope="col" className="py-3 px-4 whitespace-nowrap">Status</th>
                <th scope="col" className="py-3 px-5 text-right whitespace-nowrap">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#2E3440] text-[13px]">
              {isLoadingView ? (
                <tr>
                  <td colSpan={5} className="py-6 px-5">
                    <div className="space-y-3">
                      <SkeletonBlock className="h-4 w-full" />
                      <SkeletonBlock className="h-4 w-5/6" />
                    </div>
                  </td>
                </tr>
              ) : isLive ? (
                (live?.recentEvents ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-xs text-slate-400">
                      No simulated agent events submitted yet. Test rules inside Agent Governance.
                    </td>
                  </tr>
                ) : (
                  (live?.recentEvents ?? []).map((ev) => (
                    <tr key={ev.id} className="hover:bg-[#252A35]/80 transition-colors">
                      <td className="py-3 px-5 font-medium text-white whitespace-nowrap">
                        {ev.agentName}
                      </td>
                      <td className="py-3 px-4 text-slate-300">
                        <div>{ev.actionSummary}</div>
                        <div className="text-xs text-slate-500 font-mono truncate max-w-xs">
                          {ev.detail}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <RiskIndicator
                          level={
                            ev.riskSeverity === 'Critical' || ev.riskSeverity === 'High'
                              ? 'High'
                              : ev.riskSeverity === 'Medium'
                                ? 'Medium'
                                : 'Low'
                          }
                        />
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <DecisionIndicator decision={ev.decision} />
                      </td>
                      <td className="py-3 px-5 text-right font-mono text-xs tabular-nums text-slate-400 whitespace-nowrap">
                        {new Date(ev.createdAt).toLocaleString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                    </tr>
                  ))
                )
              ) : (
                agentActivities.slice(0, 5).map((item) => (
                  <tr key={item.id} className="hover:bg-[#252A35]/80 transition-colors">
                    <td className="py-3 px-5 font-medium text-white whitespace-nowrap">
                      {item.agentName}
                    </td>
                    <td className="py-3 px-4 text-slate-300">
                      <div>{item.action}</div>
                      <div className="text-xs text-slate-500 font-mono truncate max-w-xs">
                        {item.detail}
                      </div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <RiskIndicator level={item.risk} />
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <DecisionIndicator decision={item.status} />
                    </td>
                    <td className="py-3 px-5 text-right font-mono text-xs tabular-nums text-slate-400 whitespace-nowrap">
                      {item.timestamp}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <p className="text-xs text-slate-500 leading-relaxed">
        Project 1 does not prevent account bans, guarantee compliance, predict provider enforcement
        decisions, or access private provider enforcement systems.
      </p>
    </div>
  );
}

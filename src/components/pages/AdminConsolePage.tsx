import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpen,
  Bot,
  Cpu,
  CreditCard,
  Database,
  FileSpreadsheet,
  FolderOpen,
  HeartPulse,
  Plug,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Users,
  Wrench,
} from 'lucide-react';
import { authFetch } from '../../lib/firebase';
import { PageId } from '../../types';
import { formatINR } from '../../utils/format';
import { AdminApiManagementSection } from '../settings/AdminApiManagementSection';
import { AiProviderConfigSection } from '../settings/AiProviderConfigSection';
import { ConnectedProvidersSection } from '../settings/ConnectedProvidersSection';
import { BusinessModelPage } from './BusinessModelPage';

type AdminTabId =
  | 'overview'
  | 'api-management'
  | 'refinement-intelligence'
  | 'customer-intelligence'
  | 'plans-pricing'
  | 'business-intelligence'
  | 'development-tools'
  | 'system-health';

interface SessionSubscription {
  planTier: 'starter' | 'professional' | 'business';
  billingCycle: 'monthly' | 'annual';
  monthlyAssessmentLimit: number;
  assessmentsUsed: number;
  monthlyUsageRecordLimit: number;
  usageRecordsUsed: number;
  maxProjects: number;
  status: string;
}

interface ProviderBucket {
  successCount: number;
  failedCount: number;
  attemptsWithUnknownUsage: number;
  inputTokensReported: number | null;
  inputTokensEstimated: number | null;
  outputTokensReported: number | null;
  outputTokensEstimated: number | null;
  reasoningTokensReported: number | null;
  failedInputTokensEstimated: number | null;
  failedOutputTokensEstimated: number | null;
  estimatedNeurons: number | null;
}

interface AdminMetricsResponse {
  persistenceMode: string;
  durableAccounting?: {
    ready: boolean;
    flagEnabled: boolean;
    dbConnected: boolean;
    schemaVerified: boolean;
    schemaVersion: string | null;
    missingTables: string[];
    reason: string;
    checkedAtIso: string;
  };
  freeOnlyMode: boolean;
  policyGeminiAllowed: boolean;
  metrics: {
    sinceIso: string;
    persistenceMode: string;
    containsPromptContent: boolean;
    totalSubmissions: number;
    successfulRefinements: number;
    externalResultsDelivered?: number;
    externalResultsRejected?: number;
    adminDiagnosticsCount?: number;
    localFallbackCount: number;
    validationFailureCount: number;
    constraintFailureCount: number;
    routingDecisions: {
      NO_CHANGE_REQUIRED: number;
      LOCAL_REFINEMENT: number;
      CLARIFICATION_REQUIRED: number;
      AI_REFINEMENT_REQUIRED: number;
    };
    executionCounts: {
      local: number;
      externalAi: number;
    };
    efficiencyOutcomes?: {
      already_clear: number;
      local_refinement: number;
      bivia_decision: number;
      generative_ai: number;
      clarification_required: number;
    };
    localProcessingRatioPct: number | null;
    externalAiProcessingRatioPct: number | null;
    externalGenerationRatioPct?: number | null;
    biviaDecisionRatioPct?: number | null;
    localOutcomeRatioPct?: number | null;
    providerAttempts: {
      cloudflareSuccess: number;
      cloudflareFailed: number;
      groqSuccess: number;
      groqFailed: number;
    };
    providerDetails: {
      cloudflare: ProviderBucket;
      groq: ProviderBucket;
    };
    tokenTotals: {
      externalInputActual: number;
      externalOutputActual: number;
      externalInputEstimated: number;
      externalOutputEstimated: number;
      externalRefinementsCounted: number;
    };
    avgTokensPerExternalRefinement: number | null;
    avgTokensPerRefinement?: number | null;
    tokenOverheadComparison: {
      baselineAvgSystemTokens: number;
      currentAvgSystemTokens: number;
      estimatedReductionPct: number;
      source: string;
    };
    measuredUsage?: {
      source: string;
      totalOutcomes: number;
      localOnlyOutcomes: number;
      biviaDecisionOutcomes: number;
      generativeAiOutcomes: number;
      externalInputReported: number;
      externalOutputReported: number;
      externalRefinementsCounted: number;
      avgTokensPerRefinement: number | null;
      operatingCostInr: number | null;
      operatingCostStatus: string;
    };
    estimatedSavings?: {
      source: string;
      baselineAvgSystemTokens: number;
      currentAvgSystemTokens: number;
      estimatedInstructionReductionPct: number;
      estimatedExternalInputTokens: number;
      estimatedExternalOutputTokens: number;
      note: string;
    };
    estimatedOperatingCostInr: number | null;
    clientReportedEngagement: {
      refinement_completed: number;
      copy: number;
      edit: number;
      compare: number;
      return_visit: number;
    };
    languageCounts: {
      en: number;
      ta: number;
      mixed_ta_en: number;
      other: number;
    };
  };
  providers: {
    freeOnly: boolean;
    fallbackEnabled: boolean;
    cloudflare: {
      enabled: boolean;
      tokenConfigured: boolean;
      accountIdConfigured: boolean;
      model: string;
      freePlanConfirmed: boolean;
      dailyNeuronCap: number;
      officialDailyFreeNeurons: number;
      dailyRequestCap: number;
    };
    groq: {
      enabled: boolean;
      keyConfigured: boolean;
      model: string;
      dailyRequestCap: number;
    };
    userLimits: {
      devMonthlyLimit: number;
      perUserRpm: number;
    };
  };
  providerHealth: {
    cloudflare: {
      state: string;
      detail: string;
      model: string;
      cooldownUntilIso: string | null;
      resetAtIso: string | null;
    };
    groq: {
      state: string;
      detail: string;
      model: string;
      cooldownUntilIso: string | null;
      resetAtIso: string | null;
    };
  };
  providerQuotas: {
    cloudflare: {
      dayKey: string;
      requestsUsed: number;
      dailyRequestCap: number;
      remainingRequests: number;
      unitsUsed: number;
      unitsLabel: string;
      dailyUnitCap: number;
      remainingUnits: number;
      officialDailyFreeNeurons: number;
      dailyExhausted: boolean;
      resetAtIso: string;
      usageSource: string;
    };
    groq: {
      dayKey: string;
      requestsUsed: number;
      dailyRequestCap: number;
      remainingRequests: number;
      unitsUsed: number;
      unitsLabel: string;
      dailyUnitCap: number;
      remainingUnits: number;
      dailyExhausted: boolean;
      resetAtIso: string;
      usageSource: string;
    };
  };
  customerIntelligence: {
    source: string;
    registeredUsers: number | null;
    activeUsers24h: number | null;
    activeUsers7d: number | null;
    freePlanUsers: number | null;
    completedRefinementsDb: number | null;
    dailyUsageDb: {
      dayKey: string;
      provider: string;
      model: string;
      requestsUsed: number;
      inputTokensTotal: number;
      outputTokensTotal: number;
      rateLimitHits: number;
      providerLimitRequests: number | null;
      providerRemainingRequests: number | null;
      providerLimitTokens: number | null;
      providerRemainingTokens: number | null;
      providerResetRequests: string | null;
      providerResetTokens: string | null;
    } | null;
    monthlyUsageDb: {
      periodKey: string;
      totalRefinementsUsed: number;
      totalInputTokens: number;
      totalOutputTokens: number;
      activeUsersInPeriod: number;
    } | null;
    returningUsers: number | null;
    explicitCustomerFeedback: number | null;
    advancedFeatureInterest: number | null;
    conversionRatePct: number | null;
    uncollectedReason: string;
  };
  adminDevAllowance?: {
    enabled: boolean;
    monthlyRefinementLimit: number;
    maxConfigurableLimit: number;
    appliesOnlyToVerifiedAdmins: boolean;
    resetsHistoricalUsage: boolean;
    modifiesCustomerEntitlements: boolean;
  };
}

interface AdminConsolePageProps {
  isAuthenticated?: boolean;
  subscription?: SessionSubscription | null;
  onRefreshSession?: () => void;
  onNavigate?: (page: PageId) => void;
  onNotify?: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

// Aligned with server PLAN_ENTITLEMENTS in src/server/seedData.ts (admin evaluation only)
const ADMIN_PREVIEW_PLANS = [
  {
    id: 'starter' as const,
    name: 'Starter',
    price: 499,
    assessments: 50,
    usageRows: 250,
    projects: 3,
  },
  {
    id: 'professional' as const,
    name: 'Professional',
    price: 999,
    assessments: 250,
    usageRows: 1500,
    projects: 10,
  },
  {
    id: 'business' as const,
    name: 'Business',
    price: 2999,
    assessments: 1500,
    usageRows: 10000,
    projects: 50,
  },
];

const DEVELOPMENT_TOOLS: {
  id: PageId;
  label: string;
  description: string;
  status: string;
  icon: typeof Sparkles;
}[] = [
  {
    id: 'prompt-intelligence',
    label: 'Advanced Prompt Workspace',
    description: 'Full refinement studio and offline prompt builder for internal testing.',
    status: 'Internal',
    icon: Sparkles,
  },
  {
    id: 'agents',
    label: 'Agent Governance',
    description: 'Legacy workspace rules and simulated approval queue.',
    status: 'Legacy preview',
    icon: Bot,
  },
  {
    id: 'integrations',
    label: 'Integrations Catalog',
    description: 'Preview optional provider connection workflows.',
    status: 'Preview',
    icon: Plug,
  },
  {
    id: 'library',
    label: 'Policy Library',
    description: 'Official AI provider usage policy references.',
    status: 'Reference',
    icon: BookOpen,
  },
  {
    id: 'knowledge',
    label: 'Knowledge Files',
    description: 'Workspace document library (planned backend storage).',
    status: 'Planned',
    icon: FolderOpen,
  },
  {
    id: 'important-prompts',
    label: 'Important Prompts',
    description: 'Pinned prompt collection (planned backend storage).',
    status: 'Planned',
    icon: Sparkles,
  },
];

function formatNullableCount(value: number | null | undefined, fallback = 'Not reported'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return value.toLocaleString();
}

function formatNullablePct(value: number | null | undefined, fallback = 'No data yet'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return `${value.toFixed(1)}%`;
}

function formatUtcTime(iso: string | null | undefined): string {
  if (!iso) return 'Not available';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not available';
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function computeValidRatioPct(used: number, cap: number): number | null {
  if (!Number.isFinite(used) || !Number.isFinite(cap) || cap <= 0 || used < 0) return null;
  return Math.min(100, Math.round((used / cap) * 100));
}

const TABS: { id: AdminTabId; label: string; icon: typeof Activity }[] = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'api-management', label: 'API Management', icon: Cpu },
  { id: 'refinement-intelligence', label: 'Refinement Intelligence', icon: ShieldCheck },
  { id: 'customer-intelligence', label: 'Customer Intelligence', icon: Users },
  { id: 'plans-pricing', label: 'Plans & Pricing', icon: CreditCard },
  { id: 'business-intelligence', label: 'Business Intelligence', icon: TrendingUp },
  { id: 'development-tools', label: 'Development Tools', icon: Wrench },
  { id: 'system-health', label: 'System Health', icon: HeartPulse },
];

export function AdminConsolePage({
  isAuthenticated = true,
  subscription = null,
  onRefreshSession,
  onNavigate,
  onNotify,
}: AdminConsolePageProps) {
  const [activeTab, setActiveTab] = useState<AdminTabId>('overview');
  const [data, setData] = useState<AdminMetricsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>('');
  const [accessDenied, setAccessDenied] = useState(false);
  const [switchingPlan, setSwitchingPlan] = useState<string | null>(null);

  const loadMetrics = useCallback(async () => {
    setLoading(true);
    setError('');
    setAccessDenied(false);
    try {
      const res = await authFetch('/api/admin/intelligence-metrics');
      if (res.status === 401 || res.status === 403) {
        setAccessDenied(true);
        setData(null);
        setError('Verified administrator access is required to view this console.');
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error || `Failed to load administrator metrics (HTTP ${res.status}).`);
        return;
      }
      const payload = (await res.json()) as AdminMetricsResponse;
      setData(payload);
    } catch {
      setError('Could not reach the server to load administrator metrics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMetrics();
  }, [loadMetrics]);

  const handleSwitchPlan = async (tier: 'starter' | 'professional' | 'business') => {
    if (!isAuthenticated) return;
    setSwitchingPlan(tier);
    try {
      const res = await authFetch('/api/subscription', {
        method: 'PATCH',
        body: JSON.stringify({ planTier: tier }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        onNotify?.('Plan switch failed', body.error || 'Could not update preview tier.', 'danger');
        return;
      }
      onRefreshSession?.();
      onNotify?.(
        `Switched evaluation plan to ${tier}`,
        'Entitlements updated for admin testing (no real charges applied).',
        'success'
      );
    } finally {
      setSwitchingPlan(null);
    }
  };

  const totalExternalCalls = data
    ? data.metrics.providerAttempts.cloudflareSuccess + data.metrics.providerAttempts.groqSuccess
    : 0;

  // Never show unknown or unmeasured spending as zero
  const operatingCostDisplay = (() => {
    if (!data) return { value: '—', hint: 'Loading' };
    const cost = data.metrics.estimatedOperatingCostInr;
    if (typeof cost !== 'number' || !Number.isFinite(cost)) {
      return { value: 'Not reported', hint: 'Billing ledger not connected' };
    }
    if (cost === 0 && totalExternalCalls === 0) {
      return { value: 'Not reported', hint: 'No external calls recorded this session' };
    }
    if (cost === 0) {
      return { value: 'Free tier (est.)', hint: 'Session-only · invoices not imported' };
    }
    return {
      value: `₹${cost.toFixed(2)}`,
      hint: 'Session-only estimate · invoices not imported',
    };
  })();

  const totalEngagementEvents = data
    ? data.metrics.clientReportedEngagement.copy +
      data.metrics.clientReportedEngagement.edit +
      data.metrics.clientReportedEngagement.compare +
      data.metrics.clientReportedEngagement.return_visit
    : 0;

  const dbConnected =
    data !== null &&
    (data.customerIntelligence.registeredUsers !== null ||
      data.customerIntelligence.completedRefinementsDb !== null);

  return (
    <div className="w-full max-w-[1600px] mx-auto py-2 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#2E3440] pb-5">
        <div className="space-y-1 max-w-3xl">
          <h1 className="text-[26px] sm:text-[28px] font-semibold tracking-tight text-[#E8ECF3]">
            Admin Console
          </h1>
          <p className="text-[15px] text-[#A9B1C0] leading-relaxed">
            Operations, provider quotas, refinement quality, customer metrics, plan testing,
            internal tools, and system health. No prompt content or credentials are displayed here.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadMetrics()}
            disabled={loading}
            className="inline-flex items-center gap-2 h-10 px-3.5 rounded-lg border border-[#353B46] bg-[#20242D] hover:bg-[#282D38] text-[13.5px] font-medium text-[#E8ECF3] disabled:opacity-60 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Honest session-only persistence notice */}
      <div className="rounded-xl border border-amber-500/35 bg-amber-950/15 px-4 py-3 flex items-start gap-2.5 text-[13.5px] text-amber-100">
        <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-1" aria-hidden="true" />
        <p className="leading-relaxed">
          <strong className="font-semibold text-amber-200">Session-only analytics:</strong> In-memory
          routing, quality, and provider counters reset whenever the server restarts until the
          proposed persistent accounting migration is approved and applied. Database-backed account
          totals are labelled separately.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className={`rounded-xl border px-4 py-3.5 text-[14px] ${
            accessDenied
              ? 'border-red-500/40 bg-red-950/20 text-red-200'
              : 'border-amber-500/40 bg-amber-950/20 text-amber-200'
          }`}
        >
          {error}
        </div>
      )}

      {/* 8-Section Navigation Bar */}
      {!accessDenied && (
        <nav
          aria-label="Admin console sections"
          className="flex gap-1 overflow-x-auto border-b border-[#2E3440] pb-px"
        >
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-[13.5px] font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'border-[#5687ED] text-[#E8ECF3]'
                    : 'border-transparent text-[#8690A2] hover:text-[#E8ECF3]'
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-[#5687ED]' : ''}`} aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {loading && !data && (
        <div className="rounded-xl border border-[#2E3440] bg-[#171A21] p-10 text-center text-[14px] text-[#8690A2]">
          Loading administrator metrics...
        </div>
      )}

      {/* 1. OVERVIEW */}
      {data && !accessDenied && activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <MetricCard
              label="Total refinements (session)"
              value={data.metrics.successfulRefinements.toLocaleString()}
              hint={`${data.metrics.totalSubmissions.toLocaleString()} total submissions since ${formatUtcTime(data.metrics.sinceIso)}`}
            />
            <MetricCard
              label="Registered / active users (7d)"
              value={
                data.customerIntelligence.registeredUsers !== null
                  ? `${data.customerIntelligence.registeredUsers.toLocaleString()} / ${formatNullableCount(data.customerIntelligence.activeUsers7d, '—')}`
                  : 'DB unavailable'
              }
              hint={
                data.customerIntelligence.activeUsers24h !== null
                  ? `${data.customerIntelligence.activeUsers24h} active in last 24h (DB)`
                  : 'Database authoritative'
              }
            />
            <MetricCard
              label="Local processing"
              value={formatNullablePct(data.metrics.localProcessingRatioPct)}
              hint={`${data.metrics.executionCounts.local.toLocaleString()} local executions · ${data.metrics.routingDecisions.NO_CHANGE_REQUIRED} already clear`}
            />
            <MetricCard
              label="External AI processing"
              value={formatNullablePct(data.metrics.externalAiProcessingRatioPct)}
              hint={`${data.metrics.executionCounts.externalAi.toLocaleString()} external executions (session)`}
            />
            <MetricCard
              label="Estimated operating cost"
              value={operatingCostDisplay.value}
              hint={operatingCostDisplay.hint}
            />
            <MetricCard
              label="Quota consumption (today)"
              value={`${data.providerQuotas.cloudflare.requestsUsed} CF · ${data.providerQuotas.groq.requestsUsed} Groq`}
              hint={`Internal caps: ${data.providerQuotas.cloudflare.dailyRequestCap} CF / ${data.providerQuotas.groq.dailyRequestCap} Groq req/day`}
            />
            <MetricCard
              label="Refinement quality flags"
              value={(
                data.metrics.constraintFailureCount + data.metrics.validationFailureCount
              ).toLocaleString()}
              hint={`${data.metrics.localFallbackCount.toLocaleString()} safe local fallbacks · ${data.metrics.routingDecisions.CLARIFICATION_REQUIRED} clarifications`}
            />
            <MetricCard
              label="Customer engagement (session)"
              value={totalEngagementEvents.toLocaleString()}
              hint="Client-reported copy, edit, compare & return visits"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
            <ProviderQuotaSummaryCard
              title="Primary · Cloudflare Workers AI"
              model={data.providerHealth.cloudflare.model}
              state={data.providerHealth.cloudflare.state}
              requestsUsed={data.providerQuotas.cloudflare.requestsUsed}
              dailyRequestCap={data.providerQuotas.cloudflare.dailyRequestCap}
              unitsUsed={data.providerQuotas.cloudflare.unitsUsed}
              dailyUnitCap={data.providerQuotas.cloudflare.dailyUnitCap}
              unitsLabel="Est. neurons / day"
              resetAtIso={data.providerQuotas.cloudflare.resetAtIso}
            />
            <ProviderQuotaSummaryCard
              title="Secondary · Groq"
              model={data.providerHealth.groq.model}
              state={data.providerHealth.groq.state}
              requestsUsed={data.providerQuotas.groq.requestsUsed}
              dailyRequestCap={data.providerQuotas.groq.dailyRequestCap}
              unitsUsed={null}
              dailyUnitCap={null}
              unitsLabel=""
              resetAtIso={data.providerQuotas.groq.resetAtIso}
            />
          </div>

          <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                  Pending metrics (not collected yet)
                </h2>
                <p className="text-[14px] text-[#A9B1C0] leading-relaxed">
                  Persistent storage or feedback capture is required before real values can be
                  reported for:
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('business-intelligence')}
                className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[#5687ED] hover:text-[#7BA3F2] whitespace-nowrap"
              >
                <span>Open Business Intelligence</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-1.5 text-[13.5px] text-[#8690A2] pt-1">
              <li>Returning users cohort</li>
              <li>Explicit customer feedback</li>
              <li>Advanced-feature interest</li>
              <li>Plan conversion rate</li>
              <li>Durable per-provider token history</li>
              <li>Imported provider invoice spend</li>
            </ul>
          </section>
        </div>
      )}

      {/* 2. API MANAGEMENT */}
      {data && !accessDenied && activeTab === 'api-management' && (
        <div className="space-y-6">
          <AdminApiManagementSection />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
            <ProviderUsageCard
              title="Primary · Cloudflare Workers AI"
              model={data.providerHealth.cloudflare.model}
              healthState={data.providerHealth.cloudflare.state}
              healthDetail={data.providerHealth.cloudflare.detail}
              cooldownUntilIso={data.providerHealth.cloudflare.cooldownUntilIso}
              requestsUsed={data.providerQuotas.cloudflare.requestsUsed}
              dailyRequestCap={data.providerQuotas.cloudflare.dailyRequestCap}
              remainingRequests={data.providerQuotas.cloudflare.remainingRequests}
              unitsUsed={data.providerQuotas.cloudflare.unitsUsed}
              dailyUnitCap={data.providerQuotas.cloudflare.dailyUnitCap}
              unitsLabel="Est. neurons / day"
              unitsValue={`${data.providerQuotas.cloudflare.unitsUsed.toLocaleString()} / ${data.providerQuotas.cloudflare.dailyUnitCap.toLocaleString()} (official free: ${data.providerQuotas.cloudflare.officialDailyFreeNeurons.toLocaleString()})`}
              resetAtIso={data.providerQuotas.cloudflare.resetAtIso}
              bucket={data.metrics.providerDetails.cloudflare}
              showNeurons
            />
            <ProviderUsageCard
              title="Secondary · Groq"
              model={data.providerHealth.groq.model}
              healthState={data.providerHealth.groq.state}
              healthDetail={data.providerHealth.groq.detail}
              cooldownUntilIso={data.providerHealth.groq.cooldownUntilIso}
              requestsUsed={data.providerQuotas.groq.requestsUsed}
              dailyRequestCap={data.providerQuotas.groq.dailyRequestCap}
              remainingRequests={data.providerQuotas.groq.remainingRequests}
              unitsUsed={data.providerQuotas.groq.requestsUsed}
              dailyUnitCap={data.providerQuotas.groq.dailyUnitCap}
              unitsLabel="Daily request allowance"
              unitsValue={`${data.providerQuotas.groq.requestsUsed.toLocaleString()} / ${data.providerQuotas.groq.dailyUnitCap.toLocaleString()}`}
              resetAtIso={data.providerQuotas.groq.resetAtIso}
              bucket={data.metrics.providerDetails.groq}
              showNeurons={false}
            />
          </div>

          <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                Database-recorded usage vs session estimates
              </h2>
              <span className="text-[13px] text-[#8690A2] tabular-nums">
                Avg tokens / external refinement:{' '}
                {formatNullableCount(data.metrics.avgTokensPerExternalRefinement, 'No data yet')}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13.5px]">
                <thead className="text-[#8690A2] border-b border-[#2E3440]">
                  <tr>
                    <th className="py-2.5 pr-4 font-medium">Window</th>
                    <th className="py-2.5 pr-4 font-medium">Source</th>
                    <th className="py-2.5 pr-4 font-medium">Requests</th>
                    <th className="py-2.5 pr-4 font-medium">Input tokens</th>
                    <th className="py-2.5 pr-4 font-medium">Output tokens</th>
                    <th className="py-2.5 font-medium">Reset / Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2E3440] text-[#E8ECF3]">
                  <tr>
                    <td className="py-3 pr-4">Today ({data.providerQuotas.cloudflare.dayKey})</td>
                    <td className="py-3 pr-4 text-[#A9B1C0]">Database (legacy shared row)</td>
                    <td className="py-3 pr-4 tabular-nums">
                      {data.customerIntelligence.dailyUsageDb
                        ? data.customerIntelligence.dailyUsageDb.requestsUsed.toLocaleString()
                        : 'Not reported'}
                    </td>
                    <td className="py-3 pr-4 tabular-nums">
                      {data.customerIntelligence.dailyUsageDb
                        ? data.customerIntelligence.dailyUsageDb.inputTokensTotal.toLocaleString()
                        : 'Not reported'}
                    </td>
                    <td className="py-3 pr-4 tabular-nums">
                      {data.customerIntelligence.dailyUsageDb
                        ? data.customerIntelligence.dailyUsageDb.outputTokensTotal.toLocaleString()
                        : 'Not reported'}
                    </td>
                    <td className="py-3 text-[#8690A2]">
                      {data.customerIntelligence.dailyUsageDb?.providerRemainingRequests != null
                        ? `Provider remaining: ${data.customerIntelligence.dailyUsageDb.providerRemainingRequests}`
                        : 'Per-provider DB table pending migration'}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 pr-4">
                      Monthly ({data.customerIntelligence.monthlyUsageDb?.periodKey ?? 'Current UTC'})
                    </td>
                    <td className="py-3 pr-4 text-[#A9B1C0]">Database (all users)</td>
                    <td className="py-3 pr-4 tabular-nums">
                      {data.customerIntelligence.monthlyUsageDb
                        ? data.customerIntelligence.monthlyUsageDb.totalRefinementsUsed.toLocaleString()
                        : 'Not reported'}
                    </td>
                    <td className="py-3 pr-4 tabular-nums">
                      {data.customerIntelligence.monthlyUsageDb
                        ? data.customerIntelligence.monthlyUsageDb.totalInputTokens.toLocaleString()
                        : 'Not reported'}
                    </td>
                    <td className="py-3 pr-4 tabular-nums">
                      {data.customerIntelligence.monthlyUsageDb
                        ? data.customerIntelligence.monthlyUsageDb.totalOutputTokens.toLocaleString()
                        : 'Not reported'}
                    </td>
                    <td className="py-3 text-[#8690A2]">
                      User cap: {data.providers.userLimits.devMonthlyLimit}/month
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <AiProviderConfigSection
            isAuthenticated={isAuthenticated}
            onNotify={onNotify ?? (() => {})}
          />

          <ConnectedProvidersSection
            isAuthenticated={isAuthenticated}
            onNotify={onNotify ?? (() => {})}
          />
        </div>
      )}

      {/* 3. REFINEMENT INTELLIGENCE */}
      {data && !accessDenied && activeTab === 'refinement-intelligence' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <MetricCard
              label="Constraint failures"
              value={data.metrics.constraintFailureCount.toLocaleString()}
              hint="Session-only local validator"
            />
            <MetricCard
              label="Validation failures"
              value={data.metrics.validationFailureCount.toLocaleString()}
              hint="Drafts flagged before display"
            />
            <MetricCard
              label="Local fallbacks"
              value={data.metrics.localFallbackCount.toLocaleString()}
              hint="Safe local fallback count"
            />
            <MetricCard
              label="Explicit customer feedback"
              value={formatNullableCount(
                data.customerIntelligence.explicitCustomerFeedback,
                'Not collected yet'
              )}
              hint="Pending feedback table"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-3">
              <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                Automatic routing decision distribution
              </h2>
              <div className="space-y-2 text-[14px]">
                {Object.entries(data.metrics.routingDecisions).map(([key, count]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between border-b border-[#2E3440] pb-2 last:border-0"
                  >
                    <span className="font-mono text-[12.5px] text-[#A9B1C0]">{key}</span>
                    <span className="tabular-nums font-medium text-[#E8ECF3]">
                      {count.toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-3">
              <h2 className="text-[18px] font-semibold text-[#E8ECF3]">Language distribution</h2>
              <div className="space-y-2 text-[14px]">
                {[
                  ['English (en)', data.metrics.languageCounts.en],
                  ['Tamil (ta)', data.metrics.languageCounts.ta],
                  ['Mixed Tamil/English', data.metrics.languageCounts.mixed_ta_en],
                  ['Other scripts', data.metrics.languageCounts.other],
                ].map(([label, count]) => (
                  <div
                    key={label as string}
                    className="flex items-center justify-between border-b border-[#2E3440] pb-2 last:border-0"
                  >
                    <span className="text-[#A9B1C0]">{label}</span>
                    <span className="tabular-nums font-medium text-[#E8ECF3]">
                      {(count as number).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                  Refinement efficiency outcomes (5-way distinction)
                </h2>
                <p className="text-[13.5px] text-[#8690A2] mt-0.5">
                  Only generative AI refinements increment external generation allowances. Local and
                  decision-only outcomes never consume generation allowance.
                </p>
              </div>
              <span className="text-[12.5px] text-[#8690A2] tabular-nums">
                Avg tokens / refinement:{' '}
                {formatNullableCount(
                  data.metrics.avgTokensPerRefinement ??
                    data.metrics.avgTokensPerExternalRefinement,
                  'No data yet'
                )}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-[13.5px]">
              {[
                [
                  'Original prompt already clear',
                  data.metrics.efficiencyOutcomes?.already_clear ?? 0,
                  '0 allowance',
                ],
                [
                  'Local refinement completed',
                  data.metrics.efficiencyOutcomes?.local_refinement ?? 0,
                  '0 allowance',
                ],
                [
                  'BIVIA-assisted decision',
                  data.metrics.efficiencyOutcomes?.bivia_decision ?? 0,
                  '0 gen allowance',
                ],
                [
                  'Generative AI refinement',
                  data.metrics.efficiencyOutcomes?.generative_ai ?? 0,
                  'Uses allowance',
                ],
                [
                  'User clarification required',
                  data.metrics.efficiencyOutcomes?.clarification_required ?? 0,
                  '0 allowance',
                ],
              ].map(([label, count, badge]) => (
                <div key={label as string} className="rounded-lg bg-[#20242D] p-3.5 space-y-1">
                  <p className="text-[12.5px] text-[#A9B1C0] leading-snug">{label}</p>
                  <p className="text-[22px] font-semibold tabular-nums text-[#E8ECF3]">
                    {(count as number).toLocaleString()}
                  </p>
                  <p className="text-[11.5px] text-[#8690A2]">{badge}</p>
                </div>
              ))}
            </div>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-2 text-[14px]">
              <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                Measured usage (separate from estimates)
              </h2>
              <p className="text-[#A9B1C0] leading-relaxed tabular-nums">
                Local outcome share:{' '}
                <strong className="text-[#E8ECF3]">
                  {formatNullablePct(data.metrics.localOutcomeRatioPct)}
                </strong>{' '}
                · External generation share:{' '}
                <strong className="text-[#E8ECF3]">
                  {formatNullablePct(data.metrics.externalGenerationRatioPct)}
                </strong>{' '}
                · BIVIA decision share:{' '}
                <strong className="text-[#E8ECF3]">
                  {formatNullablePct(data.metrics.biviaDecisionRatioPct)}
                </strong>
              </p>
              <p className="text-[13px] text-[#8690A2] tabular-nums">
                Provider-reported input / output tokens:{' '}
                {data.metrics.measuredUsage
                  ? `${data.metrics.measuredUsage.externalInputReported.toLocaleString()} / ${data.metrics.measuredUsage.externalOutputReported.toLocaleString()}`
                  : 'Not reported'}{' '}
                · Operating cost: Not reported (billing ledger not connected)
              </p>
            </section>

            <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-2 text-[14px]">
              <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                Estimated savings (benchmark, not billing)
              </h2>
              <p className="text-[#A9B1C0] leading-relaxed">
                Baseline avg:{' '}
                <strong className="text-[#E8ECF3] tabular-nums">
                  ~{data.metrics.tokenOverheadComparison.baselineAvgSystemTokens} est. tokens
                </strong>{' '}
                → Current compact avg:{' '}
                <strong className="text-[#E8ECF3] tabular-nums">
                  ~{data.metrics.tokenOverheadComparison.currentAvgSystemTokens} est. tokens
                </strong>{' '}
                (
                <strong className="text-emerald-300 tabular-nums">
                  -{data.metrics.tokenOverheadComparison.estimatedReductionPct}%
                </strong>
                ).
              </p>
              {data.adminDevAllowance && (
                <p className="text-[13px] text-[#8690A2] tabular-nums">
                  Admin dev allowance:{' '}
                  <strong className="text-[#E8ECF3]">
                    {data.adminDevAllowance.enabled
                      ? `Enabled (${data.adminDevAllowance.monthlyRefinementLimit}/mo, verified admins only)`
                      : 'Disabled'}
                  </strong>{' '}
                  · Never resets historical usage or alters customer plans.
                </p>
              )}
            </section>
          </div>
        </div>
      )}

      {/* 4. CUSTOMER INTELLIGENCE */}
      {data && !accessDenied && activeTab === 'customer-intelligence' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <MetricCard
              label="Registered users"
              value={formatNullableCount(
                data.customerIntelligence.registeredUsers,
                'DB unavailable'
              )}
              hint="Database authoritative"
            />
            <MetricCard
              label="Active users (24h / 7d)"
              value={
                data.customerIntelligence.activeUsers24h !== null &&
                data.customerIntelligence.activeUsers7d !== null
                  ? `${data.customerIntelligence.activeUsers24h} / ${data.customerIntelligence.activeUsers7d}`
                  : 'DB unavailable'
              }
              hint="Distinct users in history (DB)"
            />
            <MetricCard
              label="Completed refinements (DB)"
              value={formatNullableCount(
                data.customerIntelligence.completedRefinementsDb,
                'DB unavailable'
              )}
              hint="External AI history rows"
            />
            <MetricCard
              label="Free-plan accounts"
              value={formatNullableCount(
                data.customerIntelligence.freePlanUsers,
                'DB unavailable'
              )}
              hint="Database authoritative"
            />
          </div>

          <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-4">
            <div className="space-y-1">
              <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                Client-reported engagement events (session-only)
              </h2>
              <p className="text-[13.5px] text-[#8690A2]">
                Reported by the browser UI and kept strictly separate from server-authoritative API
                and billing records.
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
              {[
                ['Completions', data.metrics.clientReportedEngagement.refinement_completed],
                ['Copy events', data.metrics.clientReportedEngagement.copy],
                ['Edit events', data.metrics.clientReportedEngagement.edit],
                ['Compare events', data.metrics.clientReportedEngagement.compare],
                ['Return visits', data.metrics.clientReportedEngagement.return_visit],
              ].map(([label, val]) => (
                <div key={label as string} className="rounded-lg bg-[#20242D] px-4 py-3">
                  <p className="text-[12.5px] text-[#8690A2]">{label}</p>
                  <p className="text-[22px] font-semibold tabular-nums text-[#E8ECF3] mt-0.5">
                    {(val as number).toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-2">
            <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
              Uncollected cohort metrics
            </h2>
            <p className="text-[14px] text-[#A9B1C0] leading-relaxed">
              {data.customerIntelligence.uncollectedReason}
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2 text-[13.5px] text-[#8690A2]">
              <div>
                <p className="text-[#E8ECF3] font-medium">Returning users</p>
                <p>
                  {formatNullableCount(
                    data.customerIntelligence.returningUsers,
                    'Not collected yet'
                  )}
                </p>
              </div>
              <div>
                <p className="text-[#E8ECF3] font-medium">Advanced interest</p>
                <p>
                  {formatNullableCount(
                    data.customerIntelligence.advancedFeatureInterest,
                    'Not collected yet'
                  )}
                </p>
              </div>
              <div>
                <p className="text-[#E8ECF3] font-medium">Conversion rate</p>
                <p>
                  {formatNullablePct(
                    data.customerIntelligence.conversionRatePct,
                    'Not collected yet'
                  )}
                </p>
              </div>
              <div>
                <p className="text-[#E8ECF3] font-medium">Active this month (DB)</p>
                <p>
                  {formatNullableCount(
                    data.customerIntelligence.monthlyUsageDb?.activeUsersInPeriod,
                    'DB unavailable'
                  )}
                </p>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* 5. PLANS & PRICING (admin-only entitlement testing; no real billing) */}
      {!accessDenied && activeTab === 'plans-pricing' && (
        <div className="space-y-6">
          <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#2E3440]">
              <div>
                <h2 className="text-[19px] font-semibold text-[#E8ECF3]">
                  Current workspace entitlements
                </h2>
                <p className="text-[14px] text-[#A9B1C0] mt-1">
                  Server-enforced limits for this administrator account. Ordinary users cannot
                  change their own plan entitlements.
                </p>
              </div>
              <span className="text-[13px] font-medium capitalize text-[#5687ED]">
                {subscription ? `${subscription.planTier} preview` : 'Unavailable'}
              </span>
            </div>

            {subscription ? (
              <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-[14px]">
                <div className="rounded-lg bg-[#20242D] p-4">
                  <dt className="text-[12.5px] text-[#8690A2]">Plan tier</dt>
                  <dd className="text-[18px] font-semibold capitalize text-[#E8ECF3] mt-1">
                    {subscription.planTier}
                  </dd>
                </div>
                <div className="rounded-lg bg-[#20242D] p-4">
                  <dt className="text-[12.5px] text-[#8690A2]">Policy checks</dt>
                  <dd className="text-[18px] font-semibold tabular-nums text-[#E8ECF3] mt-1">
                    {subscription.assessmentsUsed} / {subscription.monthlyAssessmentLimit}
                  </dd>
                </div>
                <div className="rounded-lg bg-[#20242D] p-4">
                  <dt className="text-[12.5px] text-[#8690A2]">Usage records</dt>
                  <dd className="text-[18px] font-semibold tabular-nums text-[#E8ECF3] mt-1">
                    {subscription.usageRecordsUsed} / {subscription.monthlyUsageRecordLimit}
                  </dd>
                </div>
                <div className="rounded-lg bg-[#20242D] p-4">
                  <dt className="text-[12.5px] text-[#8690A2]">Max projects</dt>
                  <dd className="text-[18px] font-semibold tabular-nums text-[#E8ECF3] mt-1">
                    {subscription.maxProjects}
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="text-[14px] text-[#8690A2]">
                Entitlement details are unavailable while the session is loading or offline.
              </p>
            )}
          </section>

          <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 sm:p-6 space-y-5">
            <div className="pb-3 border-b border-[#2E3440]">
              <h2 className="text-[19px] font-semibold text-[#E8ECF3]">
                Evaluation plan switching (admin only, no real billing)
              </h2>
              <p className="text-[14px] text-[#A9B1C0] mt-1">
                Proposed pricing tiers for internal entitlement testing only. No payment details are
                collected and no billing is activated.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-stretch">
              {ADMIN_PREVIEW_PLANS.map((plan) => {
                const active = subscription?.planTier === plan.id;
                return (
                  <div
                    key={plan.id}
                    className={`rounded-xl border p-5 flex flex-col justify-between gap-4 ${
                      active ? 'border-[#5687ED] bg-[#282D38]' : 'border-[#353B46] bg-[#20242D]'
                    }`}
                  >
                    <div>
                      <h3 className="text-[16px] font-semibold text-[#E8ECF3]">{plan.name}</h3>
                      <p className="text-[22px] font-semibold tabular-nums text-[#E8ECF3] mt-1">
                        {formatINR(plan.price)}
                        <span className="text-[13px] font-normal text-[#8690A2]">/mo proposed</span>
                      </p>
                      <ul className="text-[13.5px] text-[#A9B1C0] mt-3 space-y-1.5 tabular-nums">
                        <li>{plan.assessments.toLocaleString()} policy checks / month</li>
                        <li>{plan.usageRows.toLocaleString()} usage records / month</li>
                        <li>Up to {plan.projects} projects</li>
                      </ul>
                    </div>
                    <button
                      type="button"
                      disabled={!isAuthenticated || active || switchingPlan !== null}
                      onClick={() => void handleSwitchPlan(plan.id)}
                      className="w-full h-9 rounded-lg border border-[#353B46] text-[13.5px] font-medium text-[#E8ECF3] hover:bg-[#2E3442] disabled:opacity-50 transition-colors"
                    >
                      {active
                        ? 'Current evaluation tier'
                        : switchingPlan === plan.id
                          ? 'Switching...'
                          : `Test ${plan.name}`}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {/* 6. BUSINESS INTELLIGENCE */}
      {!accessDenied && activeTab === 'business-intelligence' && (
        <div className="space-y-6">
          {onNavigate && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => onNavigate('analytics')}
                className="text-left rounded-xl border border-[#2E3440] bg-[#171A21] hover:bg-[#20242D] hover:border-[#474F5E] p-5 flex items-start justify-between gap-3 transition-colors"
              >
                <div className="flex items-start gap-3">
                  <BarChart3 className="h-5 w-5 text-[#5687ED] shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <p className="text-[15px] font-semibold text-[#E8ECF3]">
                      Legacy Governance Overview
                    </p>
                    <p className="text-[13.5px] text-[#A9B1C0] mt-0.5">
                      Inspect workspace overview and simulated governance signals.
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-[#8690A2] shrink-0 mt-1" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="text-left rounded-xl border border-[#2E3440] bg-[#171A21] hover:bg-[#20242D] hover:border-[#474F5E] p-5 flex items-start justify-between gap-3 transition-colors"
              >
                <div className="flex items-start gap-3">
                  <FileSpreadsheet
                    className="h-5 w-5 text-[#5687ED] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div>
                    <p className="text-[15px] font-semibold text-[#E8ECF3]">
                      Workspace CSV Reports
                    </p>
                    <p className="text-[13.5px] text-[#A9B1C0] mt-0.5">
                      Export recorded policy assessments and workspace governance summaries.
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-[#8690A2] shrink-0 mt-1" aria-hidden="true" />
              </button>
            </div>
          )}

          <BusinessModelPage />
        </div>
      )}

      {/* 7. DEVELOPMENT TOOLS */}
      {!accessDenied && activeTab === 'development-tools' && (
        <div className="space-y-4">
          <p className="text-[14px] text-[#A9B1C0] max-w-3xl leading-relaxed">
            Internal workspaces, legacy governance previews, and planned placeholders moved out of
            regular customer navigation and global search.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {DEVELOPMENT_TOOLS.map((tool) => {
              const Icon = tool.icon;
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => onNavigate?.(tool.id)}
                  className="text-left rounded-xl border border-[#2E3440] bg-[#171A21] hover:bg-[#20242D] hover:border-[#474F5E] p-5 flex flex-col justify-between gap-4 transition-colors group"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <Icon className="h-5 w-5 text-[#5687ED] shrink-0" aria-hidden="true" />
                      <span className="text-[12px] text-[#8690A2]">{tool.status}</span>
                    </div>
                    <div>
                      <h3 className="text-[15.5px] font-semibold text-[#E8ECF3]">{tool.label}</h3>
                      <p className="text-[13.5px] text-[#A9B1C0] mt-1 leading-relaxed">
                        {tool.description}
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#5687ED] group-hover:text-[#7BA3F2]">
                    <span>Open</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 8. SYSTEM HEALTH */}
      {data && !accessDenied && activeTab === 'system-health' && (
        <div className="space-y-6">
          {(() => {
            const accountingOk = Boolean(data.durableAccounting?.ready);
            const isReadyState = (s: string) =>
              s === 'Available' || s === 'Configured but unverified';
            const cfOk = isReadyState(data.providerHealth.cloudflare.state);
            const groqOk = isReadyState(data.providerHealth.groq.state);
            const eligible = accountingOk && (cfOk || groqOk);
            const decidingReason = !data.durableAccounting?.flagEnabled
              ? 'DURABLE_ACCOUNTING_ENABLED is false (safe default).'
              : !dbConnected || !data.durableAccounting?.dbConnected
                ? 'PostgreSQL database is unavailable.'
                : !accountingOk
                  ? data.durableAccounting?.reason ?? 'Schema compatibility is not verified.'
                  : !cfOk && !groqOk
                    ? data.providerHealth.cloudflare.detail || 'No external provider is currently eligible.'
                    : cfOk
                      ? 'Primary provider (Cloudflare) is eligible when customer consent is granted.'
                      : 'Groq fallback is eligible only on confirmed Cloudflare daily quota exhaustion.';
            return (
              <section
                className={`rounded-xl border p-4 flex flex-wrap items-start justify-between gap-3 ${
                  eligible
                    ? 'border-emerald-500/40 bg-emerald-950/20'
                    : 'border-amber-500/40 bg-amber-950/20'
                }`}
              >
                <div className="space-y-1">
                  <p
                    className={`text-[15px] font-semibold ${
                      eligible ? 'text-emerald-300' : 'text-amber-300'
                    }`}
                  >
                    {eligible ? 'Dispatch eligible' : 'Dispatch blocked'}
                  </p>
                  <p className="text-[13.5px] text-[#E8ECF3]">
                    Deciding reason: <span className="text-[#A9B1C0]">{decidingReason}</span>
                  </p>
                </div>
                <span className="text-[12px] text-[#8690A2]">
                  Credential presence never implies eligibility.
                </span>
              </section>
            );
          })()}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
            <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-[#5687ED] shrink-0" aria-hidden="true" />
                <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                  Infrastructure &amp; database status
                </h2>
              </div>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-[14px]">
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">Free-only enforcement</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">
                    {data.freeOnlyMode ? 'Enforced' : 'Off'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">Policy Gemini override</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">
                    {data.policyGeminiAllowed ? 'Enabled' : 'Blocked (free-only)'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">PostgreSQL status</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">
                    {dbConnected ? 'Connected' : 'Unavailable'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">Analytics persistence</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">
                    {data.persistenceMode === 'session_only_pending_migration'
                      ? 'Session-only (migration pending)'
                      : data.persistenceMode}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">Authentication</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">
                    Firebase Auth (verified admin)
                  </dd>
                </div>
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">Durable accounting</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">
                    {data.durableAccounting
                      ? data.durableAccounting.ready
                        ? `Ready (${data.durableAccounting.schemaVersion ?? 'verified'})`
                        : !data.durableAccounting.flagEnabled
                          ? 'Disabled (safe default)'
                          : !data.durableAccounting.dbConnected
                            ? 'DB unavailable'
                            : 'Schema unverified'
                      : 'Not checked'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">Fallback rule</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">Quota exhaustion only</dd>
                </div>
              </dl>
              {data.durableAccounting && !data.durableAccounting.ready && (
                <p className="text-[12.5px] text-[#8690A2] leading-snug">
                  {data.durableAccounting.reason}
                </p>
              )}
            </section>

            <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-4">
              <div className="flex items-center gap-2">
                <ScrollText className="h-4 w-4 text-[#5687ED] shrink-0" aria-hidden="true" />
                <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                  Operational diagnostics &amp; logs
                </h2>
              </div>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-[14px]">
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">Cloudflare state</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">
                    {data.providerHealth.cloudflare.state}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">Groq state</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">
                    {data.providerHealth.groq.state}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">Per-user monthly cap</dt>
                  <dd className="text-[#E8ECF3] font-medium tabular-nums mt-0.5">
                    {data.providers.userLimits.devMonthlyLimit} req/mo
                  </dd>
                </div>
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">Per-user rate limit</dt>
                  <dd className="text-[#E8ECF3] font-medium tabular-nums mt-0.5">
                    {data.providers.userLimits.perUserRpm} req/min
                  </dd>
                </div>
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">External delivered / rejected</dt>
                  <dd className="text-[#E8ECF3] font-medium tabular-nums mt-0.5">
                    {data.metrics.externalResultsDelivered ?? 0} / {data.metrics.externalResultsRejected ?? 0}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12.5px] text-[#8690A2]">Admin diagnostics</dt>
                  <dd className="text-[#E8ECF3] font-medium tabular-nums mt-0.5">
                    {data.metrics.adminDiagnosticsCount ?? 0}
                  </dd>
                </div>
              </dl>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('logs')}
                  className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[#5687ED] hover:text-[#7BA3F2] pt-1"
                >
                  <span>Open Activity Logs</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

function MetricCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-1.5">
      <p className="text-[13px] text-[#A9B1C0]">{label}</p>
      <p className="text-[22px] font-semibold tabular-nums text-[#E8ECF3] leading-tight">
        {value}
      </p>
      <p className="text-[12px] text-[#8690A2] leading-snug">{hint}</p>
    </div>
  );
}

function ProviderQuotaSummaryCard(props: {
  title: string;
  model: string;
  state: string;
  requestsUsed: number;
  dailyRequestCap: number;
  unitsUsed: number | null;
  dailyUnitCap: number | null;
  unitsLabel: string;
  resetAtIso: string;
}) {
  const reqPct = computeValidRatioPct(props.requestsUsed, props.dailyRequestCap);
  const unitPct =
    props.unitsUsed !== null && props.dailyUnitCap !== null
      ? computeValidRatioPct(props.unitsUsed, props.dailyUnitCap)
      : null;

  return (
    <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[#2E3440]">
        <div>
          <h2 className="text-[18px] font-semibold text-[#E8ECF3]">{props.title}</h2>
          <p className="font-mono text-[12px] text-[#8690A2] mt-0.5 break-all">
            {props.model || 'Not configured'}
          </p>
        </div>
        <span className="text-[13px] font-medium text-[#A9B1C0]">{props.state}</span>
      </div>

      <div className="space-y-3">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[13.5px]">
            <span className="text-[#A9B1C0]">Requests today (internal est.)</span>
            <span className="tabular-nums font-medium text-[#E8ECF3]">
              {props.requestsUsed.toLocaleString()} / {props.dailyRequestCap.toLocaleString()}
            </span>
          </div>
          {reqPct !== null && (
            <div className="h-2 w-full rounded-full bg-[#101217] overflow-hidden">
              <div
                className={`h-full rounded-full ${reqPct >= 90 ? 'bg-amber-400' : 'bg-[#5687ED]'}`}
                style={{ width: `${reqPct}%` }}
              />
            </div>
          )}
        </div>

        {unitPct !== null && props.unitsUsed !== null && props.dailyUnitCap !== null && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[13.5px]">
              <span className="text-[#A9B1C0]">{props.unitsLabel}</span>
              <span className="tabular-nums font-medium text-[#E8ECF3]">
                {props.unitsUsed.toLocaleString()} / {props.dailyUnitCap.toLocaleString()}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-[#101217] overflow-hidden">
              <div
                className={`h-full rounded-full ${unitPct >= 90 ? 'bg-amber-400' : 'bg-emerald-400'}`}
                style={{ width: `${unitPct}%` }}
              />
            </div>
          </div>
        )}
      </div>

      <p className="text-[12.5px] text-[#8690A2]">Daily reset: {formatUtcTime(props.resetAtIso)}</p>
    </section>
  );
}

function ProviderUsageCard(props: {
  title: string;
  model: string;
  healthState: string;
  healthDetail: string;
  cooldownUntilIso: string | null;
  requestsUsed: number;
  dailyRequestCap: number;
  remainingRequests: number;
  unitsUsed: number;
  dailyUnitCap: number;
  unitsLabel: string;
  unitsValue: string;
  resetAtIso: string;
  bucket: ProviderBucket;
  showNeurons: boolean;
}) {
  const { bucket } = props;
  const reqPct = computeValidRatioPct(props.requestsUsed, props.dailyRequestCap);

  return (
    <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-4 text-[13.5px]">
      <div className="space-y-1 border-b border-[#2E3440] pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[18px] font-semibold text-[#E8ECF3]">{props.title}</h2>
          <span className="text-[13px] font-medium text-[#A9B1C0]">{props.healthState}</span>
        </div>
        <p className="font-mono text-[12px] text-[#8690A2] break-all">
          {props.model || 'Not configured'}
        </p>
        <p className="text-[13px] text-[#A9B1C0] leading-relaxed">{props.healthDetail}</p>
      </div>

      {reqPct !== null && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[13px]">
            <span className="text-[#A9B1C0]">Daily request allowance</span>
            <span className="tabular-nums font-medium text-[#E8ECF3]">
              {props.requestsUsed.toLocaleString()} / {props.dailyRequestCap.toLocaleString()} (
              {props.remainingRequests.toLocaleString()} left)
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-[#101217] overflow-hidden">
            <div
              className={`h-full rounded-full ${reqPct >= 90 ? 'bg-amber-400' : 'bg-[#5687ED]'}`}
              style={{ width: `${reqPct}%` }}
            />
          </div>
        </div>
      )}

      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-3">
        <div>
          <dt className="text-[12.5px] text-[#8690A2]">{props.unitsLabel}</dt>
          <dd className="tabular-nums text-[#E8ECF3] font-medium mt-0.5">{props.unitsValue}</dd>
        </div>
        <div>
          <dt className="text-[12.5px] text-[#8690A2]">Session success / failed</dt>
          <dd className="tabular-nums text-[#E8ECF3] font-medium mt-0.5">
            {bucket.successCount} / {bucket.failedCount}
          </dd>
        </div>
        <div>
          <dt className="text-[12.5px] text-[#8690A2]">Unknown-usage attempts</dt>
          <dd className="tabular-nums text-[#E8ECF3] font-medium mt-0.5">
            {bucket.attemptsWithUnknownUsage}
          </dd>
        </div>
        <div>
          <dt className="text-[12.5px] text-[#8690A2]">Input tokens (reported / est.)</dt>
          <dd className="tabular-nums text-[#E8ECF3] mt-0.5">
            {formatNullableCount(bucket.inputTokensReported)} /{' '}
            {formatNullableCount(bucket.inputTokensEstimated)}
          </dd>
        </div>
        <div>
          <dt className="text-[12.5px] text-[#8690A2]">Output tokens (reported / est.)</dt>
          <dd className="tabular-nums text-[#E8ECF3] mt-0.5">
            {formatNullableCount(bucket.outputTokensReported)} /{' '}
            {formatNullableCount(bucket.outputTokensEstimated)}
          </dd>
        </div>
        <div>
          <dt className="text-[12.5px] text-[#8690A2]">Reasoning tokens (reported)</dt>
          <dd className="tabular-nums text-[#E8ECF3] mt-0.5">
            {formatNullableCount(bucket.reasoningTokensReported)}
          </dd>
        </div>
        <div>
          <dt className="text-[12.5px] text-[#8690A2]">Failed-attempt est. tokens (in / out)</dt>
          <dd className="tabular-nums text-[#E8ECF3] mt-0.5">
            {formatNullableCount(bucket.failedInputTokensEstimated, 'None')} /{' '}
            {formatNullableCount(bucket.failedOutputTokensEstimated, 'None')}
          </dd>
        </div>
        {props.showNeurons && (
          <div>
            <dt className="text-[12.5px] text-[#8690A2]">Session est. neurons</dt>
            <dd className="tabular-nums text-[#E8ECF3] mt-0.5">
              {formatNullableCount(bucket.estimatedNeurons)}
            </dd>
          </div>
        )}
        <div>
          <dt className="text-[12.5px] text-[#8690A2]">Daily reset</dt>
          <dd className="text-[#E8ECF3] mt-0.5">{formatUtcTime(props.resetAtIso)}</dd>
        </div>
      </dl>
      {props.cooldownUntilIso && (
        <p className="text-[12.5px] text-amber-300">
          Cooldown expires: {formatUtcTime(props.cooldownUntilIso)}
        </p>
      )}
    </section>
  );
}

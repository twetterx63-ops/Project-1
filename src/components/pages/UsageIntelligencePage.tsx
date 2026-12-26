import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import {
  AlertTriangle,
  ChevronDown,
  Download,
  Info,
  Loader2,
  LogIn,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { ProviderId, Workspace } from '../../types';
import { BUDGET_WARNING_EXAMPLES } from '../../data/mockData';
import {
  downloadCSV,
  formatCompactTokens,
  formatINR,
  formatNumber,
  providerDisplayName,
} from '../../utils/format';
import {
  evaluateBudgetThresholds,
  parseUsageCsv,
  SAMPLE_USAGE_CSV,
  type ParsedUsageRow,
} from '../../utils/usageCsv';
import { authFetch } from '../../lib/firebase';
import type { MultiProviderStatusPayload } from '../../utils/providerStatus';
import { ProviderMark } from '../ui/ProviderMark';
import { EmptyState, SkeletonBlock } from '../ui/StateViews';

interface UsageIntelligencePageProps {
  workspace: Workspace;
  monthlyBudget: number;
  onChangeBudget: (amount: number) => void;
  applicationLimits?: MultiProviderStatusPayload['applicationLimits'] | null;
  authorizedProviders?: ('cloudflare' | 'groq')[];
  isAuthenticated?: boolean;
  onOpenAuth?: () => void;
  onRefreshSession?: () => void;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

type DateWindow = '7d' | '30d' | '90d' | 'all';
type AnyFilterProvider = 'all' | ProviderId | 'cloudflare' | 'groq';

interface ServerUsageRecord {
  id: number;
  projectId: number | null;
  provider: ProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  recordedCostInr: number;
  costBasis: 'actual' | 'estimated';
  usageDate: string;
  source: string;
  note: string;
}

interface ServerProject {
  id: number;
  name: string;
  monthlyBudgetInr: number;
  primaryProvider: ProviderId;
  ownerLabel: string;
}

interface ServerPricingRow {
  provider: string;
  model: string;
  inputPricePerMillionUsd: number;
  outputPricePerMillionUsd: number;
  usdToInrRate: number;
  effectiveDate?: string;
  lastVerificationDate?: string;
  verificationNote?: string;
  pricingNote?: string;
}

interface PromptHistorySummaryRow {
  id: number;
  refinementProvider: string;
  refinementModel: string;
  inputTokens: number | null;
  outputTokens: number | null;
  createdAt: string;
}

function isWithinDateWindow(dateStr: string, window: DateWindow): boolean {
  if (window === 'all') return true;
  const ts = new Date(dateStr).getTime();
  if (Number.isNaN(ts)) return false;
  const days = window === '7d' ? 7 : window === '30d' ? 30 : 90;
  return Date.now() - ts <= days * 24 * 60 * 60 * 1000;
}

function anyProviderName(id: string): string {
  if (id === 'cloudflare') return 'Cloudflare Workers AI';
  if (id === 'groq') return 'Groq';
  if (id === 'ollama') return 'Local Ollama';
  if (id === 'openai' || id === 'anthropic' || id === 'gemini') return providerDisplayName(id);
  return id;
}

export function UsageIntelligencePage({
  monthlyBudget,
  onChangeBudget,
  applicationLimits = null,
  authorizedProviders = [],
  isAuthenticated = false,
  onOpenAuth,
  onRefreshSession,
  onNotify,
}: UsageIntelligencePageProps) {
  const [dateWindow, setDateWindow] = useState<DateWindow>('30d');
  const [providerFilter, setProviderFilter] = useState<AnyFilterProvider>('all');
  const [cadence, setCadence] = useState<'daily' | 'monthly'>('daily');
  const [budgetDraft, setBudgetDraft] = useState(String(monthlyBudget));
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [loading, setLoading] = useState(false);
  const [records, setRecords] = useState<ServerUsageRecord[]>([]);
  const [promptHistory, setPromptHistory] = useState<PromptHistorySummaryRow[]>([]);
  const [dbProjects, setDbProjects] = useState<ServerProject[]>([]);
  const [pricingTable, setPricingTable] = useState<ServerPricingRow[]>([]);

  // Manual entry form
  const [formProvider, setFormProvider] = useState<ProviderId>('openai');
  const [formModel, setFormModel] = useState('gpt-4o-mini');
  const [formProjectId, setFormProjectId] = useState<string>('');
  const [formInputTokens, setFormInputTokens] = useState('');
  const [formOutputTokens, setFormOutputTokens] = useState('');
  const [formCostInr, setFormCostInr] = useState('');
  const [formCostBasis, setFormCostBasis] = useState<'actual' | 'estimated'>('estimated');
  const [formDate, setFormDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [formNote, setFormNote] = useState('');
  const [savingEntry, setSavingEntry] = useState(false);

  // CSV Import state
  const fileRef = useRef<HTMLInputElement>(null);
  const [csvPreviewRows, setCsvPreviewRows] = useState<ParsedUsageRow[]>([]);
  const [csvErrors, setCsvErrors] = useState<string[]>([]);
  const [importingCsv, setImportingCsv] = useState(false);

  useEffect(() => {
    setBudgetDraft(String(monthlyBudget));
  }, [monthlyBudget]);

  // Public read-only reference pricing
  useEffect(() => {
    fetch('/api/model-pricing')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.pricing) setPricingTable(data.pricing);
      })
      .catch(() => {});
  }, []);

  const loadData = useCallback(async () => {
    if (!isAuthenticated) {
      setRecords([]);
      setDbProjects([]);
      setPromptHistory([]);
      return;
    }
    setLoading(true);
    try {
      const [usageRes, histRes] = await Promise.all([
        authFetch('/api/usage'),
        authFetch('/api/prompt-studio/history'),
      ]);
      if (usageRes.ok) {
        const data = await usageRes.json();
        setRecords(data.records ?? []);
        setDbProjects(data.projects ?? []);
      }
      if (histRes.ok) {
        const hData = await histRes.json();
        setPromptHistory(Array.isArray(hData.history) ? hData.history : []);
      }
    } catch {
      // Preserve previous loaded state on transient network failure
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const availableModels = pricingTable.filter((p) => p.provider === formProvider);
  useEffect(() => {
    if (availableModels.length > 0 && !availableModels.some((m) => m.model === formModel)) {
      setFormModel(availableModels[0].model);
    }
  }, [formProvider, availableModels, formModel]);

  const handleSaveBudget = async () => {
    const parsed = Number(budgetDraft);
    if (!Number.isFinite(parsed) || parsed < 500) {
      onNotify(
        'Enter a valid amount',
        'Current server budget cap requires at least ₹500.',
        'warning'
      );
      return;
    }
    if (!isAuthenticated) {
      onOpenAuth?.();
      return;
    }
    try {
      const res = await authFetch('/api/budget', {
        method: 'PATCH',
        body: JSON.stringify({ monthlyCapInr: Math.round(parsed) }),
      });
      const body = await res.json();
      if (!res.ok) {
        onNotify('Budget update failed', body?.error || 'Could not save budget cap.', 'danger');
        return;
      }
      onChangeBudget(Math.round(parsed));
      onRefreshSession?.();
      onNotify('Budget cap saved', `Updated visual threshold cap to ${formatINR(parsed)}.`, 'success');
    } catch {
      onNotify('Network error', 'Could not update budget cap.', 'danger');
    }
  };

  const handleAddManualEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      onOpenAuth?.();
      return;
    }
    setSavingEntry(true);
    try {
      const payload = {
        provider: formProvider,
        model: formModel.trim() || 'custom-model',
        projectId: formProjectId ? Number(formProjectId) : null,
        inputTokens: Math.max(0, Math.round(Number(formInputTokens) || 0)),
        outputTokens: Math.max(0, Math.round(Number(formOutputTokens) || 0)),
        recordedCostInr: formCostInr.trim() ? Number(formCostInr) : undefined,
        costBasis: formCostInr.trim() ? formCostBasis : 'estimated',
        usageDate: formDate,
        note: formNote.trim(),
      };
      const res = await authFetch('/api/usage', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const body = await res.json();
      if (!res.ok) {
        onNotify('Could not save record', body?.error || 'Check inputs and try again.', 'danger');
        return;
      }
      setFormInputTokens('');
      setFormOutputTokens('');
      setFormCostInr('');
      setFormNote('');
      await loadData();
      onRefreshSession?.();
      onNotify('Usage record saved', 'Added to your account ledger.', 'success');
    } catch {
      onNotify('Network error', 'Could not save usage record.', 'danger');
    } finally {
      setSavingEntry(false);
    }
  };

  const handleCsvFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const parsed = parseUsageCsv(text);
      setCsvPreviewRows(parsed.rows);
      setCsvErrors(parsed.errors);
    };
    reader.readAsText(file);
  };

  const handleImportCsv = async () => {
    if (!isAuthenticated) {
      onOpenAuth?.();
      return;
    }
    if (csvPreviewRows.length === 0) return;
    setImportingCsv(true);
    try {
      const res = await authFetch('/api/usage/import', {
        method: 'POST',
        body: JSON.stringify({ rows: csvPreviewRows }),
      });
      const body = await res.json();
      if (!res.ok) {
        onNotify('CSV import failed', body?.error || 'Please review your file format.', 'danger');
        return;
      }
      setCsvPreviewRows([]);
      setCsvErrors([]);
      if (fileRef.current) fileRef.current.value = '';
      await loadData();
      onRefreshSession?.();
      onNotify('CSV imported', `Saved ${body.importedCount} usage record(s).`, 'success');
    } catch {
      onNotify('Import error', 'Could not reach server to import CSV rows.', 'danger');
    } finally {
      setImportingCsv(false);
    }
  };

  const handleDeleteRecord = async (id: number) => {
    try {
      const res = await authFetch(`/api/usage/${id}`, { method: 'DELETE' });
      if (!res.ok) return;
      setRecords((prev) => prev.filter((r) => r.id !== id));
      onNotify('Record deleted', 'Removed usage record.', 'info');
    } catch {
      onNotify('Delete failed', 'Could not remove record.', 'danger');
    }
  };

  const handleExportCsv = () => {
    if (isAuthenticated && filteredApiRecords.length > 0) {
      downloadCSV(
        'project1-usage-records.csv',
        [
          'Date',
          'Provider',
          'Model',
          'Project',
          'Input Tokens',
          'Output Tokens',
          'Cost (INR)',
          'Cost Basis',
          'Source',
          'Note',
        ],
        filteredApiRecords.map((r) => {
          const pName = dbProjects.find((p) => p.id === r.projectId)?.name ?? 'Unassigned';
          return [
            r.usageDate,
            r.provider,
            r.model,
            pName,
            r.inputTokens,
            r.outputTokens,
            r.recordedCostInr,
            r.costBasis,
            r.source,
            r.note,
          ];
        })
      );
      onNotify('CSV exported', `Exported ${filteredApiRecords.length} record(s).`, 'success');
    } else {
      downloadCSV(
        'project1-usage-template.csv',
        [
          'provider',
          'model',
          'input_tokens',
          'output_tokens',
          'usage_date',
          'cost_inr',
          'cost_basis',
          'note',
        ],
        [
          ['openai', 'gpt-4o-mini', 120000, 45000, '2026-12-18', '', 'estimated', 'Example batch'],
        ]
      );
      onNotify('Template downloaded', 'Use this CSV format for importing API usage exports.', 'info');
    }
  };

  // Filtered real records (zero fake demo numbers)
  const filteredApiRecords = useMemo(
    () =>
      records.filter(
        (r) =>
          isWithinDateWindow(r.usageDate, dateWindow) &&
          (providerFilter === 'all' || r.provider === providerFilter)
      ),
    [records, dateWindow, providerFilter]
  );

  const filteredPromptHistory = useMemo(
    () =>
      promptHistory.filter(
        (p) =>
          isWithinDateWindow(p.createdAt, dateWindow) &&
          (providerFilter === 'all' || p.refinementProvider === providerFilter)
      ),
    [promptHistory, dateWindow, providerFilter]
  );

  const hasApiRecords = filteredApiRecords.length > 0;
  const hasPromptHistory = filteredPromptHistory.length > 0;

  const totalSpendInr = filteredApiRecords.reduce((s, r) => s + r.recordedCostInr, 0);

  const { utilisationPct } = evaluateBudgetThresholds(totalSpendInr, monthlyBudget);

  const hasValidAllowance =
    isAuthenticated &&
    applicationLimits !== null &&
    typeof applicationLimits.monthlyUserLimit === 'number' &&
    applicationLimits.monthlyUserLimit > 0 &&
    typeof applicationLimits.monthlyUserRemaining === 'number' &&
    Number.isFinite(applicationLimits.monthlyUserRemaining);

  const allowanceLimit = hasValidAllowance ? applicationLimits.monthlyUserLimit : 0;
  const allowanceRemaining = hasValidAllowance
    ? Math.max(0, Math.min(allowanceLimit, applicationLimits.monthlyUserRemaining))
    : 0;
  const allowanceResetLabel = (() => {
    if (!hasValidAllowance || !applicationLimits.monthlyResetAt) return null;
    const d = new Date(applicationLimits.monthlyResetAt);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  })();

  const showCloudflareFilter =
    authorizedProviders.includes('cloudflare') ||
    promptHistory.some((p) => p.refinementProvider === 'cloudflare');
  const showGroqFilter =
    authorizedProviders.includes('groq') ||
    promptHistory.some((p) => p.refinementProvider === 'groq');

  // Unified real model activity (combines recorded API ledger + prompt refinements including Groq)
  const modelActivity = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        provider: string;
        model: string;
        sourceLabel: string;
        count: number;
        inputTokens: number;
        outputTokens: number;
        tokensAvailable: boolean;
        spendInr: number | null;
      }
    >();

    for (const r of filteredApiRecords) {
      const key = `api:${r.provider}:${r.model}`;
      const cur = map.get(key) ?? {
        key,
        provider: anyProviderName(r.provider),
        model: r.model,
        sourceLabel: 'API ledger (manual/CSV)',
        count: 0,
        inputTokens: 0,
        outputTokens: 0,
        tokensAvailable: true,
        spendInr: 0,
      };
      cur.count += 1;
      cur.inputTokens += r.inputTokens;
      cur.outputTokens += r.outputTokens;
      cur.spendInr = (cur.spendInr ?? 0) + r.recordedCostInr;
      map.set(key, cur);
    }

    for (const p of filteredPromptHistory) {
      const key = `ref:${p.refinementProvider}:${p.refinementModel}`;
      const cur = map.get(key) ?? {
        key,
        provider: anyProviderName(p.refinementProvider),
        model: p.refinementModel || 'Unknown model',
        sourceLabel:
          p.refinementProvider === 'groq'
            ? 'Prompt refinements (free tier)'
            : 'Prompt refinements',
        count: 0,
        inputTokens: 0,
        outputTokens: 0,
        tokensAvailable: false,
        spendInr: null,
      };
      cur.count += 1;
      if (p.inputTokens !== null || p.outputTokens !== null) {
        cur.tokensAvailable = true;
        cur.inputTokens += p.inputTokens ?? 0;
        cur.outputTokens += p.outputTokens ?? 0;
      }
      map.set(key, cur);
    }

    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [filteredApiRecords, filteredPromptHistory]);

  // Real trend series for Advanced charts
  const trendData = useMemo(() => {
    const map = new Map<string, { label: string; openai: number; anthropic: number; gemini: number }>();
    for (const r of filteredApiRecords) {
      const key = cadence === 'daily' ? r.usageDate : r.usageDate.slice(0, 7);
      const cur = map.get(key) ?? { label: key, openai: 0, anthropic: 0, gemini: 0 };
      if (r.provider === 'openai' || r.provider === 'anthropic' || r.provider === 'gemini') {
        cur[r.provider] += r.recordedCostInr;
      }
      map.set(key, cur);
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [filteredApiRecords, cadence]);

  const projectBars = useMemo(
    () =>
      dbProjects
        .filter((p) => providerFilter === 'all' || p.primaryProvider === providerFilter)
        .map((p) => ({
          id: String(p.id),
          name: p.name,
          primaryProvider: p.primaryProvider,
          spend: filteredApiRecords
            .filter((r) => r.projectId === p.id)
            .reduce((s, r) => s + r.recordedCostInr, 0),
          budget: p.monthlyBudgetInr || 0,
        })),
    [dbProjects, filteredApiRecords, providerFilter]
  );

  // Evidence-backed insights only (never fabricated claims)
  const insights: string[] = [];
  if (isAuthenticated && hasPromptHistory) {
    insights.push(
      `You completed ${filteredPromptHistory.length} prompt refinement${filteredPromptHistory.length === 1 ? '' : 's'} in this period.`
    );
  }
  if (isAuthenticated && hasApiRecords) {
    const actualCount = filteredApiRecords.filter((r) => r.costBasis === 'actual').length;
    insights.push(
      `${actualCount} of ${filteredApiRecords.length} recorded API ledger entries are marked actual (invoice-backed); the remainder are estimated.`
    );
  }

  return (
    <div className="w-full max-w-[1600px] mx-auto space-y-6 py-2">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold tracking-tight text-[#E8ECF3]">
            AI Intelligence
          </h1>
          <p className="text-[15px] text-[#A9B1C0] mt-1 max-w-2xl">
            Review your prompt improvements, activity trends, efficiency insights, and remaining
            monthly allowance.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Date range */}
          <div className="inline-flex items-center p-1 rounded-lg bg-[#171A21]">
            {(
              [
                { id: '7d', label: '7d' },
                { id: '30d', label: '30d' },
                { id: '90d', label: '90d' },
                { id: 'all', label: 'All' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDateWindow(opt.id)}
                className={`px-3 py-1 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                  dateWindow === opt.id
                    ? 'bg-[#282D38] text-[#E8ECF3]'
                    : 'text-[#A9B1C0] hover:text-[#E8ECF3]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Provider filter */}
          <select
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value as AnyFilterProvider)}
            aria-label="Filter by provider"
            className="h-9 rounded-lg border border-[#353B46] bg-[#20242D] px-3 text-[13px] text-[#E8ECF3] focus:border-[#5687ED] focus:outline-none"
          >
            <option value="all">All providers</option>
            {showCloudflareFilter && <option value="cloudflare">Cloudflare Workers AI</option>}
            {showGroqFilter && <option value="groq">Groq</option>}
            <option value="openai">OpenAI</option>
            <option value="anthropic">Anthropic</option>
            <option value="gemini">Gemini</option>
          </select>
        </div>
      </div>

      {/* Data source transparency */}
      <div className="rounded-xl border border-[#353B46] bg-[#171A21] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[13px] text-[#A9B1C0] leading-relaxed">
        <div className="flex items-start gap-2.5">
          <Info className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5" aria-hidden="true" />
          <p>
            Project 1 only displays verified records saved under your account. It does{' '}
            <strong className="text-[#E8ECF3] font-medium">not</strong> have access to ChatGPT
            Plus/Pro, Claude, or Gemini consumer subscription usage or quotas.
          </p>
        </div>
        {!isAuthenticated && onOpenAuth && (
          <button
            type="button"
            onClick={onOpenAuth}
            className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[13px] font-medium text-white shrink-0 whitespace-nowrap"
          >
            <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sign in</span>
          </button>
        )}
      </div>

      {/* Simplified Overview KPIs */}
      {loading && !hasApiRecords && !hasPromptHistory ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <SkeletonBlock className="h-28" />
          <SkeletonBlock className="h-28" />
          <SkeletonBlock className="h-28" />
          <SkeletonBlock className="h-28" />
        </div>
      ) : (
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 space-y-1.5">
            <p className="text-[13px] text-[#A9B1C0]">Prompt improvements</p>
            <p className="text-[24px] font-semibold tabular-nums text-[#E8ECF3]">
              {!isAuthenticated
                ? 'Unavailable'
                : hasPromptHistory
                  ? formatNumber(filteredPromptHistory.length)
                  : 'No records'}
            </p>
            <p className="text-[12px] text-[#8690A2]">Saved in Prompt History</p>
          </div>

          <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 space-y-1.5">
            <p className="text-[13px] text-[#A9B1C0]">Prompt activity</p>
            <p className="text-[24px] font-semibold tabular-nums text-[#E8ECF3]">
              {!isAuthenticated
                ? 'Unavailable'
                : hasApiRecords || hasPromptHistory
                  ? formatNumber(filteredPromptHistory.length + filteredApiRecords.length)
                  : 'No records'}
            </p>
            <p className="text-[12px] text-[#8690A2]">Recorded in selected period</p>
          </div>

          <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 space-y-1.5">
            <p className="text-[13px] text-[#A9B1C0]">Efficiency insights</p>
            <p className="text-[24px] font-semibold tabular-nums text-[#E8ECF3]">
              {!isAuthenticated
                ? 'Unavailable'
                : insights.length > 0
                  ? `${insights.length}`
                  : 'Early data'}
            </p>
            <p className="text-[12px] text-[#8690A2]">
              {insights.length > 0
                ? 'Verified from your saved activity'
                : 'No savings claims are fabricated'}
            </p>
          </div>

          <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 space-y-1.5">
            <p className="text-[13px] text-[#A9B1C0]">AI-assisted refinements</p>
            <p className="text-[24px] font-semibold tabular-nums text-[#E8ECF3]">
              {!isAuthenticated
                ? 'Unavailable'
                : hasValidAllowance
                  ? `${allowanceRemaining} / ${allowanceLimit}`
                  : 'Unavailable'}
            </p>
            <p className="text-[12px] text-[#8690A2]">
              {hasValidAllowance
                ? allowanceResetLabel
                  ? `Resets ${allowanceResetLabel} · local stays available`
                  : 'Monthly allowance · local stays available'
                : 'Local refinement remains available'}
            </p>
          </div>
        </section>
      )}

      {/* Personalised insights & Model activity */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 space-y-3">
          <h2 className="text-[18px] font-semibold text-[#E8ECF3]">Insights</h2>
          {insights.length > 0 ? (
            <ul className="space-y-2.5 text-[14px] text-[#A9B1C0] leading-relaxed list-disc pl-5">
              {insights.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          ) : (
            <div className="space-y-2.5 text-[13px] text-[#8690A2] leading-relaxed">
              <p>
                Not enough recorded activity yet to generate insights. No savings or time-saved
                claims are fabricated, and unrecorded activity is shown as{' '}
                <strong className="text-[#E8ECF3] font-medium">Unavailable</strong> or{' '}
                <strong className="text-[#E8ECF3] font-medium">No records</strong>—never as zero.
              </p>
              <ul className="list-disc pl-4 space-y-1">
                <li>
                  <strong className="text-[#E8ECF3] font-medium">Recorded events:</strong> saved
                  Prompt History refinements and manual/recorded API ledger entries.
                </li>
                <li>
                  <strong className="text-[#E8ECF3] font-medium">Measured vs estimated:</strong>{' '}
                  provider-reported token/invoice counts are marked measured/actual; token-length
                  heuristics are marked estimated.
                </li>
                <li>
                  <strong className="text-[#E8ECF3] font-medium">Privacy &amp; history limits:</strong>{' '}
                  browser-local refinements and disabled history are never stored or aggregated here.
                </li>
              </ul>
            </div>
          )}
        </div>

        <div className="lg:col-span-2 rounded-xl border border-[#353B46] bg-[#20242D] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#2E3440]">
            <h2 className="text-[18px] font-semibold text-[#E8ECF3]">Model activity</h2>
            <p className="text-[13px] text-[#8690A2] mt-0.5">
              Verified records from saved Prompt History and recorded API usage entries.
            </p>
          </div>

          {!isAuthenticated ? (
            <div className="p-6">
              <EmptyState
                compact
                icon={<Info className="h-5 w-5 text-[#5687ED]" aria-hidden="true" />}
                title="Sign in to view your activity"
                description="Unrecorded and signed-out usage is unavailable—sample numbers and zero placeholders are not shown."
              />
            </div>
          ) : modelActivity.length === 0 ? (
            <div className="p-6">
              <EmptyState
                compact
                icon={<Info className="h-5 w-5 text-[#8690A2]" aria-hidden="true" />}
                title="No recorded activity in this period"
                description="Only saved refinements and invoice/API entries appear here. Local-only prompts with history disabled are excluded for privacy. Try switching the date filter to All."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13.5px]">
                <thead>
                  <tr className="border-b border-[#2E3440] text-[12px] font-medium text-[#8690A2]">
                    <th className="py-3 px-5">Model</th>
                    <th className="py-3 px-4">Source</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Count</th>
                    <th className="py-3 px-5 text-right whitespace-nowrap">Tokens</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#282D37]">
                  {modelActivity.map((row) => (
                    <tr key={row.key} className="hover:bg-[#282D38]/60 transition-colors">
                      <td className="py-3 px-5">
                        <p className="font-medium text-[#E8ECF3]">{row.model}</p>
                        <p className="text-[12px] text-[#8690A2]">{row.provider}</p>
                      </td>
                      <td className="py-3 px-4 text-[#A9B1C0]">{row.sourceLabel}</td>
                      <td className="py-3 px-4 text-right tabular-nums text-[#E8ECF3]">
                        {formatNumber(row.count)}
                      </td>
                      <td className="py-3 px-5 text-right tabular-nums text-[#A9B1C0] whitespace-nowrap">
                        {row.tokensAvailable
                          ? formatCompactTokens(row.inputTokens + row.outputTokens)
                          : 'Not reported'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Collapsible Advanced API Usage section */}
      <section className="rounded-xl border border-[#353B46] bg-[#20242D] overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          aria-expanded={showAdvanced}
          className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left hover:bg-[#282D38]/60 transition-colors"
        >
          <div>
            <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
              Optional personal API tracking
            </h2>
            <p className="text-[13px] text-[#8690A2] mt-0.5">
              Optional tools for users tracking their own external API invoices, CSV imports,
              reference pricing, and budgets.
            </p>
          </div>
          <ChevronDown
            className={`h-5 w-5 text-[#A9B1C0] shrink-0 transition-transform ${
              showAdvanced ? 'rotate-180' : ''
            }`}
            aria-hidden="true"
          />
        </button>

        {showAdvanced && (
          <div className="border-t border-[#2E3440] p-5 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-[13px] text-[#A9B1C0]">
                Ordinary consumer AI users do not need to enter token counts or API billing data.
              </p>
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#282D38] text-[13px] font-medium text-[#E8ECF3] whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{hasApiRecords ? 'Export CSV' : 'Download CSV template'}</span>
              </button>
            </div>

            {/* Manual entry + CSV Import */}
            {isAuthenticated && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                <form
                  onSubmit={handleAddManualEntry}
                  className="rounded-xl border border-[#353B46] bg-[#171A21] p-5 space-y-4"
                >
                  <div>
                    <h3 className="text-[15px] font-semibold text-[#E8ECF3]">
                      Add manual API record
                    </h3>
                    <p className="text-[12.5px] text-[#8690A2]">
                      Leave cost blank to auto-estimate from the unverified reference table below.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[13px]">
                    <div>
                      <label className="block text-[#A9B1C0] mb-1">Provider</label>
                      <select
                        value={formProvider}
                        onChange={(e) => setFormProvider(e.target.value as ProviderId)}
                        className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3 py-2 text-[#E8ECF3]"
                      >
                        <option value="openai">OpenAI</option>
                        <option value="anthropic">Anthropic</option>
                        <option value="gemini">Gemini</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[#A9B1C0] mb-1">Model</label>
                      <input
                        list="p1-models-list"
                        value={formModel}
                        onChange={(e) => setFormModel(e.target.value)}
                        required
                        className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3 py-2 text-[#E8ECF3]"
                      />
                      <datalist id="p1-models-list">
                        {availableModels.map((mItem) => (
                          <option key={mItem.model} value={mItem.model} />
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <label className="block text-[#A9B1C0] mb-1">Project</label>
                      <select
                        value={formProjectId}
                        onChange={(e) => setFormProjectId(e.target.value)}
                        className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3 py-2 text-[#E8ECF3]"
                      >
                        <option value="">Unassigned</option>
                        {dbProjects.map((p) => (
                          <option key={p.id} value={String(p.id)}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[#A9B1C0] mb-1">Usage date</label>
                      <input
                        type="date"
                        required
                        value={formDate}
                        onChange={(e) => setFormDate(e.target.value)}
                        className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3 py-2 text-[#E8ECF3]"
                      />
                    </div>
                    <div>
                      <label className="block text-[#A9B1C0] mb-1">Input tokens</label>
                      <input
                        type="number"
                        min={0}
                        required
                        value={formInputTokens}
                        onChange={(e) => setFormInputTokens(e.target.value)}
                        placeholder="0"
                        className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3 py-2 tabular-nums text-[#E8ECF3]"
                      />
                    </div>
                    <div>
                      <label className="block text-[#A9B1C0] mb-1">Output tokens</label>
                      <input
                        type="number"
                        min={0}
                        required
                        value={formOutputTokens}
                        onChange={(e) => setFormOutputTokens(e.target.value)}
                        placeholder="0"
                        className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3 py-2 tabular-nums text-[#E8ECF3]"
                      />
                    </div>
                    <div>
                      <label className="block text-[#A9B1C0] mb-1">Cost in INR (optional)</label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={formCostInr}
                        onChange={(e) => setFormCostInr(e.target.value)}
                        placeholder="Auto-estimate if blank"
                        className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3 py-2 tabular-nums text-[#E8ECF3]"
                      />
                    </div>
                    <div>
                      <label className="block text-[#A9B1C0] mb-1">Cost basis</label>
                      <select
                        value={formCostInr.trim() ? formCostBasis : 'estimated'}
                        disabled={!formCostInr.trim()}
                        onChange={(e) =>
                          setFormCostBasis(e.target.value as 'actual' | 'estimated')
                        }
                        className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3 py-2 text-[#E8ECF3] disabled:opacity-50"
                      >
                        <option value="estimated">Estimated</option>
                        <option value="actual">Actual (invoice)</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={formNote}
                      onChange={(e) => setFormNote(e.target.value)}
                      placeholder="Optional note"
                      className="flex-1 rounded-lg border border-[#353B46] bg-[#101217] px-3 py-2 text-[13px] text-[#E8ECF3]"
                    />
                    <button
                      type="submit"
                      disabled={savingEntry}
                      className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] disabled:opacity-50 text-[13px] font-medium text-white whitespace-nowrap"
                    >
                      {savingEntry ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Plus className="h-3.5 w-3.5" />
                      )}
                      <span>Save record</span>
                    </button>
                  </div>
                </form>

                {/* CSV Import */}
                <div className="rounded-xl border border-[#353B46] bg-[#171A21] p-5 flex flex-col justify-between space-y-4">
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-[15px] font-semibold text-[#E8ECF3]">
                          Import usage CSV
                        </h3>
                        <p className="text-[12.5px] text-[#8690A2]">
                          Up to 200 rows per batch. Validates dates and cost basis.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const parsed = parseUsageCsv(SAMPLE_USAGE_CSV);
                          setCsvPreviewRows(parsed.rows);
                          setCsvErrors(parsed.errors);
                        }}
                        className="text-[12.5px] font-medium text-[#5687ED] hover:underline whitespace-nowrap"
                      >
                        Load example
                      </button>
                    </div>

                    <input
                      ref={fileRef}
                      type="file"
                      accept=".csv,text/csv"
                      onChange={(e) => handleCsvFile(e.target.files?.[0])}
                      className="block w-full text-[13px] text-[#A9B1C0] file:mr-3 file:rounded-lg file:border file:border-[#353B46] file:bg-[#20242D] file:px-3 file:py-1.5 file:text-[13px] file:font-medium file:text-[#E8ECF3] hover:file:bg-[#282D38]"
                    />

                    <p className="text-[12px] text-[#8690A2] break-all">
                      Columns: provider, model, input_tokens, output_tokens, usage_date, cost_inr,
                      cost_basis, note
                    </p>

                    {csvErrors.length > 0 && (
                      <div className="rounded-lg border border-amber-500/40 bg-amber-950/20 p-3 text-[12.5px] text-amber-200 space-y-1 max-h-24 overflow-y-auto">
                        {csvErrors.map((err, i) => (
                          <p key={i}>{err}</p>
                        ))}
                      </div>
                    )}

                    {csvPreviewRows.length > 0 && (
                      <div className="rounded-lg bg-[#101217] p-3 text-[12.5px] text-[#A9B1C0] space-y-1">
                        <p className="font-medium text-emerald-300">
                          Ready to import {csvPreviewRows.length} row(s)
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    {csvPreviewRows.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setCsvPreviewRows([]);
                          setCsvErrors([]);
                          if (fileRef.current) fileRef.current.value = '';
                        }}
                        className="h-9 px-3 rounded-lg border border-[#353B46] text-[13px] text-[#A9B1C0] hover:text-[#E8ECF3]"
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={csvPreviewRows.length === 0 || importingCsv}
                      onClick={() => void handleImportCsv()}
                      className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] disabled:opacity-45 text-[13px] font-medium text-white"
                    >
                      {importingCsv ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Upload className="h-3.5 w-3.5" />
                      )}
                      <span>Import {csvPreviewRows.length || ''} row(s)</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Expenditure trend & optional budget threshold */}
            <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
              <div className="xl:col-span-2 rounded-xl border border-[#353B46] bg-[#171A21] p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#282D37]">
                  <div>
                    <h3 className="text-[15px] font-semibold text-[#E8ECF3]">
                      Recorded API expenditure trend
                    </h3>
                    <p className="text-[12.5px] text-[#8690A2]">
                      {cadence === 'daily' ? 'Daily' : 'Monthly'} recorded spend (INR)
                    </p>
                  </div>
                  <div className="inline-flex items-center p-1 rounded-lg bg-[#101217]">
                    <button
                      type="button"
                      onClick={() => setCadence('daily')}
                      className={`px-3 py-1 rounded-md text-[12px] font-medium ${
                        cadence === 'daily'
                          ? 'bg-[#282D38] text-[#E8ECF3]'
                          : 'text-[#A9B1C0] hover:text-[#E8ECF3]'
                      }`}
                    >
                      Daily
                    </button>
                    <button
                      type="button"
                      onClick={() => setCadence('monthly')}
                      className={`px-3 py-1 rounded-md text-[12px] font-medium ${
                        cadence === 'monthly'
                          ? 'bg-[#282D38] text-[#E8ECF3]'
                          : 'text-[#A9B1C0] hover:text-[#E8ECF3]'
                      }`}
                    >
                      Monthly
                    </button>
                  </div>
                </div>

                {trendData.length === 0 ? (
                  <div className="h-60 flex items-center justify-center text-[13.5px] text-[#8690A2]">
                    No API expenditure records available to chart.
                  </div>
                ) : (
                  <div className="h-64 w-full mt-4">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={trendData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#282D37" vertical={false} />
                        <XAxis
                          dataKey="label"
                          stroke="#8690A2"
                          fontSize={12}
                          tickLine={false}
                          axisLine={false}
                        />
                        <YAxis
                          stroke="#8690A2"
                          fontSize={12}
                          tickLine={false}
                          axisLine={false}
                          tickFormatter={(v) => `₹${v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v}`}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#20242D',
                            border: '1px solid #353B46',
                            borderRadius: '8px',
                            fontSize: '12px',
                            color: '#E8ECF3',
                          }}
                          formatter={(value: unknown, name: unknown) => [
                            formatINR(Number(value)),
                            String(name).charAt(0).toUpperCase() + String(name).slice(1),
                          ]}
                        />
                        <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                        {(providerFilter === 'all' || providerFilter === 'openai') && (
                          <Line type="monotone" dataKey="openai" name="OpenAI" stroke="#5687ED" strokeWidth={2} />
                        )}
                        {(providerFilter === 'all' || providerFilter === 'anthropic') && (
                          <Line type="monotone" dataKey="anthropic" name="Anthropic" stroke="#A78BFA" strokeWidth={2} />
                        )}
                        {(providerFilter === 'all' || providerFilter === 'gemini') && (
                          <Line type="monotone" dataKey="gemini" name="Gemini" stroke="#34D399" strokeWidth={2} />
                        )}
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              {/* Optional budget cap */}
              <div className="rounded-xl border border-[#353B46] bg-[#171A21] p-5 space-y-4">
                <div>
                  <h3 className="text-[15px] font-semibold text-[#E8ECF3]">
                    Optional budget reference
                  </h3>
                  <p className="text-[12.5px] text-[#8690A2] mt-0.5 leading-relaxed">
                    Existing workspaces default to ₹18,000/mo in the database. Thresholds below are
                    visual only; automated alerts/notifications are not yet implemented.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#8690A2] text-[13px]">
                      ₹
                    </span>
                    <input
                      type="number"
                      min={500}
                      step={500}
                      value={budgetDraft}
                      onChange={(e) => setBudgetDraft(e.target.value)}
                      aria-label="Monthly budget reference in INR"
                      className="w-full rounded-lg border border-[#353B46] bg-[#101217] pl-7 pr-3 py-2 text-[14px] tabular-nums text-[#E8ECF3]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSaveBudget()}
                    className="h-9 px-3.5 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[13px] font-medium text-white whitespace-nowrap"
                  >
                    Save
                  </button>
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between text-[12.5px]">
                    <span className="text-[#A9B1C0]">Recorded spend vs cap</span>
                    <span className="tabular-nums text-[#E8ECF3]">
                      {hasApiRecords ? `${utilisationPct}%` : 'No records'}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[#282D38] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#5687ED]"
                      style={{ width: `${hasApiRecords ? Math.min(100, utilisationPct) : 0}%` }}
                    />
                  </div>
                </div>

                <div className="divide-y divide-[#282D37] text-[12px]">
                  {BUDGET_WARNING_EXAMPLES.map((ex) => (
                    <div key={ex.threshold} className="py-2 flex items-center justify-between gap-2">
                      <span className="text-[#A9B1C0]">{ex.label}</span>
                      <span className="tabular-nums text-[#8690A2]">
                        {formatINR((monthlyBudget * ex.threshold) / 100)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Project expenditure chart */}
            {projectBars.length > 0 && (
              <div className="rounded-xl border border-[#353B46] bg-[#171A21] p-5 space-y-3">
                <div>
                  <h3 className="text-[15px] font-semibold text-[#E8ECF3]">
                    Project expenditure vs stored budget field
                  </h3>
                  <p className="text-[12.5px] text-[#8690A2]">
                    Legacy projects default to ₹5,000/mo unless explicitly modified.
                  </p>
                </div>
                <div className="h-48 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={projectBars}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#282D37" vertical={false} />
                      <XAxis dataKey="name" stroke="#8690A2" fontSize={12} tickLine={false} axisLine={false} />
                      <YAxis
                        stroke="#8690A2"
                        fontSize={12}
                        tickLine={false}
                        axisLine={false}
                        tickFormatter={(v) => `₹${v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v}`}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#20242D',
                          border: '1px solid #353B46',
                          borderRadius: '8px',
                          fontSize: '12px',
                          color: '#E8ECF3',
                        }}
                        formatter={(v: unknown, name: unknown) => [formatINR(Number(v)), String(name)]}
                      />
                      <Bar dataKey="spend" name="Recorded spend" fill="#5687ED" radius={[4, 4, 0, 0]} barSize={28} />
                      <Bar dataKey="budget" name="Stored budget field" fill="#353B46" radius={[4, 4, 0, 0]} barSize={28} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            {/* Ledger table */}
            {hasApiRecords && (
              <div className="rounded-xl border border-[#353B46] bg-[#171A21] overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#282D37] flex items-center justify-between">
                  <h3 className="text-[15px] font-semibold text-[#E8ECF3]">Recorded API ledger</h3>
                  <span className="text-[12.5px] text-[#8690A2] tabular-nums">
                    {filteredApiRecords.length} record(s)
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="border-b border-[#282D37] text-[12px] font-medium text-[#8690A2]">
                        <th className="py-3 px-5">Date</th>
                        <th className="py-3 px-4">Provider / Model</th>
                        <th className="py-3 px-4">Tokens</th>
                        <th className="py-3 px-4">Basis</th>
                        <th className="py-3 px-4 text-right">Cost</th>
                        <th className="py-3 px-5 text-right">Delete</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#282D37]">
                      {filteredApiRecords.slice(0, 25).map((r) => (
                        <tr key={r.id}>
                          <td className="py-3 px-5 tabular-nums text-[#A9B1C0] whitespace-nowrap">
                            {r.usageDate}
                          </td>
                          <td className="py-3 px-4">
                            <span className="inline-flex items-center gap-1.5 text-[#E8ECF3] font-medium">
                              <ProviderMark id={r.provider} className="h-3.5 w-3.5" />
                              {r.model}
                            </span>
                          </td>
                          <td className="py-3 px-4 tabular-nums text-[#A9B1C0] whitespace-nowrap">
                            {formatNumber(r.inputTokens)} / {formatNumber(r.outputTokens)}
                          </td>
                          <td className="py-3 px-4 capitalize text-[#A9B1C0]">{r.costBasis}</td>
                          <td className="py-3 px-4 text-right tabular-nums text-[#E8ECF3] whitespace-nowrap">
                            {formatINR(r.recordedCostInr)}
                          </td>
                          <td className="py-3 px-5 text-right">
                            <button
                              type="button"
                              onClick={() => void handleDeleteRecord(r.id)}
                              aria-label="Delete usage record"
                              className="p-1.5 rounded-lg text-[#8690A2] hover:text-red-300 hover:bg-red-950/30"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Reference model pricing table (honestly labelled unverified) */}
            {pricingTable.length > 0 && (
              <div className="rounded-xl border border-[#353B46] bg-[#171A21] overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#282D37] space-y-1">
                  <h3 className="text-[15px] font-semibold text-[#E8ECF3]">
                    Reference model pricing (unverified illustrative baseline)
                  </h3>
                  <p className="text-[12.5px] text-[#8690A2] leading-relaxed">
                    Uses a hardcoded ₹84 USD-to-INR assumption and baseline rates — not live
                    provider pricing. Groq is free-tier only and not listed here. Confirm billing
                    directly with each provider.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="border-b border-[#282D37] text-[12px] font-medium text-[#8690A2]">
                        <th className="py-3 px-5">Provider</th>
                        <th className="py-3 px-4">Model</th>
                        <th className="py-3 px-4 text-right">Input / 1M (USD)</th>
                        <th className="py-3 px-4 text-right">Output / 1M (USD)</th>
                        <th className="py-3 px-4 text-right">FX Assumption</th>
                        <th className="py-3 px-5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#282D37] text-[#A9B1C0]">
                      {pricingTable.map((p) => (
                        <tr key={`${p.provider}-${p.model}`}>
                          <td className="py-2.5 px-5 capitalize text-[#E8ECF3]">{p.provider}</td>
                          <td className="py-2.5 px-4 font-mono text-[#E8ECF3]">{p.model}</td>
                          <td className="py-2.5 px-4 text-right tabular-nums">
                            ${p.inputPricePerMillionUsd.toFixed(2)}
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums">
                            ${p.outputPricePerMillionUsd.toFixed(2)}
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums">₹{p.usdToInrRate}</td>
                          <td className="py-2.5 px-5 text-[#8690A2]">
                            {p.verificationNote || p.pricingNote || 'Unverified — confirm on official page'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="flex items-start gap-2 text-[12.5px] text-[#8690A2]">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <p>
                Always verify actual invoices directly inside each provider&apos;s billing console.
              </p>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

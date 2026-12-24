import { useState, useEffect, useCallback, useRef } from 'react';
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
  Info,
  AlertTriangle,
  Upload,
  Plus,
  Download,
  Trash2,
  Loader2,
  LogIn,
} from 'lucide-react';
import { ProviderId, Workspace } from '../../types';
import {
  BUDGET_WARNING_EXAMPLES,
  DAILY_USAGE_TREND,
  MODEL_SPEND_BREAKDOWN,
  MONTHLY_SPEND_SERIES,
  PROJECT_SPEND,
  PROVIDER_SUMMARY_30D,
} from '../../data/mockData';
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
  type ModelPricingRef,
  type ParsedUsageRow,
} from '../../utils/usageCsv';
import { authFetch } from '../../lib/firebase';
import { ProviderMark } from '../ui/ProviderMark';
import { RiskIndicator } from '../ui/RiskIndicator';
import { FeatureStatusLabel } from '../ui/FeatureStatus';

interface UsageIntelligencePageProps {
  workspace: Workspace;
  monthlyBudget: number;
  onChangeBudget: (amount: number) => void;
  isAuthenticated?: boolean;
  onOpenAuth?: () => void;
  onRefreshSession?: () => void;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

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

export function UsageIntelligencePage({
  workspace,
  monthlyBudget,
  onChangeBudget,
  isAuthenticated = false,
  onOpenAuth,
  onRefreshSession,
  onNotify,
}: UsageIntelligencePageProps) {
  const [providerFilter, setProviderFilter] = useState<'all' | ProviderId>('all');
  const [cadence, setCadence] = useState<'daily' | 'monthly'>('daily');
  const [budgetDraft, setBudgetDraft] = useState(String(monthlyBudget));

  const [loading, setLoading] = useState(false);
  const [records, setRecords] = useState<ServerUsageRecord[]>([]);
  const [dbProjects, setDbProjects] = useState<ServerProject[]>([]);
  const [pricingTable, setPricingTable] = useState<ModelPricingRef[]>([]);

  // Manual entry form
  const [formProvider, setFormProvider] = useState<ProviderId>('openai');
  const [formModel, setFormModel] = useState('gpt-4o-mini');
  const [formProjectId, setFormProjectId] = useState<string>('');
  const [formInputTokens, setFormInputTokens] = useState('50000');
  const [formOutputTokens, setFormOutputTokens] = useState('15000');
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

  // Fetch public maintainable model pricing reference
  useEffect(() => {
    fetch('/api/model-pricing')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.pricing) setPricingTable(data.pricing);
      })
      .catch(() => {});
  }, []);

  const loadUsageData = useCallback(async () => {
    if (!isAuthenticated) return;
    setLoading(true);
    try {
      const res = await authFetch('/api/usage');
      if (!res.ok) return;
      const data = await res.json();
      setRecords(data.records ?? []);
      setDbProjects(data.projects ?? []);
    } catch {
      // Quietly keep previous state
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (isAuthenticated) {
      void loadUsageData();
    } else {
      setRecords([]);
      setDbProjects([]);
    }
  }, [isAuthenticated, loadUsageData]);

  // Keep form model aligned when switching provider
  const availableModels = pricingTable.filter((p) => p.provider === formProvider);
  useEffect(() => {
    if (availableModels.length > 0 && !availableModels.some((m) => m.model === formModel)) {
      setFormModel(availableModels[0].model);
    }
  }, [formProvider, availableModels, formModel]);

  const handleSaveBudget = async () => {
    const parsed = Number(budgetDraft);
    if (!Number.isFinite(parsed) || parsed < 500) {
      onNotify('Enter a valid budget', 'Monthly budget cap must be at least ₹500.', 'warning');
      return;
    }
    if (!isAuthenticated) {
      onChangeBudget(Math.round(parsed));
      onNotify('Demo budget updated', `Preview warning cap set to ${formatINR(parsed)}.`, 'success');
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
      onNotify('Budget cap saved', `Monthly warning cap set to ${formatINR(parsed)}.`, 'success');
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
      setFormCostInr('');
      setFormNote('');
      await loadUsageData();
      onRefreshSession?.();
      onNotify('Usage record saved', 'Added to your PostgreSQL workspace.', 'success');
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
      await loadUsageData();
      onRefreshSession?.();
      onNotify('CSV imported', `Saved ${body.importedCount} usage record(s) to PostgreSQL.`, 'success');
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
      onNotify('Record deleted', 'Removed usage record from workspace.', 'info');
    } catch {
      onNotify('Delete failed', 'Could not remove record.', 'danger');
    }
  };

  const handleExportCsv = () => {
    if (isAuthenticated) {
      downloadCSV(
        'policyguard-usage-records.csv',
        ['Date', 'Provider', 'Model', 'Project', 'Input Tokens', 'Output Tokens', 'Cost (INR)', 'Cost Basis', 'Source', 'Note'],
        filteredDbRecords.map((r) => {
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
      onNotify('Usage CSV exported', `Exported ${filteredDbRecords.length} workspace record(s).`, 'success');
    } else {
      downloadCSV(
        'policyguard-sample-usage-template.csv',
        ['provider', 'model', 'input_tokens', 'output_tokens', 'usage_date', 'cost_inr', 'cost_basis', 'note'],
        [
          ['openai', 'gpt-4o-mini', 120000, 45000, '2026-12-18', '', 'estimated', 'Support summary batch'],
          ['anthropic', 'claude-3-5-sonnet', 80000, 25000, '2026-12-19', 52.4, 'actual', 'Invoice reconciliation'],
        ]
      );
      onNotify('Sample CSV downloaded', 'Use this template for importing API usage exports.', 'info');
    }
  };

  // Compute view metrics (live PostgreSQL when signed in, preview mock data when signed out)
  const m = workspace.spendMultiplier;
  const filteredDbRecords = records.filter(
    (r) => providerFilter === 'all' || r.provider === providerFilter
  );

  const liveTotalSpend = filteredDbRecords.reduce((s, r) => s + r.recordedCostInr, 0);
  const liveActualSpend = filteredDbRecords
    .filter((r) => r.costBasis === 'actual')
    .reduce((s, r) => s + r.recordedCostInr, 0);
  const liveEstimatedSpend = filteredDbRecords
    .filter((r) => r.costBasis === 'estimated')
    .reduce((s, r) => s + r.recordedCostInr, 0);
  const liveInput = filteredDbRecords.reduce((s, r) => s + r.inputTokens, 0);
  const liveOutput = filteredDbRecords.reduce((s, r) => s + r.outputTokens, 0);

  const demoProviders = PROVIDER_SUMMARY_30D.map((p) => ({
    ...p,
    spend: Math.round(p.spend * m),
    requests: Math.round(p.requests * m),
    inputTokens: Math.round(p.inputTokens * m),
    outputTokens: Math.round(p.outputTokens * m),
  }));
  const filteredDemoProviders =
    providerFilter === 'all' ? demoProviders : demoProviders.filter((p) => p.id === providerFilter);

  const totalSpend = isAuthenticated
    ? liveTotalSpend
    : filteredDemoProviders.reduce((sum, p) => sum + p.spend, 0);
  const totalInput = isAuthenticated
    ? liveInput
    : filteredDemoProviders.reduce((sum, p) => sum + p.inputTokens, 0);
  const totalOutput = isAuthenticated
    ? liveOutput
    : filteredDemoProviders.reduce((sum, p) => sum + p.outputTokens, 0);

  const { utilisationPct } = evaluateBudgetThresholds(totalSpend, monthlyBudget);

  // Build daily trend series from DB rows when authenticated
  const liveTrendMap = new Map<string, { label: string; openai: number; anthropic: number; gemini: number }>();
  for (const r of filteredDbRecords) {
    const key = cadence === 'daily' ? r.usageDate : r.usageDate.slice(0, 7);
    const cur = liveTrendMap.get(key) ?? { label: key, openai: 0, anthropic: 0, gemini: 0 };
    cur[r.provider] += r.recordedCostInr;
    liveTrendMap.set(key, cur);
  }
  const liveTrendData = Array.from(liveTrendMap.values()).sort((a, b) => a.label.localeCompare(b.label));

  const trendData = isAuthenticated
    ? liveTrendData
    : cadence === 'daily'
      ? DAILY_USAGE_TREND.map((d) => ({
          label: d.day,
          openai: Math.round(d.openai * m),
          anthropic: Math.round(d.anthropic * m),
          gemini: Math.round(d.gemini * m),
        }))
      : MONTHLY_SPEND_SERIES['30d'].map((d) => ({
          label: d.label,
          openai: Math.round(d.openai * m),
          anthropic: Math.round(d.anthropic * m),
          gemini: Math.round(d.gemini * m),
        }));

  // Provider summaries for live mode
  const liveProviderTotals = (['openai', 'anthropic', 'gemini'] as ProviderId[]).map((id) => {
    const rows = records.filter((r) => r.provider === id);
    return {
      id,
      name: providerDisplayName(id),
      spend: rows.reduce((s, r) => s + r.recordedCostInr, 0),
      inputTokens: rows.reduce((s, r) => s + r.inputTokens, 0),
      outputTokens: rows.reduce((s, r) => s + r.outputTokens, 0),
      requests: rows.length,
      dataSource: rows.some((r) => r.costBasis === 'actual') ? 'Actual + est.' : 'Estimated / CSV',
    };
  });

  const providerCards = isAuthenticated ? liveProviderTotals : demoProviders;

  const projectBars = isAuthenticated
    ? dbProjects
        .filter((p) => providerFilter === 'all' || p.primaryProvider === providerFilter)
        .map((p) => ({
          id: String(p.id),
          name: p.name,
          owner: p.ownerLabel,
          primaryProvider: p.primaryProvider,
          spend: records.filter((r) => r.projectId === p.id).reduce((s, r) => s + r.recordedCostInr, 0),
          budget: p.monthlyBudgetInr || 1,
        }))
    : PROJECT_SPEND.filter(
        (proj) => providerFilter === 'all' || proj.primaryProvider === providerFilter
      ).map((proj) => ({
        id: proj.id,
        name: proj.name,
        owner: proj.owner,
        primaryProvider: proj.primaryProvider,
        spend: Math.round(proj.spend * m),
        budget: Math.round(proj.budget * m),
      }));

  const modelSummary = isAuthenticated
    ? Array.from(
        filteredDbRecords
          .reduce((map, r) => {
            const key = `${r.provider}:${r.model}`;
            const cur = map.get(key) ?? {
              model: r.model,
              providerLabel: providerDisplayName(r.provider),
              requests: 0,
              inputTokens: 0,
              outputTokens: 0,
              spend: 0,
            };
            cur.requests += 1;
            cur.inputTokens += r.inputTokens;
            cur.outputTokens += r.outputTokens;
            cur.spend += r.recordedCostInr;
            map.set(key, cur);
            return map;
          }, new Map<string, { model: string; providerLabel: string; requests: number; inputTokens: number; outputTokens: number; spend: number }>())
          .values()
      )
    : MODEL_SPEND_BREAKDOWN.filter(
        (item) => providerFilter === 'all' || item.provider === providerFilter
      ).map((item) => ({
        ...item,
        spend: Math.round(item.spend * m),
        requests: Math.round(item.requests * m),
        inputTokens: Math.round(item.inputTokens * m),
        outputTokens: Math.round(item.outputTokens * m),
      }));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <FeatureStatusLabel status="beta" />
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="font-medium text-blue-400">
              {isAuthenticated
                ? 'Live Workspace · Persisted manual & CSV API usage'
                : 'Demo Environment · Sample data only; sign in to import real records'}
            </span>
          </div>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1.5">
            AI Usage Intelligence
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Track token usage, import provider CSV exports, separate actual vs estimated costs, and
            configure budget alerts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#243452] bg-[#10192D] hover:bg-[#142038] text-xs font-medium text-white transition-colors whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{isAuthenticated ? 'Export CSV' : 'Download CSV template'}</span>
          </button>

          <div className="inline-flex items-center p-1 rounded-lg bg-[#0B1222] border border-[#1C2942]">
            {(['all', 'openai', 'anthropic', 'gemini'] as const).map((id) => {
              const active = providerFilter === id;
              const label =
                id === 'all'
                  ? 'All'
                  : id === 'openai'
                    ? 'OpenAI'
                    : id === 'anthropic'
                      ? 'Anthropic'
                      : 'Gemini';
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setProviderFilter(id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    active ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Monitoring disclosure */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[#1C2942] bg-[#0B1222] px-4 py-3 text-xs text-slate-300 leading-relaxed">
        <div className="flex items-start gap-2.5">
          <Info className="h-4 w-4 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
          <p>
            <strong className="text-white font-medium">Data transparency:</strong> Consumer
            ChatGPT, Claude, or Gemini subscriptions are{' '}
            <strong className="text-white font-medium">not</strong> automatically tracked. Enter
            records manually or import exported API billing CSVs.
          </p>
        </div>
        {!isAuthenticated && onOpenAuth && (
          <button
            type="button"
            onClick={onOpenAuth}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white shrink-0 whitespace-nowrap"
          >
            <LogIn className="h-3.5 w-3.5" />
            <span>Sign in</span>
          </button>
        )}
      </div>

      {/* Top Metrics */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5">
          <p className="text-xs text-slate-400">
            {isAuthenticated ? 'Recorded API spend' : '30-day API spend (demo)'}
          </p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-white mt-2">
            {formatINR(totalSpend)}
          </p>
          <p className="text-[11.5px] text-slate-400 mt-1.5">
            {utilisationPct}% of {formatINR(monthlyBudget)} budget
          </p>
        </div>
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5">
          <p className="text-xs text-slate-400">
            {isAuthenticated ? 'Actual vs Estimated' : 'Estimated monthly total'}
          </p>
          {isAuthenticated ? (
            <>
              <p className="text-xl font-semibold font-mono tabular-nums text-emerald-300 mt-2">
                {formatINR(liveActualSpend)} <span className="text-xs text-slate-400">actual</span>
              </p>
              <p className="text-[11.5px] font-mono tabular-nums text-blue-300 mt-1">
                {formatINR(liveEstimatedSpend)} estimated
              </p>
            </>
          ) : (
            <>
              <p className="text-2xl font-semibold font-mono tabular-nums text-blue-300 mt-2">
                {formatINR(Math.round(totalSpend * 1.13))}
              </p>
              <p className="text-[11.5px] text-slate-400 mt-1.5">Estimated run-rate (illustrative)</p>
            </>
          )}
        </div>
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5">
          <p className="text-xs text-slate-400">Input tokens</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-white mt-2">
            {formatCompactTokens(totalInput)}
          </p>
          <p className="text-[11.5px] text-slate-400 mt-1.5">Prompt &amp; context tokens</p>
        </div>
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5">
          <p className="text-xs text-slate-400">Output tokens</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-white mt-2">
            {formatCompactTokens(totalOutput)}
          </p>
          <p className="text-[11.5px] text-slate-400 mt-1.5">Completion tokens</p>
        </div>
      </section>

      {/* Manual Entry & CSV Import (Live Workspace) */}
      {isAuthenticated && (
        <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <form
            onSubmit={handleAddManualEntry}
            className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 space-y-4"
          >
            <div className="flex items-center gap-2 pb-3 border-b border-[#17233A]">
              <Plus className="h-4 w-4 text-blue-400" />
              <div>
                <h2 className="text-[15px] font-semibold text-white">Add Manual Usage Record</h2>
                <p className="text-xs text-slate-400">
                  Leave cost blank to auto-estimate from the reference pricing table.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Provider</label>
                <select
                  value={formProvider}
                  onChange={(e) => setFormProvider(e.target.value as ProviderId)}
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                >
                  <option value="openai">OpenAI</option>
                  <option value="anthropic">Anthropic Claude</option>
                  <option value="gemini">Google Gemini</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Model</label>
                <input
                  list="pg-models-list"
                  value={formModel}
                  onChange={(e) => setFormModel(e.target.value)}
                  required
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                />
                <datalist id="pg-models-list">
                  {availableModels.map((mItem) => (
                    <option key={mItem.model} value={mItem.model} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Project</label>
                <select
                  value={formProjectId}
                  onChange={(e) => setFormProjectId(e.target.value)}
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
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
                <label className="block text-slate-400 mb-1">Usage date</label>
                <input
                  type="date"
                  required
                  value={formDate}
                  onChange={(e) => setFormDate(e.target.value)}
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Input tokens</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={formInputTokens}
                  onChange={(e) => setFormInputTokens(e.target.value)}
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 font-mono text-slate-100"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Output tokens</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={formOutputTokens}
                  onChange={(e) => setFormOutputTokens(e.target.value)}
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 font-mono text-slate-100"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Cost in INR (optional)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={formCostInr}
                  onChange={(e) => setFormCostInr(e.target.value)}
                  placeholder="Auto-estimate if blank"
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 font-mono text-slate-100"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Cost basis</label>
                <select
                  value={formCostInr.trim() ? formCostBasis : 'estimated'}
                  disabled={!formCostInr.trim()}
                  onChange={(e) => setFormCostBasis(e.target.value as 'actual' | 'estimated')}
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100 disabled:opacity-50"
                >
                  <option value="estimated">Estimated</option>
                  <option value="actual">Actual (from invoice)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={formNote}
                onChange={(e) => setFormNote(e.target.value)}
                placeholder="Optional note (e.g., sprint review or invoice ID)"
                className="flex-1 rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-slate-100"
              />
              <button
                type="submit"
                disabled={savingEntry}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap"
              >
                {savingEntry ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                <span>Save record</span>
              </button>
            </div>
          </form>

          {/* CSV Import */}
          <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#17233A]">
                <div className="flex items-center gap-2">
                  <Upload className="h-4 w-4 text-violet-400" />
                  <div>
                    <h2 className="text-[15px] font-semibold text-white">Import Usage CSV</h2>
                    <p className="text-xs text-slate-400">
                      Up to 200 rows per batch. Validates columns, dates, and cost basis.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const parsed = parseUsageCsv(SAMPLE_USAGE_CSV);
                    setCsvPreviewRows(parsed.rows);
                    setCsvErrors(parsed.errors);
                  }}
                  className="text-xs font-medium text-violet-300 hover:text-violet-200 whitespace-nowrap"
                >
                  Load sample CSV
                </button>
              </div>

              <input
                ref={fileRef}
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => handleCsvFile(e.target.files?.[0])}
                className="block w-full text-xs text-slate-400 file:mr-3 file:rounded-lg file:border file:border-[#243452] file:bg-[#10192D] file:px-3 file:py-2 file:text-xs file:font-medium file:text-white hover:file:bg-[#16233C]"
              />

              <p className="text-[11px] font-mono text-slate-500 break-all">
                Columns: provider,model,input_tokens,output_tokens,usage_date,cost_inr,cost_basis,note
              </p>

              {csvErrors.length > 0 && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-950/15 p-3 text-xs text-amber-200 space-y-1 max-h-24 overflow-y-auto">
                  {csvErrors.map((err, i) => (
                    <p key={i}>{err}</p>
                  ))}
                </div>
              )}

              {csvPreviewRows.length > 0 && (
                <div className="rounded-lg border border-[#1C2942] bg-[#060B16] p-3 text-xs text-slate-300 space-y-1.5">
                  <p className="font-medium text-emerald-300">
                    Ready to import {csvPreviewRows.length} validated row(s)
                  </p>
                  {csvPreviewRows.slice(0, 3).map((r, i) => (
                    <p key={i} className="font-mono text-[11px] text-slate-400 truncate">
                      {r.usageDate} · {r.provider}/{r.model} · {r.inputTokens} in / {r.outputTokens} out ({r.costBasis})
                    </p>
                  ))}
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
                  className="px-3 py-2 rounded-lg border border-[#1C2942] text-xs text-slate-300 hover:text-white"
                >
                  Clear preview
                </button>
              )}
              <button
                type="button"
                disabled={csvPreviewRows.length === 0 || importingCsv}
                onClick={handleImportCsv}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-45 text-xs font-medium text-white"
              >
                {importingCsv ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                <span>Import {csvPreviewRows.length || ''} row(s)</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Provider cards */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {providerCards.map((p) => {
          const muted = providerFilter !== 'all' && providerFilter !== p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setProviderFilter(providerFilter === p.id ? 'all' : p.id)}
              className={`text-left rounded-xl border p-5 transition-colors ${
                muted
                  ? 'border-[#17233A] bg-[#080E1C] opacity-55 hover:opacity-85'
                  : 'border-[#1C2942] bg-[#0B1222] hover:bg-[#10192D]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <ProviderMark id={p.id} className="h-5 w-5" />
                  <h2 className="text-sm font-semibold text-white">{p.name}</h2>
                </div>
                <span className="text-[11px] text-slate-400">{p.dataSource}</span>
              </div>
              <p className="text-2xl font-semibold font-mono tabular-nums text-white mt-3">
                {formatINR(p.spend)}
              </p>
              <div className="grid grid-cols-2 gap-3 mt-4 pt-3 border-t border-[#17233A] text-xs">
                <div>
                  <span className="text-slate-500">Input / Output</span>
                  <p className="font-mono tabular-nums text-slate-200 mt-0.5">
                    {formatCompactTokens(p.inputTokens)} / {formatCompactTokens(p.outputTokens)}
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-slate-500">{isAuthenticated ? 'Records' : 'Requests'}</span>
                  <p className="font-mono tabular-nums text-slate-200 mt-0.5">
                    {formatNumber(p.requests)}
                  </p>
                </div>
              </div>
            </button>
          );
        })}
      </section>

      {/* Usage trend chart + budget configuration */}
      <section className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-2 rounded-xl border border-[#1C2942] bg-[#0B1222] p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#17233A]">
            <div>
              <h2 className="text-[15px] font-semibold text-white">Provider Comparison Trend</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {cadence === 'daily' ? 'Daily API expenditure (INR)' : 'Monthly expenditure (INR)'}
              </p>
            </div>
            <div className="inline-flex items-center p-1 rounded-lg bg-[#080E1C] border border-[#1C2942] self-start sm:self-auto">
              <button
                type="button"
                onClick={() => setCadence('daily')}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  cadence === 'daily' ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Daily
              </button>
              <button
                type="button"
                onClick={() => setCadence('monthly')}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  cadence === 'monthly' ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Monthly
              </button>
            </div>
          </div>

          {trendData.length === 0 ? (
            <div className="h-72 flex items-center justify-center text-sm text-slate-400">
              {loading ? 'Loading usage records...' : 'Import a CSV or add a usage record above to populate charts.'}
            </div>
          ) : (
            <div className="h-72 w-full mt-4">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trendData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#18243B" vertical={false} />
                  <XAxis dataKey="label" stroke="#64748B" fontSize={12} tickLine={false} axisLine={false} />
                  <YAxis
                    stroke="#64748B"
                    fontSize={12}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v) => `₹${v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v}`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E172A',
                      border: '1px solid #243452',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#F1F5F9',
                    }}
                    formatter={(value: unknown, name: unknown) => [
                      formatINR(Number(value)),
                      String(name).charAt(0).toUpperCase() + String(name).slice(1),
                    ]}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                  {(providerFilter === 'all' || providerFilter === 'openai') && (
                    <Line type="monotone" dataKey="openai" name="OpenAI" stroke="#3B82F6" strokeWidth={2.2} dot={{ r: 3 }} />
                  )}
                  {(providerFilter === 'all' || providerFilter === 'anthropic') && (
                    <Line type="monotone" dataKey="anthropic" name="Anthropic" stroke="#8B5CF6" strokeWidth={2.2} dot={{ r: 3 }} />
                  )}
                  {(providerFilter === 'all' || providerFilter === 'gemini') && (
                    <Line type="monotone" dataKey="gemini" name="Gemini" stroke="#10B981" strokeWidth={2.2} dot={{ r: 3 }} />
                  )}
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Budget Configuration */}
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 flex flex-col justify-between space-y-5">
          <div>
            <h2 className="text-[15px] font-semibold text-white">Budget Configuration</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Set a monthly spending cap with 50% / 75% / 90% warning thresholds.
            </p>

            <div className="mt-4 flex items-center gap-2">
              <div className="relative flex-1">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">₹</span>
                <input
                  type="number"
                  min={500}
                  step={500}
                  value={budgetDraft}
                  onChange={(e) => setBudgetDraft(e.target.value)}
                  aria-label="Monthly budget cap in INR"
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] pl-7 pr-3 py-2 text-sm font-mono tabular-nums text-white focus:border-blue-500 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={handleSaveBudget}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition-colors whitespace-nowrap"
              >
                Save cap
              </button>
            </div>

            <div className="mt-4">
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-slate-400">Current utilisation</span>
                <span className="font-mono tabular-nums text-white">{utilisationPct}%</span>
              </div>
              <div className="h-2.5 rounded-full bg-[#16223A] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    utilisationPct >= 90
                      ? 'bg-red-500'
                      : utilisationPct >= 75
                        ? 'bg-amber-500'
                        : 'bg-emerald-500'
                  }`}
                  style={{ width: `${Math.min(100, utilisationPct)}%` }}
                />
              </div>
            </div>
          </div>

          <div className="divide-y divide-[#17233A] pt-2 border-t border-[#17233A]">
            {BUDGET_WARNING_EXAMPLES.map((ex) => {
              const triggered = utilisationPct >= ex.threshold;
              return (
                <div key={ex.threshold} className="py-3 first:pt-2 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white">{ex.label}</span>
                    <RiskIndicator level={ex.tone} />
                  </div>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                    {ex.description}{' '}
                    <span className={triggered ? 'text-amber-300 font-medium' : 'text-slate-500'}>
                      {triggered
                        ? '· Threshold reached'
                        : `· Triggers at ${formatINR((monthlyBudget * ex.threshold) / 100)}`}
                    </span>
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Model table + Project-wise spend */}
      <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#17233A]">
            <h2 className="text-[15px] font-semibold text-white">Model-wise Expenditure Breakdown</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {isAuthenticated ? 'Aggregated from your workspace records' : 'Simulated tokens and cost by model tier'}
            </p>
          </div>
          {modelSummary.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">No usage records yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#17233A] text-xs font-medium text-slate-400">
                    <th className="py-3 px-5">Model</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">Input</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">Output</th>
                    <th className="py-3 px-5 text-right whitespace-nowrap">Spend</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#17233A] text-[13px]">
                  {modelSummary.map((item) => (
                    <tr key={`${item.providerLabel}-${item.model}`} className="hover:bg-[#10192D]/80 transition-colors">
                      <td className="py-3 px-5">
                        <p className="font-medium text-white">{item.model}</p>
                        <p className="text-xs text-slate-500">
                          {item.providerLabel} · {formatNumber(item.requests)} {isAuthenticated ? 'entry(s)' : 'reqs'}
                        </p>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {formatCompactTokens(item.inputTokens)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {formatCompactTokens(item.outputTokens)}
                      </td>
                      <td className="py-3 px-5 text-right font-mono tabular-nums text-white font-medium whitespace-nowrap">
                        {formatINR(item.spend)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5">
          <div className="pb-4 border-b border-[#17233A]">
            <h2 className="text-[15px] font-semibold text-white">Project-wise Expenditure</h2>
            <p className="text-xs text-slate-400 mt-0.5">Spend vs allocated project budget (INR)</p>
          </div>
          {projectBars.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">Create a project in the Projects page to attribute usage.</div>
          ) : (
            <>
              <div className="h-44 w-full mt-3">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={projectBars} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#18243B" vertical={false} />
                    <XAxis
                      dataKey="name"
                      stroke="#64748B"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v: string) => v.split(' ').slice(0, 2).join(' ')}
                    />
                    <YAxis
                      stroke="#64748B"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) => `₹${v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v}`}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0E172A',
                        border: '1px solid #243452',
                        borderRadius: '8px',
                        fontSize: '12px',
                        color: '#F1F5F9',
                      }}
                      formatter={(v: unknown, name: unknown) => [formatINR(Number(v)), String(name)]}
                    />
                    <Bar dataKey="spend" name="Spend" fill="#3B82F6" radius={[4, 4, 0, 0]} barSize={26} />
                    <Bar dataKey="budget" name="Budget cap" fill="#1E2F4D" radius={[4, 4, 0, 0]} barSize={26} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="divide-y divide-[#17233A] mt-3">
                {projectBars.map((proj) => {
                  const pct = Math.round((proj.spend / proj.budget) * 100);
                  return (
                    <div key={proj.id} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                      <div className="min-w-0">
                        <p className="text-slate-100 font-medium truncate">{proj.name}</p>
                        <p className="text-xs text-slate-500">
                          {proj.owner} · {providerDisplayName(proj.primaryProvider)}
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <p className="text-xs text-white">
                          {formatINR(proj.spend)} / {formatINR(proj.budget)}
                        </p>
                        <p className={`text-[11px] ${pct >= 80 ? 'text-amber-400' : 'text-slate-400'}`}>
                          {pct}% utilised
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </section>

      {/* Persisted Records Ledger (when signed in) */}
      {isAuthenticated && records.length > 0 && (
        <section className="rounded-xl border border-[#1C2942] bg-[#0B1222] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#17233A] flex items-center justify-between">
            <div>
              <h2 className="text-[15px] font-semibold text-white">Imported &amp; Manual Usage Ledger</h2>
              <p className="text-xs text-slate-400">Stored in PostgreSQL with actual vs estimated cost basis.</p>
            </div>
            <span className="font-mono text-xs text-slate-400">{filteredDbRecords.length} record(s)</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#17233A] text-xs font-medium text-slate-400">
                  <th className="py-3 px-5">Date</th>
                  <th className="py-3 px-4">Provider / Model</th>
                  <th className="py-3 px-4">Tokens (in/out)</th>
                  <th className="py-3 px-4">Cost Basis</th>
                  <th className="py-3 px-4 text-right">Cost</th>
                  <th className="py-3 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#17233A] text-xs">
                {filteredDbRecords.slice(0, 25).map((r) => (
                  <tr key={r.id} className="hover:bg-[#10192D]/70">
                    <td className="py-3 px-5 font-mono text-slate-300 whitespace-nowrap">{r.usageDate}</td>
                    <td className="py-3 px-4">
                      <p className="text-slate-100 font-medium">{r.model}</p>
                      <p className="text-[11px] text-slate-500">
                        {providerDisplayName(r.provider)} · {r.source}
                      </p>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-300 whitespace-nowrap">
                      {formatNumber(r.inputTokens)} / {formatNumber(r.outputTokens)}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium ${
                          r.costBasis === 'actual'
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35'
                            : 'bg-blue-500/15 text-blue-300 border border-blue-500/35'
                        }`}
                      >
                        {r.costBasis}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-white whitespace-nowrap">
                      {formatINR(r.recordedCostInr)}
                    </td>
                    <td className="py-3 px-5 text-right">
                      <button
                        type="button"
                        onClick={() => handleDeleteRecord(r.id)}
                        aria-label="Delete usage record"
                        className="p-1.5 rounded text-slate-400 hover:text-red-300 hover:bg-red-950/30"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Reference Model Pricing Table */}
      {pricingTable.length > 0 && (
        <section className="rounded-xl border border-[#1C2942] bg-[#0B1222] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#17233A]">
            <h2 className="text-[15px] font-semibold text-white">Reference Model Pricing Table</h2>
            <p className="text-xs text-slate-400">
              Used strictly for estimated cost calculations when invoice costs are not provided. Verify billing directly with each provider.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#17233A] font-medium text-slate-400">
                  <th className="py-3 px-5">Provider</th>
                  <th className="py-3 px-4">Model</th>
                  <th className="py-3 px-4 text-right">Input / 1M (USD)</th>
                  <th className="py-3 px-4 text-right">Output / 1M (USD)</th>
                  <th className="py-3 px-4 text-right">FX Rate</th>
                  <th className="py-3 px-5">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#17233A] text-slate-300">
                {pricingTable.map((p) => (
                  <tr key={`${p.provider}-${p.model}`}>
                    <td className="py-2.5 px-5 capitalize text-slate-200">{p.provider}</td>
                    <td className="py-2.5 px-4 font-mono text-white">{p.model}</td>
                    <td className="py-2.5 px-4 text-right font-mono">${p.inputPricePerMillionUsd.toFixed(2)}</td>
                    <td className="py-2.5 px-4 text-right font-mono">${p.outputPricePerMillionUsd.toFixed(2)}</td>
                    <td className="py-2.5 px-4 text-right font-mono">₹{p.usdToInrRate}</td>
                    <td className="py-2.5 px-5 text-slate-500">{p.pricingNote}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <div className="flex items-start gap-2.5 text-xs text-slate-500 leading-relaxed">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-slate-500" />
        <p>
          Always reconcile final billing amounts directly inside each AI provider&apos;s official
          billing console.
        </p>
      </div>
    </div>
  );
}

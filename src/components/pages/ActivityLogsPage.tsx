import { useState, useMemo, useEffect, useCallback } from 'react';
import { Search, Download, RotateCcw, RefreshCw, LogIn } from 'lucide-react';
import { ActivityLogEntry, AgentDecision, ProviderId, RiskLevel } from '../../types';
import { downloadCSV, providerDisplayName, providerShortName } from '../../utils/format';
import { authFetch } from '../../lib/firebase';
import { DecisionIndicator, RiskIndicator } from '../ui/RiskIndicator';

interface ActivityLogsPageProps {
  logs: ActivityLogEntry[];
  isAuthenticated?: boolean;
  onOpenAuth?: () => void;
  onNotify: (title: string, description?: string, tone?: 'info' | 'success') => void;
}

interface ServerLogRow {
  id: number;
  actorLabel: string;
  projectLabel: string;
  provider: string;
  activityType: string;
  severity: string;
  summary: string;
  decision: string;
  createdAt: string;
}

export function ActivityLogsPage({
  logs,
  isAuthenticated = false,
  onOpenAuth,
  onNotify,
}: ActivityLogsPageProps) {
  const [query, setQuery] = useState('');
  const [severity, setSeverity] = useState<'all' | RiskLevel>('all');
  const [provider, setProvider] = useState<'all' | ProviderId>('all');
  const [activityType, setActivityType] = useState('all');
  const [dateWindow, setDateWindow] = useState<'all' | '24h' | '7d' | '30d'>('all');

  const [loading, setLoading] = useState(false);
  const [dbLogs, setDbLogs] = useState<ActivityLogEntry[]>([]);

  const loadDbLogs = useCallback(async () => {
    if (!isAuthenticated) return;
    setLoading(true);
    try {
      const res = await authFetch('/api/activity-logs');
      if (!res.ok) return;
      const data = (await res.json()) as { logs: ServerLogRow[] };
      const mapped: ActivityLogEntry[] = (data.logs ?? []).map((row) => {
        const dt = new Date(row.createdAt);
        const safeProv: ProviderId =
          row.provider === 'anthropic' || row.provider === 'gemini' ? row.provider : 'openai';
        const safeRisk: RiskLevel =
          row.severity === 'Critical' || row.severity === 'High'
            ? 'High'
            : row.severity === 'Medium'
              ? 'Medium'
              : 'Low';
        const safeDec: AgentDecision =
          row.decision === 'Blocked' || row.decision === 'Review' ? row.decision : 'Allowed';
        return {
          id: `db-log-${row.id}`,
          timestamp: Number.isNaN(dt.getTime())
            ? row.createdAt
            : dt.toLocaleString('en-IN', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              }),
          dateKey: Number.isNaN(dt.getTime()) ? '2026-12-20' : dt.toISOString().slice(0, 10),
          provider: safeProv,
          user: row.actorLabel || 'Workspace',
          project: row.projectLabel || '—',
          activity: row.summary,
          category: row.activityType,
          risk: safeRisk,
          decision: safeDec,
          note: row.provider ? providerShortName(safeProv) : 'System event',
        };
      });
      setDbLogs(mapped);
    } catch {
      // Quietly retain state
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (isAuthenticated) {
      void loadDbLogs();
    } else {
      setDbLogs([]);
    }
  }, [isAuthenticated, loadDbLogs]);

  const sourceLogs = isAuthenticated ? dbLogs : logs;

  const uniqueTypes = useMemo(() => {
    const set = new Set(sourceLogs.map((l) => l.category));
    return Array.from(set).sort();
  }, [sourceLogs]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const nowMs = Date.now();
    return sourceLogs.filter((entry) => {
      const matchSeverity = severity === 'all' || entry.risk === severity;
      const matchProvider = provider === 'all' || entry.provider === provider;
      const matchType = activityType === 'all' || entry.category === activityType;

      let matchDate = true;
      if (dateWindow !== 'all') {
        const entryMs = new Date(`${entry.dateKey}T12:00:00Z`).getTime();
        const refMs = isAuthenticated ? nowMs : new Date('2026-12-20T23:59:59Z').getTime();
        const diffDays = (refMs - entryMs) / (1000 * 60 * 60 * 24);
        if (dateWindow === '24h') matchDate = diffDays <= 1.2;
        if (dateWindow === '7d') matchDate = diffDays <= 7.5;
        if (dateWindow === '30d') matchDate = diffDays <= 30.5;
      }

      const matchQuery =
        !q ||
        entry.activity.toLowerCase().includes(q) ||
        entry.user.toLowerCase().includes(q) ||
        entry.project.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q) ||
        providerDisplayName(entry.provider).toLowerCase().includes(q);

      return matchSeverity && matchProvider && matchType && matchDate && matchQuery;
    });
  }, [sourceLogs, query, severity, provider, activityType, dateWindow, isAuthenticated]);

  const handleReset = () => {
    setQuery('');
    setSeverity('all');
    setProvider('all');
    setActivityType('all');
    setDateWindow('all');
  };

  const handleExport = () => {
    downloadCSV(
      isAuthenticated ? 'policyguard-activity-logs.csv' : 'policyguard-demo-activity-logs.csv',
      ['Date and Time', 'Provider', 'User / Agent', 'Project', 'Category', 'Activity', 'Risk Level', 'Decision', 'Note'],
      filtered.map((row) => [
        row.timestamp,
        providerDisplayName(row.provider),
        row.user,
        row.project,
        row.category,
        row.activity,
        row.risk,
        row.decision,
        row.note,
      ])
    );
    onNotify('Activity logs exported', `Downloaded ${filtered.length} row(s) as CSV.`, 'success');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-blue-400">
            {isAuthenticated
              ? 'Persistent audit trail · Redacts secrets & unnecessary raw prompts'
              : 'Demo audit trail · Sign in to persist real workspace events'}
          </p>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1">
            Activity Logs
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Filterable history of policy assessments, usage imports, project changes, governance
            rules, and approval decisions.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          {!isAuthenticated && onOpenAuth && (
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white whitespace-nowrap"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Sign in</span>
            </button>
          )}
          {isAuthenticated && (
            <button
              type="button"
              onClick={() => void loadDbLogs()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#243452] bg-[#10192D] hover:bg-[#142038] text-xs font-medium text-slate-200 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#243452] bg-[#10192D] hover:bg-[#142038] text-xs font-medium text-white transition-colors whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Filters toolbar */}
      <section className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-4 space-y-3">
        <div className="flex flex-col lg:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search user, agent, project, or activity..."
              aria-label="Search activity logs"
              className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] pl-9 pr-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={activityType}
              onChange={(e) => setActivityType(e.target.value)}
              aria-label="Filter by activity type"
              className="rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              <option value="all">All event types</option>
              {uniqueTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            <select
              value={dateWindow}
              onChange={(e) => setDateWindow(e.target.value as typeof dateWindow)}
              aria-label="Filter by date range"
              className="rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              <option value="all">All dates</option>
              <option value="24h">Last 24 hours</option>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
            </select>

            <select
              value={severity}
              onChange={(e) => setSeverity(e.target.value as typeof severity)}
              aria-label="Filter by severity"
              className="rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              <option value="all">All severities</option>
              <option value="High">High risk</option>
              <option value="Medium">Medium risk</option>
              <option value="Low">Low risk</option>
            </select>

            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value as typeof provider)}
              aria-label="Filter by provider"
              className="rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              <option value="all">All providers</option>
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic Claude</option>
              <option value="gemini">Google Gemini</option>
            </select>

            {(query || severity !== 'all' || provider !== 'all' || activityType !== 'all' || dateWindow !== 'all') && (
              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Table */}
      <section className="rounded-xl border border-[#1C2942] bg-[#0B1222] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#17233A] text-xs font-medium text-slate-400">
                <th className="py-3 px-5 whitespace-nowrap">Date &amp; time</th>
                <th className="py-3 px-4 whitespace-nowrap">Provider</th>
                <th className="py-3 px-4 whitespace-nowrap">User / Agent</th>
                <th className="py-3 px-4 whitespace-nowrap">Project</th>
                <th className="py-3 px-4">Activity</th>
                <th className="py-3 px-4 whitespace-nowrap">Risk</th>
                <th className="py-3 px-5 whitespace-nowrap">Decision</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#17233A] text-[13px]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-sm text-slate-400">
                    {loading
                      ? 'Loading activity logs...'
                      : 'No activity log entries match your current filters.'}
                  </td>
                </tr>
              ) : (
                filtered.map((row) => (
                  <tr key={row.id} className="hover:bg-[#10192D]/80 transition-colors align-top">
                    <td className="py-3.5 px-5 font-mono text-xs tabular-nums text-slate-400 whitespace-nowrap">
                      {row.timestamp}
                    </td>
                    <td className="py-3.5 px-4 text-slate-200 whitespace-nowrap">
                      {providerShortName(row.provider)}
                    </td>
                    <td className="py-3.5 px-4 font-medium text-white whitespace-nowrap">
                      {row.user}
                    </td>
                    <td className="py-3.5 px-4 text-slate-300 whitespace-nowrap">{row.project}</td>
                    <td className="py-3.5 px-4 min-w-[230px]">
                      <p className="text-slate-100">{row.activity}</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {row.category} · {row.note}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <RiskIndicator level={row.risk} />
                    </td>
                    <td className="py-3.5 px-5 whitespace-nowrap">
                      <DecisionIndicator decision={row.decision} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="px-5 py-3 border-t border-[#17233A] flex items-center justify-between text-xs text-slate-400">
          <span className="font-mono tabular-nums">
            Showing {filtered.length} of {sourceLogs.length} events
          </span>
          <span>{isAuthenticated ? 'Persisted in PostgreSQL' : 'Illustrative local history'}</span>
        </div>
      </section>
    </div>
  );
}

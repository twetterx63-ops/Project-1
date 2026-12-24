import { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, BarChart3, ShieldAlert, Bot } from 'lucide-react';
import { AgentActivity, PolicyAnalysisResult, ProviderId, Workspace } from '../../types';
import {
  MONTHLY_SPEND_SERIES,
  PROJECT_SPEND,
  PROVIDER_SUMMARY_30D,
  RECENT_POLICY_ALERTS,
} from '../../data/mockData';
import { authFetch } from '../../lib/firebase';
import {
  downloadCSV,
  formatCompactTokens,
  formatINR,
  formatNumber,
  providerDisplayName,
} from '../../utils/format';

interface ReportsPageProps {
  workspace: Workspace;
  agentActivities: AgentActivity[];
  policyHistory: PolicyAnalysisResult[];
  isAuthenticated?: boolean;
  onNotify: (title: string, description?: string, tone?: 'info' | 'success') => void;
}

interface LiveUsageRow {
  usageDate: string;
  provider: ProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  recordedCostInr: number;
  costBasis: string;
  source: string;
}

interface LiveAssessmentRow {
  createdAt: string;
  provider: ProviderId;
  category: string;
  severity: string;
  riskScore: number;
  engineMode: string;
}

interface LiveEventRow {
  createdAt: string;
  agentName: string;
  provider: ProviderId;
  actionSummary: string;
  detail: string;
  riskSeverity: string;
  decision: string;
}

export function ReportsPage({
  workspace,
  agentActivities,
  policyHistory,
  isAuthenticated = false,
  onNotify,
}: ReportsPageProps) {
  const [liveUsage, setLiveUsage] = useState<LiveUsageRow[]>([]);
  const [liveAssessments, setLiveAssessments] = useState<LiveAssessmentRow[]>([]);
  const [liveEvents, setLiveEvents] = useState<LiveEventRow[]>([]);

  useEffect(() => {
    if (!isAuthenticated) return;
    Promise.all([
      authFetch('/api/usage').then((r) => (r.ok ? r.json() : null)),
      authFetch('/api/assessments').then((r) => (r.ok ? r.json() : null)),
      authFetch('/api/governance').then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([u, a, g]) => {
        if (u?.records) setLiveUsage(u.records);
        if (a?.assessments) setLiveAssessments(a.assessments);
        if (g?.events) setLiveEvents(g.events);
      })
      .catch(() => {});
  }, [isAuthenticated]);

  const m = workspace.spendMultiplier;

  const exportExpenditure = () => {
    if (isAuthenticated) {
      downloadCSV(
        'policyguard-workspace-usage-report.csv',
        ['Date', 'Provider', 'Model', 'Input Tokens', 'Output Tokens', 'Cost (INR)', 'Cost Basis', 'Source'],
        liveUsage.map((r) => [
          r.usageDate,
          providerDisplayName(r.provider),
          r.model,
          r.inputTokens,
          r.outputTokens,
          r.recordedCostInr,
          r.costBasis,
          r.source,
        ])
      );
      onNotify('Usage expenditure report exported', `Exported ${liveUsage.length} persisted record(s).`, 'success');
      return;
    }
    const rows = MONTHLY_SPEND_SERIES['30d'].map((row) => [
      row.label,
      Math.round(row.openai * m),
      Math.round(row.anthropic * m),
      Math.round(row.gemini * m),
      Math.round(row.total * m),
      row.forecast ? 'Estimate' : 'Simulated actual',
    ]);
    downloadCSV(
      `policyguard-monthly-expenditure-${workspace.id}.csv`,
      ['Period', 'OpenAI (INR)', 'Anthropic (INR)', 'Gemini (INR)', 'Total (INR)', 'Type'],
      rows
    );
    onNotify('Monthly expenditure report exported', 'Saved CSV using illustrative demo data.', 'success');
  };

  const exportProviderUsage = () => {
    if (isAuthenticated) {
      const summary = (['openai', 'anthropic', 'gemini'] as ProviderId[]).map((prov) => {
        const subset = liveUsage.filter((r) => r.provider === prov);
        return [
          providerDisplayName(prov),
          subset.length,
          subset.reduce((s, r) => s + r.inputTokens, 0),
          subset.reduce((s, r) => s + r.outputTokens, 0),
          subset.reduce((s, r) => s + r.recordedCostInr, 0).toFixed(2),
        ];
      });
      downloadCSV(
        'policyguard-provider-summary.csv',
        ['Provider', 'Records', 'Input Tokens', 'Output Tokens', 'Recorded Spend (INR)'],
        summary
      );
      onNotify('Provider summary exported', 'Generated from live PostgreSQL records.', 'success');
      return;
    }
    const rows = PROVIDER_SUMMARY_30D.map((p) => [
      p.name,
      Math.round(p.requests * m),
      Math.round(p.inputTokens * m),
      Math.round(p.outputTokens * m),
      Math.round(p.spend * m),
      `${p.sharePercent}%`,
      p.dataSource,
    ]);
    downloadCSV(
      `policyguard-provider-usage-${workspace.id}.csv`,
      ['Provider', 'Requests', 'Input Tokens', 'Output Tokens', 'Spend (INR)', 'Share', 'Data Source'],
      rows
    );
    onNotify('Provider usage report exported', 'Saved CSV using illustrative demo data.', 'success');
  };

  const exportPolicyRisk = () => {
    if (isAuthenticated) {
      downloadCSV(
        'policyguard-policy-assessments.csv',
        ['Date', 'Provider', 'Category', 'Severity', 'Internal Score (0-100)', 'Engine Mode'],
        liveAssessments.map((a) => [
          a.createdAt,
          providerDisplayName(a.provider),
          a.category,
          a.severity,
          a.riskScore,
          a.engineMode,
        ])
      );
      onNotify('Policy assessment report exported', `Exported ${liveAssessments.length} persisted assessment(s).`, 'success');
      return;
    }
    const alertRows = RECENT_POLICY_ALERTS.map((a) => [
      a.timestamp,
      providerDisplayName(a.provider),
      a.project,
      a.category,
      a.risk,
      a.title,
      'Demo alert',
    ]);
    const checkRows = policyHistory.map((c) => [
      c.timestamp,
      providerDisplayName(c.provider),
      workspace.name,
      c.category,
      c.riskLevel,
      c.prompt.slice(0, 80),
      'Session rule check',
    ]);
    downloadCSV(
      `policyguard-policy-risk-summary-${workspace.id}.csv`,
      ['Time', 'Provider', 'Project / Workspace', 'Category', 'Risk Level', 'Summary', 'Source'],
      [...checkRows, ...alertRows]
    );
    onNotify('Policy risk summary exported', 'Saved CSV combining demo alerts and session checks.', 'success');
  };

  const exportAgentReport = () => {
    if (isAuthenticated) {
      downloadCSV(
        'policyguard-agent-governance-events.csv',
        ['Timestamp', 'Agent', 'Provider', 'Action', 'Detail', 'Risk', 'Decision'],
        liveEvents.map((e) => [
          e.createdAt,
          e.agentName,
          providerDisplayName(e.provider),
          e.actionSummary,
          e.detail,
          e.riskSeverity,
          e.decision,
        ])
      );
      onNotify('Agent governance report exported', `Exported ${liveEvents.length} simulated event(s).`, 'success');
      return;
    }
    const rows = agentActivities.map((a) => [
      a.timestamp,
      a.agentName,
      providerDisplayName(a.provider),
      a.project,
      a.action,
      a.detail,
      a.risk,
      a.status,
      a.ruleMatched,
    ]);
    downloadCSV(
      `policyguard-agent-activity-${workspace.id}.csv`,
      ['Timestamp', 'Agent', 'Provider', 'Project', 'Action', 'Detail', 'Risk', 'Simulated Status', 'Rule Matched'],
      rows
    );
    onNotify('Agent activity report exported', `Exported ${agentActivities.length} simulated rows as CSV.`, 'success');
  };

  const liveTotalSpend = liveUsage.reduce((s, r) => s + r.recordedCostInr, 0);
  const liveTotalTokens = liveUsage.reduce((s, r) => s + r.inputTokens + r.outputTokens, 0);
  const highRiskCount = isAuthenticated
    ? liveAssessments.filter((a) => a.severity === 'High' || a.severity === 'Critical').length
    : RECENT_POLICY_ALERTS.filter((a) => a.risk === 'High').length;
  const blockedAgents = isAuthenticated
    ? liveEvents.filter((a) => a.decision === 'Blocked').length
    : agentActivities.filter((a) => a.status === 'Blocked').length;
  const total30dSpend = isAuthenticated
    ? liveTotalSpend
    : Math.round(PROVIDER_SUMMARY_30D.reduce((sum, p) => sum + p.spend, 0) * m);

  const reportCards = [
    {
      id: 'exp',
      title: 'AI Expenditure Report',
      description: isAuthenticated
        ? 'Complete export of your workspace manual and CSV-imported API usage records, including actual vs estimated cost basis.'
        : 'Month-by-month INR expenditure across OpenAI, Anthropic Claude, and Google Gemini.',
      metricLabel: isAuthenticated ? 'Recorded spend' : 'December total (demo)',
      metricValue: formatINR(total30dSpend),
      secondary: isAuthenticated ? `${liveUsage.length} persisted record(s)` : `${PROJECT_SPEND.length} demo allocations`,
      icon: FileSpreadsheet,
      onExport: exportExpenditure,
    },
    {
      id: 'prov',
      title: 'Provider Usage Summary',
      description: 'Request/record volume, input/output tokens, and total cost grouped by provider.',
      metricLabel: 'Providers summarised',
      metricValue: '3 APIs',
      secondary: isAuthenticated
        ? `${formatCompactTokens(liveTotalTokens)} total tokens`
        : `${formatCompactTokens(PROVIDER_SUMMARY_30D.reduce((s, p) => s + p.inputTokens + p.outputTokens, 0) * m)} total tokens (demo)`,
      icon: BarChart3,
      onExport: exportProviderUsage,
    },
    {
      id: 'policy',
      title: 'Policy Risk Summary',
      description: isAuthenticated
        ? 'Export your saved Policy Intelligence assessments, internal risk scores, and engine mode (deterministic vs Gemini-assisted).'
        : 'Snapshot of illustrative risk alerts and prompts analysed during this session.',
      metricLabel: 'High / Critical findings',
      metricValue: String(highRiskCount),
      secondary: isAuthenticated ? `${liveAssessments.length} persisted assessment(s)` : `${policyHistory.length} session check(s)`,
      icon: ShieldAlert,
      onExport: exportPolicyRisk,
    },
    {
      id: 'agents',
      title: 'Agent Governance Report',
      description: 'Audit-style export of submitted simulated agent events and Allow / Review / Block decisions.',
      metricLabel: 'Simulated events',
      metricValue: formatNumber(isAuthenticated ? liveEvents.length : agentActivities.length),
      secondary: `${blockedAgents} marked Blocked`,
      icon: Bot,
      onExport: exportAgentReport,
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-medium text-blue-400">
          {isAuthenticated
            ? `CSV exports · Live PostgreSQL workspace (${workspace.name})`
            : `CSV exports · Demonstration data (${workspace.name})`}
        </p>
        <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1">
          Reports
        </h1>
        <p className="text-sm text-slate-400 mt-1 max-w-3xl">
          Download structured CSV summaries for budgeting, governance reviews, and stakeholder walkthroughs.
        </p>
      </div>

      <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {reportCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.id}
              className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-lg bg-[#080E1C] border border-[#1C2942] flex items-center justify-center shrink-0">
                    <Icon className="h-4 w-4 text-blue-400" aria-hidden="true" />
                  </div>
                  <h2 className="text-[15px] font-semibold text-white">{card.title}</h2>
                </div>
                <p className="text-[13px] text-slate-400 leading-relaxed mt-3.5">
                  {card.description}
                </p>
              </div>

              <div className="mt-5 pt-4 border-t border-[#17233A] flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="text-[11px] text-slate-500">{card.metricLabel}</p>
                  <p className="text-lg font-semibold font-mono tabular-nums text-white mt-0.5">
                    {card.metricValue}
                  </p>
                  <p className="text-[11.5px] text-slate-400">{card.secondary}</p>
                </div>

                <button
                  type="button"
                  onClick={card.onExport}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition-colors whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </button>
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}

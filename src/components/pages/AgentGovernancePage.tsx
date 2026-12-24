import { useState, useEffect, useCallback } from 'react';
import { Info, Check, Clock, Ban, Shield, Plus, Send, Loader2, LogIn } from 'lucide-react';
import { AgentActivity, AgentDecision, GovernanceRule, ProviderId, RiskLevel } from '../../types';
import { authFetch } from '../../lib/firebase';
import { DecisionIndicator, RiskIndicator } from '../ui/RiskIndicator';
import { FeatureStatusLabel } from '../ui/FeatureStatus';

interface AgentGovernancePageProps {
  activities: AgentActivity[];
  rules: GovernanceRule[];
  onSimulateDecision: (id: string, decision: AgentDecision) => void;
  onToggleRule: (ruleId: string) => void;
  isAuthenticated?: boolean;
  onOpenAuth?: () => void;
  onNotify?: (title: string, description?: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void;
}

interface ServerRule {
  id: number;
  name: string;
  description: string;
  actionType: string;
  defaultDecision: AgentDecision;
  enabled: boolean;
}

interface ServerEvent {
  id: number;
  agentName: string;
  provider: ProviderId;
  actionType: string;
  actionSummary: string;
  detail: string;
  riskSeverity: RiskLevel | 'Critical';
  decision: AgentDecision;
  createdAt: string;
}

const ACTION_TYPES = [
  { value: 'secret_file', label: 'Secret / key file access' },
  { value: 'db_delete', label: 'Database deletion' },
  { value: 'env_access', label: 'Environment variable read' },
  { value: 'network_egress', label: 'External network egress' },
  { value: 'terminal_destructive', label: 'Destructive terminal command' },
  { value: 'dependency_install', label: 'Dependency installation' },
  { value: 'code_edit', label: 'Source code edit' },
  { value: 'file_read', label: 'Workspace file read' },
];

export function AgentGovernancePage({
  activities,
  rules,
  onSimulateDecision,
  onToggleRule,
  isAuthenticated = false,
  onOpenAuth,
  onNotify,
}: AgentGovernancePageProps) {
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | AgentDecision>('all');

  const [loading, setLoading] = useState(false);
  const [dbRules, setDbRules] = useState<ServerRule[]>([]);
  const [dbEvents, setDbEvents] = useState<ServerEvent[]>([]);

  // New rule form
  const [ruleName, setRuleName] = useState('');
  const [ruleDesc, setRuleDesc] = useState('');
  const [ruleActionType, setRuleActionType] = useState('secret_file');
  const [ruleDefaultDecision, setRuleDefaultDecision] = useState<AgentDecision>('Review');
  const [savingRule, setSavingRule] = useState(false);

  // Simulated event form
  const [evtAgent, setEvtAgent] = useState('OpenAI Codex');
  const [evtProvider, setEvtProvider] = useState<ProviderId>('openai');
  const [evtActionType, setEvtActionType] = useState('secret_file');
  const [evtSummary, setEvtSummary] = useState('');
  const [evtDetail, setEvtDetail] = useState('');
  const [savingEvt, setSavingEvt] = useState(false);

  const loadGovernance = useCallback(async () => {
    if (!isAuthenticated) return;
    setLoading(true);
    try {
      const res = await authFetch('/api/governance');
      if (!res.ok) return;
      const data = await res.json();
      setDbRules(data.rules ?? []);
      setDbEvents(data.events ?? []);
    } catch {
      // Quietly retain state
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (isAuthenticated) {
      void loadGovernance();
    } else {
      setDbRules([]);
      setDbEvents([]);
    }
  }, [isAuthenticated, loadGovernance]);

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleName.trim()) return;
    setSavingRule(true);
    try {
      const res = await authFetch('/api/governance/rules', {
        method: 'POST',
        body: JSON.stringify({
          name: ruleName.trim(),
          description: ruleDesc.trim(),
          actionType: ruleActionType,
          defaultDecision: ruleDefaultDecision,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        onNotify?.('Could not create rule', body?.error || 'Check rule fields.', 'danger');
        return;
      }
      setRuleName('');
      setRuleDesc('');
      await loadGovernance();
      onNotify?.('Governance rule created', `Saved "${body.rule.name}" to PostgreSQL.`, 'success');
    } finally {
      setSavingRule(false);
    }
  };

  const handleToggleDbRule = async (rule: ServerRule) => {
    const res = await authFetch(`/api/governance/rules/${rule.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: !rule.enabled }),
    });
    if (res.ok) {
      setDbRules((prev) =>
        prev.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r))
      );
      onNotify?.(
        `${rule.enabled ? 'Disabled' : 'Enabled'} governance rule`,
        rule.name,
        'info'
      );
    }
  };

  const handleSubmitEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evtSummary.trim()) return;
    setSavingEvt(true);
    try {
      const res = await authFetch('/api/governance/events', {
        method: 'POST',
        body: JSON.stringify({
          agentName: evtAgent,
          provider: evtProvider,
          actionType: evtActionType,
          actionSummary: evtSummary.trim(),
          detail: evtDetail.trim(),
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        onNotify?.('Could not submit event', body?.error || 'Check event fields.', 'danger');
        return;
      }
      setEvtSummary('');
      setEvtDetail('');
      await loadGovernance();
      onNotify?.(
        'Simulated event evaluated',
        `Matched workspace rules -> ${body.event.decision}.`,
        body.event.decision === 'Blocked' ? 'danger' : body.event.decision === 'Review' ? 'warning' : 'success'
      );
    } finally {
      setSavingEvt(false);
    }
  };

  const handleDecisionDb = async (id: number, decision: AgentDecision) => {
    const res = await authFetch(`/api/governance/events/${id}/decision`, {
      method: 'PATCH',
      body: JSON.stringify({ decision }),
    });
    if (res.ok) {
      setDbEvents((prev) => prev.map((ev) => (ev.id === id ? { ...ev, decision } : ev)));
      onNotify?.(
        `Decision recorded: ${decision}`,
        'Logged to workspace Activity Logs.',
        decision === 'Blocked' ? 'danger' : decision === 'Review' ? 'warning' : 'success'
      );
    }
  };

  const displayEvents = isAuthenticated
    ? dbEvents.map((ev) => ({
        id: String(ev.id),
        dbId: ev.id,
        agentName: ev.agentName,
        action: ev.actionSummary,
        detail: ev.detail || ev.actionType,
        ruleMatched: ACTION_TYPES.find((a) => a.value === ev.actionType)?.label ?? ev.actionType,
        project: 'Workspace',
        risk: (ev.riskSeverity === 'Critical' ? 'High' : ev.riskSeverity) as RiskLevel,
        timestamp: new Date(ev.createdAt).toLocaleString('en-IN', {
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        }),
        status: ev.decision,
      }))
    : activities.map((a) => ({ ...a, dbId: undefined as number | undefined }));

  const filtered = displayEvents.filter((item) => {
    const matchAgent = agentFilter === 'all' || item.agentName === agentFilter;
    const matchStatus = statusFilter === 'all' || item.status === statusFilter;
    return matchAgent && matchStatus;
  });

  const allowedCount = displayEvents.filter((a) => a.status === 'Allowed').length;
  const reviewCount = displayEvents.filter((a) => a.status === 'Review').length;
  const blockedCount = displayEvents.filter((a) => a.status === 'Blocked').length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <FeatureStatusLabel status="beta" />
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="font-medium text-violet-400">
              {isAuthenticated
                ? 'Persisted rules & approval queue · Submitted test events are simulations'
                : 'Demo Environment · Decisions affect local sample records only'}
            </span>
          </div>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1.5">
            Agent Governance
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-3xl">
            Configure workspace governance rules, submit test agent events, and record Allow, Review,
            or Block decisions with full audit history.
          </p>
        </div>

        {!isAuthenticated && onOpenAuth && (
          <button
            type="button"
            onClick={onOpenAuth}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white shrink-0 whitespace-nowrap"
          >
            <LogIn className="h-3.5 w-3.5" />
            <span>Sign in to persist</span>
          </button>
        )}
      </div>

      {/* Clear disclaimer */}
      <div className="flex items-start gap-3 rounded-xl border border-[#1C2942] bg-[#0B1222] px-4 py-3.5 text-xs text-slate-300 leading-relaxed">
        <Info className="h-4 w-4 text-violet-400 shrink-0 mt-0.5" aria-hidden="true" />
        <p>
          <strong className="text-white font-medium">Simulation disclosure:</strong> PolicyGuard
          does <strong className="text-white font-medium">not</strong> hook into or live-block
          external coding agents, run terminal commands, or read local files. Governance decisions
          here evaluate manually submitted test events against your workspace rules.
        </p>
      </div>

      {/* Summary metrics */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 flex items-center justify-between">
          <div>
            <p className="text-xs text-slate-400">Allowed</p>
            <p className="text-2xl font-semibold font-mono tabular-nums text-emerald-400 mt-1">
              {allowedCount}
            </p>
          </div>
          <Check className="h-5 w-5 text-emerald-400/80" aria-hidden="true" />
        </div>
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 flex items-center justify-between">
          <div>
            <p className="text-xs text-slate-400">Pending review</p>
            <p className="text-2xl font-semibold font-mono tabular-nums text-amber-400 mt-1">
              {reviewCount}
            </p>
          </div>
          <Clock className="h-5 w-5 text-amber-400/80" aria-hidden="true" />
        </div>
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 flex items-center justify-between">
          <div>
            <p className="text-xs text-slate-400">Blocked</p>
            <p className="text-2xl font-semibold font-mono tabular-nums text-red-400 mt-1">
              {blockedCount}
            </p>
          </div>
          <Ban className="h-5 w-5 text-red-400/80" aria-hidden="true" />
        </div>
      </section>

      {/* Submit Simulated Event + Create Rule (authenticated) */}
      {isAuthenticated && (
        <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <form
            onSubmit={handleSubmitEvent}
            className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 space-y-3"
          >
            <div className="flex items-center gap-2 pb-2 border-b border-[#17233A]">
              <Send className="h-4 w-4 text-violet-400" />
              <h2 className="text-[15px] font-semibold text-white">Submit Simulated Agent Event</h2>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Agent</label>
                <select
                  value={evtAgent}
                  onChange={(e) => setEvtAgent(e.target.value)}
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                >
                  <option value="OpenAI Codex">OpenAI Codex</option>
                  <option value="Claude Code">Claude Code</option>
                  <option value="Gemini Agent">Gemini Agent</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Provider</label>
                <select
                  value={evtProvider}
                  onChange={(e) => setEvtProvider(e.target.value as ProviderId)}
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                >
                  <option value="openai">OpenAI</option>
                  <option value="anthropic">Anthropic Claude</option>
                  <option value="gemini">Google Gemini</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-slate-400 mb-1">Action type</label>
                <select
                  value={evtActionType}
                  onChange={(e) => setEvtActionType(e.target.value)}
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                >
                  {ACTION_TYPES.map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-slate-400 mb-1">Action summary</label>
                <input
                  required
                  value={evtSummary}
                  onChange={(e) => setEvtSummary(e.target.value)}
                  placeholder="e.g., Attempted reading .env.production"
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-slate-400 mb-1">Detail (secrets are automatically redacted)</label>
                <input
                  value={evtDetail}
                  onChange={(e) => setEvtDetail(e.target.value)}
                  placeholder="Optional test context"
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={savingEvt}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-xs font-medium text-white"
            >
              {savingEvt ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              <span>Evaluate &amp; enqueue event</span>
            </button>
          </form>

          <form
            onSubmit={handleCreateRule}
            className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 space-y-3"
          >
            <div className="flex items-center gap-2 pb-2 border-b border-[#17233A]">
              <Plus className="h-4 w-4 text-blue-400" />
              <h2 className="text-[15px] font-semibold text-white">Create Governance Rule</h2>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block text-slate-400 mb-1">Rule name</label>
                <input
                  required
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder="e.g., Block destructive database drops"
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Restricted action type</label>
                <select
                  value={ruleActionType}
                  onChange={(e) => setRuleActionType(e.target.value)}
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                >
                  {ACTION_TYPES.map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Default decision</label>
                <select
                  value={ruleDefaultDecision}
                  onChange={(e) => setRuleDefaultDecision(e.target.value as AgentDecision)}
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                >
                  <option value="Review">Review</option>
                  <option value="Blocked">Blocked</option>
                  <option value="Allowed">Allowed</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-slate-400 mb-1">Description</label>
                <input
                  value={ruleDesc}
                  onChange={(e) => setRuleDesc(e.target.value)}
                  placeholder="Explain when reviewers should approve or block this action"
                  className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-slate-100"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={savingRule}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white"
            >
              {savingRule ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              <span>Save rule</span>
            </button>
          </form>
        </section>
      )}

      {/* Activity Queue */}
      <section className="rounded-xl border border-[#1C2942] bg-[#0B1222] overflow-hidden">
        <div className="p-5 border-b border-[#17233A] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-[15px] font-semibold text-white">Approval &amp; Review Queue</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {loading ? 'Loading events...' : 'Choose Allow, Review, or Block for simulated events'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center p-1 rounded-lg bg-[#080E1C] border border-[#1C2942]">
              {(['all', 'OpenAI Codex', 'Claude Code', 'Gemini Agent'] as const).map((ag) => (
                <button
                  key={ag}
                  type="button"
                  onClick={() => setAgentFilter(ag)}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    agentFilter === ag ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {ag === 'all' ? 'All Agents' : ag}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center p-1 rounded-lg bg-[#080E1C] border border-[#1C2942]">
              {(['all', 'Allowed', 'Review', 'Blocked'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    statusFilter === st ? 'bg-[#1A2945] text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {st === 'all' ? 'All' : st}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#17233A] text-xs font-medium text-slate-400">
                <th className="py-3 px-5 whitespace-nowrap">Agent</th>
                <th className="py-3 px-4">Action</th>
                <th className="py-3 px-4 whitespace-nowrap">Risk</th>
                <th className="py-3 px-4 whitespace-nowrap">Timestamp</th>
                <th className="py-3 px-4 whitespace-nowrap">Status</th>
                <th className="py-3 px-5 text-right whitespace-nowrap">Decision</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#17233A] text-[13px]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-sm text-slate-400">
                    {isAuthenticated
                      ? 'No simulated events submitted yet. Use the form above to test your rules.'
                      : 'No simulated agent activities match the selected filters.'}
                  </td>
                </tr>
              ) : (
                filtered.map((item) => (
                  <tr key={item.id} className="hover:bg-[#10192D]/80 transition-colors align-top">
                    <td className="py-3.5 px-5 font-medium text-white whitespace-nowrap">
                      {item.agentName}
                    </td>
                    <td className="py-3.5 px-4 min-w-[220px]">
                      <p className="text-slate-100 font-medium">{item.action}</p>
                      <p className="text-xs font-mono text-slate-400 mt-0.5 break-all">
                        {item.detail}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1">Category: {item.ruleMatched}</p>
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <RiskIndicator level={item.risk} />
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-400 whitespace-nowrap">
                      {item.timestamp}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <DecisionIndicator decision={item.status} />
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {(['Allowed', 'Review', 'Blocked'] as AgentDecision[]).map((dec) => {
                          const active = item.status === dec;
                          const label = dec === 'Allowed' ? 'Allow' : dec === 'Blocked' ? 'Block' : 'Review';
                          const cls =
                            dec === 'Allowed'
                              ? active
                                ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                                : 'border-[#1C2942] text-slate-400 hover:text-emerald-300 hover:border-emerald-500/40'
                              : dec === 'Review'
                                ? active
                                  ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                                  : 'border-[#1C2942] text-slate-400 hover:text-amber-300 hover:border-amber-500/40'
                                : active
                                  ? 'border-red-500/60 bg-red-500/15 text-red-300'
                                  : 'border-[#1C2942] text-slate-400 hover:text-red-300 hover:border-red-500/40';
                          return (
                            <button
                              key={dec}
                              type="button"
                              onClick={() => {
                                if (isAuthenticated && item.dbId !== undefined) {
                                  void handleDecisionDb(item.dbId, dec);
                                } else {
                                  onSimulateDecision(item.id, dec);
                                }
                              }}
                              className={`px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors ${cls}`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Governance Rules */}
      <section className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5">
        <div className="flex items-center gap-2 pb-4 border-b border-[#17233A]">
          <Shield className="h-4 w-4 text-blue-400" aria-hidden="true" />
          <div>
            <h2 className="text-[15px] font-semibold text-white">Workspace Governance Rules</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {isAuthenticated
                ? 'Active rules stored in PostgreSQL and applied to submitted test events'
                : 'Illustrative demo policies (sign in to create and persist rules)'}
            </p>
          </div>
        </div>

        <div className="divide-y divide-[#17233A] mt-1">
          {isAuthenticated
            ? dbRules.map((rule) => (
                <div key={rule.id} className="py-4 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-white">{rule.name}</p>
                    {rule.description && (
                      <p className="text-xs text-slate-400 mt-1 leading-relaxed">{rule.description}</p>
                    )}
                    <p className="text-[11.5px] text-slate-500 mt-1">
                      Action: {ACTION_TYPES.find((a) => a.value === rule.actionType)?.label ?? rule.actionType} · Default outcome: {rule.defaultDecision}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={rule.enabled}
                    aria-label={`Toggle ${rule.name}`}
                    onClick={() => void handleToggleDbRule(rule)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors mt-1 ${
                      rule.enabled ? 'bg-blue-600' : 'bg-[#1E2C47]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                        rule.enabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              ))
            : rules.map((rule) => (
                <div key={rule.id} className="py-4 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-white">{rule.name}</p>
                    <p className="text-xs text-slate-400 mt-1 leading-relaxed">{rule.description}</p>
                    <p className="text-[11.5px] text-slate-500 mt-1">
                      Scope: {rule.scope} · Default outcome: {rule.defaultAction}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={rule.enabled}
                    aria-label={`Toggle ${rule.name}`}
                    onClick={() => onToggleRule(rule.id)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors mt-1 ${
                      rule.enabled ? 'bg-blue-600' : 'bg-[#1E2C47]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                        rule.enabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              ))}
        </div>
      </section>
    </div>
  );
}

import { useState, useEffect } from 'react';
import { RotateCcw, Shield, Trash2, CheckCircle2, CreditCard, LogIn, Loader2 } from 'lucide-react';
import { Workspace } from '../../types';
import { authFetch } from '../../lib/firebase';
import { formatINR } from '../../utils/format';
import { ConnectedProvidersSection } from '../settings/ConnectedProvidersSection';
import { AiProviderConfigSection } from '../settings/AiProviderConfigSection';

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

interface SettingsPageProps {
  workspace: Workspace;
  monthlyBudget: number;
  onChangeBudget: (val: number) => void;
  onResetDemo: () => void;
  isAuthenticated?: boolean;
  displayName?: string;
  aiConsentDefault?: boolean;
  storePromptContent?: boolean;
  promptRetentionDays?: number;
  subscription?: SessionSubscription | null;
  onOpenAuth?: () => void;
  onRefreshSession?: () => void;
  onDataDeleted?: () => void;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

const PREVIEW_PLANS = [
  {
    id: 'starter' as const,
    name: 'Starter',
    price: 499,
    assessments: 100,
    usageRows: 500,
    projects: 3,
  },
  {
    id: 'professional' as const,
    name: 'Professional',
    price: 999,
    assessments: 500,
    usageRows: 5000,
    projects: 15,
  },
  {
    id: 'business' as const,
    name: 'Business',
    price: 2999,
    assessments: 2500,
    usageRows: 25000,
    projects: 100,
  },
];

export function SettingsPage({
  workspace,
  monthlyBudget,
  onChangeBudget,
  onResetDemo,
  isAuthenticated = false,
  displayName = '',
  aiConsentDefault = false,
  storePromptContent = false,
  promptRetentionDays = 30,
  subscription,
  onOpenAuth,
  onRefreshSession,
  onDataDeleted,
  onNotify,
}: SettingsPageProps) {
  const [nameDraft, setNameDraft] = useState(displayName);
  const [workspaceLabel, setWorkspaceLabel] = useState(workspace.name);
  const [budgetVal, setBudgetVal] = useState(String(monthlyBudget));
  const [consentDefault, setConsentDefault] = useState(aiConsentDefault);
  const [storePrompts, setStorePrompts] = useState(storePromptContent);
  const [retentionDays, setRetentionDays] = useState(String(promptRetentionDays));

  const [saving, setSaving] = useState(false);
  const [switchingPlan, setSwitchingPlan] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setNameDraft(displayName);
    setWorkspaceLabel(workspace.name);
    setBudgetVal(String(monthlyBudget));
    setConsentDefault(aiConsentDefault);
    setStorePrompts(storePromptContent);
    setRetentionDays(String(promptRetentionDays));
  }, [displayName, workspace.name, monthlyBudget, aiConsentDefault, storePromptContent, promptRetentionDays]);

  const handleSave = async () => {
    const parsedBudget = Number(budgetVal);
    if (!isAuthenticated) {
      if (Number.isFinite(parsedBudget) && parsedBudget >= 500) {
        onChangeBudget(Math.round(parsedBudget));
      }
      onNotify(
        'Demo preferences saved',
        `Updated local session for ${workspaceLabel || workspace.name}.`,
        'success'
      );
      return;
    }

    setSaving(true);
    try {
      const res = await authFetch('/api/me/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: nameDraft.trim() || undefined,
          workspaceName: workspaceLabel.trim() || undefined,
          aiConsentDefault: consentDefault,
          storePromptContent: storePrompts,
          promptRetentionDays: Math.max(1, Math.min(365, Math.round(Number(retentionDays) || 30))),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        onNotify('Could not save settings', body?.error || 'Check inputs and retry.', 'danger');
        return;
      }

      if (Number.isFinite(parsedBudget) && parsedBudget >= 500) {
        await authFetch('/api/budget', {
          method: 'PATCH',
          body: JSON.stringify({ monthlyCapInr: Math.round(parsedBudget) }),
        });
        onChangeBudget(Math.round(parsedBudget));
      }
      onRefreshSession?.();
      onNotify('Settings saved', 'Workspace privacy and retention preferences updated.', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleSwitchPlan = async (tier: 'starter' | 'professional' | 'business') => {
    if (!isAuthenticated) return;
    setSwitchingPlan(tier);
    try {
      const res = await authFetch('/api/subscription', {
        method: 'PATCH',
        body: JSON.stringify({ planTier: tier }),
      });
      const body = await res.json();
      if (!res.ok) {
        onNotify('Plan switch failed', body?.error || 'Could not update preview tier.', 'danger');
        return;
      }
      onRefreshSession?.();
      onNotify(
        `Switched preview plan to ${tier}`,
        'Quota limits updated for evaluation (no real charges applied).',
        'success'
      );
    } finally {
      setSwitchingPlan(null);
    }
  };

  const handleDeleteWorkspaceData = async () => {
    setDeleting(true);
    try {
      const res = await authFetch('/api/me/data', { method: 'DELETE' });
      if (!res.ok) {
        onNotify('Deletion failed', 'Could not delete workspace data.', 'danger');
        return;
      }
      setConfirmDelete(false);
      onNotify('Workspace data deleted', 'All saved records for this account have been removed.', 'info');
      onDataDeleted?.();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-blue-400">
            {isAuthenticated
              ? 'Account, privacy, retention & preview plan quotas'
              : 'Local prototype settings · Sign in to persist'}
          </p>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1">
            Settings
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Manage workspace privacy defaults, consent preferences, retention windows, and plan quotas.
          </p>
        </div>

        {!isAuthenticated && onOpenAuth && (
          <button
            type="button"
            onClick={onOpenAuth}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white whitespace-nowrap self-start sm:self-auto"
          >
            <LogIn className="h-3.5 w-3.5" />
            <span>Sign in</span>
          </button>
        )}
      </div>

      {/* AI Provider Configuration (Single-model Groq MVP + future expansion options) */}
      <AiProviderConfigSection isAuthenticated={isAuthenticated} onNotify={onNotify} />

      {/* Connected AI Providers (BYOK — disabled by default) */}
      <ConnectedProvidersSection
        isAuthenticated={isAuthenticated}
        onOpenAuth={onOpenAuth}
        onNotify={onNotify}
      />

      {/* Workspace & Privacy Settings */}
      <section className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 space-y-5">
        <div className="pb-4 border-b border-[#17233A]">
          <h2 className="text-[15px] font-semibold text-white">Workspace &amp; Privacy Controls</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {isAuthenticated
              ? 'Saved directly to PostgreSQL for your private workspace'
              : 'Illustrative local browser settings'}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {isAuthenticated && (
            <div>
              <label htmlFor="pg-display-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                Display name
              </label>
              <input
                id="pg-display-name"
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3.5 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
              />
            </div>
          )}

          <div>
            <label htmlFor="pg-ws-label" className="block text-xs font-medium text-slate-300 mb-1.5">
              Workspace name
            </label>
            <input
              id="pg-ws-label"
              type="text"
              value={workspaceLabel}
              onChange={(e) => setWorkspaceLabel(e.target.value)}
              className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3.5 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="pg-ws-budget" className="block text-xs font-medium text-slate-300 mb-1.5">
              Monthly budget cap (INR)
            </label>
            <input
              id="pg-ws-budget"
              type="number"
              min={500}
              step={500}
              value={budgetVal}
              onChange={(e) => setBudgetVal(e.target.value)}
              className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3.5 py-2 text-sm font-mono tabular-nums text-white focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="pg-retention-days" className="block text-xs font-medium text-slate-300 mb-1.5">
              Prompt retention window (days)
            </label>
            <input
              id="pg-retention-days"
              type="number"
              min={1}
              max={365}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
              className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3.5 py-2 text-sm font-mono tabular-nums text-white focus:border-blue-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="divide-y divide-[#17233A] border-t border-[#17233A] pt-1">
          <div className="py-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-white">Default consent for Gemini contextual analysis</p>
              <p className="text-xs text-slate-400 mt-0.5">
                Pre-checks the external AI review checkbox in Policy Intelligence. You can always uncheck per prompt.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={consentDefault}
              onClick={() => setConsentDefault((v) => !v)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                consentDefault ? 'bg-violet-600' : 'bg-[#1E2C47]'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                  consentDefault ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="py-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-white">Store full prompt text in assessment history</p>
              <p className="text-xs text-slate-400 mt-0.5">
                Off by default for data minimisation: only a secret-redacted preview snippet is stored.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={storePrompts}
              onClick={() => setStorePrompts((v) => !v)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                storePrompts ? 'bg-blue-600' : 'bg-[#1E2C47]'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                  storePrompts ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white transition-colors"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>Save settings</span>
          </button>
        </div>
      </section>

      {/* Subscription & Quota Preview Foundation */}
      {isAuthenticated && subscription && (
        <section className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 space-y-4">
          <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#17233A]">
            <div className="flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-violet-400" />
              <div>
                <h2 className="text-[15px] font-semibold text-white">
                  Plan &amp; Quota Metering (Preview Only — No Real Billing)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Test proposed entitlements and monthly usage caps. No payment card or real charge occurs.
                </p>
              </div>
            </div>
            <span className="text-xs font-medium capitalize text-blue-300 border border-blue-500/35 bg-blue-500/10 px-2.5 py-0.5 rounded-md">
              {subscription.planTier}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] p-3">
              <p className="text-slate-400">Policy assessments</p>
              <p className="font-mono text-base text-white mt-1">
                {subscription.assessmentsUsed} / {subscription.monthlyAssessmentLimit}
              </p>
            </div>
            <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] p-3">
              <p className="text-slate-400">Usage records</p>
              <p className="font-mono text-base text-white mt-1">
                {subscription.usageRecordsUsed} / {subscription.monthlyUsageRecordLimit}
              </p>
            </div>
            <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] p-3">
              <p className="text-slate-400">Max projects</p>
              <p className="font-mono text-base text-white mt-1">{subscription.maxProjects}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {PREVIEW_PLANS.map((plan) => {
              const active = subscription.planTier === plan.id;
              return (
                <div
                  key={plan.id}
                  className={`rounded-lg border p-4 flex flex-col justify-between space-y-3 ${
                    active ? 'border-blue-500/70 bg-[#0F1C36]' : 'border-[#1C2942] bg-[#080E1C]'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-white">{plan.name}</h3>
                      {active && <CheckCircle2 className="h-4 w-4 text-blue-400" />}
                    </div>
                    <p className="text-lg font-mono font-semibold text-white mt-1">
                      {formatINR(plan.price)}
                      <span className="text-xs font-normal text-slate-400">/mo proposed</span>
                    </p>
                    <ul className="text-[11.5px] text-slate-400 mt-2 space-y-1">
                      <li>{plan.assessments.toLocaleString()} assessments / month</li>
                      <li>{plan.usageRows.toLocaleString()} usage records / month</li>
                      <li>Up to {plan.projects} projects</li>
                    </ul>
                  </div>
                  <button
                    type="button"
                    disabled={active || switchingPlan !== null}
                    onClick={() => void handleSwitchPlan(plan.id)}
                    className="w-full py-1.5 rounded-lg border border-[#243452] text-xs font-medium text-slate-200 hover:bg-[#13203A] disabled:opacity-50"
                  >
                    {active ? 'Current preview tier' : switchingPlan === plan.id ? 'Switching...' : `Preview ${plan.name}`}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Data Deletion / Reset */}
      {isAuthenticated ? (
        <section className="rounded-xl border border-red-500/35 bg-red-950/10 p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <Trash2 className="h-4 w-4 text-red-400 mt-0.5 shrink-0" />
              <div>
                <h2 className="text-sm font-semibold text-white">Delete all my workspace data</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Permanently deletes your workspace, projects, policy assessments, usage records,
                  governance rules, events, and activity logs from PostgreSQL.
                </p>
              </div>
            </div>
            {!confirmDelete && (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="px-4 py-2 rounded-lg border border-red-500/50 text-xs font-medium text-red-200 hover:bg-red-950/40 whitespace-nowrap self-start sm:self-auto"
              >
                Delete workspace data
              </button>
            )}
          </div>

          {confirmDelete && (
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-red-500/20">
              <span className="text-xs text-red-200 mr-auto">
                Are you sure? This action cannot be undone.
              </span>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="px-3 py-1.5 rounded-lg border border-[#243452] text-xs text-slate-200 hover:bg-[#10192D]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDeleteWorkspaceData()}
                className="px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 text-xs font-medium text-white"
              >
                {deleting ? 'Deleting...' : 'Confirm permanent deletion'}
              </button>
            </div>
          )}
        </section>
      ) : (
        <section className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Shield className="h-4 w-4 text-slate-400 mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-white">Reset demonstration state</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Restore default mock agent decisions, governance rules, integrations, and budget cap.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onResetDemo}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#243452] bg-[#080E1C] hover:bg-[#10192D] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap self-start sm:self-auto"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset demo data
          </button>
        </section>
      )}
    </div>
  );
}

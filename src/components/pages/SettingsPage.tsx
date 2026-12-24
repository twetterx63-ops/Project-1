import { useState, useEffect } from 'react';
import {
  ArrowRight,
  BookOpen,
  Bot,
  CheckCircle2,
  CreditCard,
  FileSpreadsheet,
  Info,
  LayoutDashboard,
  Loader2,
  LogIn,
  Plug,
  Presentation,
  RotateCcw,
  ScrollText,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  Wrench,
} from 'lucide-react';
import { PageId, Workspace } from '../../types';
import { authFetch } from '../../lib/firebase';
import { formatINR } from '../../utils/format';
import { TARGET_AI_OPTIONS, type TargetAiProfileId } from '../../utils/targetAi';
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

type SettingsTabId =
  | 'account'
  | 'appearance'
  | 'providers'
  | 'target-ai'
  | 'privacy'
  | 'retention'
  | 'usage'
  | 'advanced'
  | 'system';

const SETTINGS_TABS: { id: SettingsTabId; label: string }[] = [
  { id: 'account', label: 'Account' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'providers', label: 'AI Providers' },
  { id: 'target-ai', label: 'Default target AI' },
  { id: 'privacy', label: 'Privacy and data' },
  { id: 'retention', label: 'History and retention' },
  { id: 'usage', label: 'Usage and budgets' },
  { id: 'advanced', label: 'Advanced Tools' },
  { id: 'system', label: 'System Information' },
];

const ADVANCED_TOOL_LINKS: {
  id: PageId;
  label: string;
  description: string;
  icon: typeof Sparkles;
}[] = [
  {
    id: 'prompt-intelligence',
    label: 'Advanced Prompt Workspace',
    description: 'Full prompt refinement studio, model controls, and offline Manual Builder.',
    icon: Sparkles,
  },
  {
    id: 'policy',
    label: 'Full Policy Intelligence',
    description: 'Detailed deterministic risk evaluation, history, and safer prompt rewrites.',
    icon: ShieldCheck,
  },
  {
    id: 'library',
    label: 'Policy Library',
    description: 'Official provider usage policy portals and references.',
    icon: BookOpen,
  },
  {
    id: 'agents',
    label: 'Agent Governance',
    description: 'Workspace rules and simulated approval queue.',
    icon: Bot,
  },
  {
    id: 'logs',
    label: 'Activity Logs',
    description: 'Workspace activity history and CSV export.',
    icon: ScrollText,
  },
  {
    id: 'integrations',
    label: 'Integrations',
    description: 'Simulated provider connection catalog.',
    icon: Plug,
  },
  {
    id: 'reports',
    label: 'Reports',
    description: 'Downloadable workspace CSV reports.',
    icon: FileSpreadsheet,
  },
  {
    id: 'knowledge',
    label: 'Knowledge Files',
    description: 'User project document storage (planned, not yet enabled).',
    icon: BookOpen,
  },
  {
    id: 'analytics',
    label: 'Analytics Overview',
    description: 'Workspace summary dashboard.',
    icon: LayoutDashboard,
  },
  {
    id: 'explain',
    label: 'About Project 1',
    description: 'Interactive product guide (Tamil & English).',
    icon: Presentation,
  },
  {
    id: 'business',
    label: 'Business Model',
    description: 'Proposed plans and revenue calculator.',
    icon: TrendingUp,
  },
];

// Aligned with server PLAN_ENTITLEMENTS in src/server/seedData.ts
const PREVIEW_PLANS = [
  { id: 'starter' as const, name: 'Starter', price: 499, assessments: 50, usageRows: 250, projects: 3 },
  { id: 'professional' as const, name: 'Professional', price: 999, assessments: 250, usageRows: 1500, projects: 10 },
  { id: 'business' as const, name: 'Business', price: 2999, assessments: 1500, usageRows: 10000, projects: 50 },
];

interface SettingsPageProps {
  workspace: Workspace;
  monthlyBudget: number;
  onChangeBudget: (val: number) => void;
  defaultTargetAi: TargetAiProfileId;
  onChangeDefaultTargetAi: (val: TargetAiProfileId) => void;
  onResetDemo: () => void;
  isAuthenticated?: boolean;
  displayName?: string;
  userEmail?: string;
  aiConsentDefault?: boolean;
  storePromptContent?: boolean;
  promptRetentionDays?: number;
  subscription?: SessionSubscription | null;
  onOpenAuth?: () => void;
  onRefreshSession?: () => void;
  onDataDeleted?: () => void;
  onNavigate?: (page: PageId) => void;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

export function SettingsPage({
  workspace,
  monthlyBudget,
  onChangeBudget,
  defaultTargetAi,
  onChangeDefaultTargetAi,
  onResetDemo,
  isAuthenticated = false,
  displayName = '',
  userEmail = '',
  aiConsentDefault = false,
  storePromptContent = false,
  promptRetentionDays = 30,
  subscription,
  onOpenAuth,
  onRefreshSession,
  onDataDeleted,
  onNavigate,
  onNotify,
}: SettingsPageProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>('account');
  const [nameDraft, setNameDraft] = useState(displayName);
  const [workspaceLabel, setWorkspaceLabel] = useState(workspace.name);
  const [budgetVal, setBudgetVal] = useState(String(monthlyBudget));
  const [consentDefault, setConsentDefault] = useState(aiConsentDefault);
  const [storePrompts, setStorePrompts] = useState(storePromptContent);
  const [retentionDays, setRetentionDays] = useState(String(promptRetentionDays));

  const [saving, setSaving] = useState(false);
  const [switchingPlan, setSwitchingPlan] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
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
      onNotify('Preferences updated', 'Saved locally for this preview session.', 'success');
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
      onNotify('Settings saved', 'Your account preferences have been updated.', 'success');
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
    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') return;
    setDeleting(true);
    try {
      const res = await authFetch('/api/me/data', { method: 'DELETE' });
      if (!res.ok) {
        onNotify('Deletion failed', 'Could not delete workspace data.', 'danger');
        return;
      }
      setConfirmDelete(false);
      setDeleteConfirmText('');
      onNotify('Workspace data deleted', 'All saved records for this account have been removed.', 'info');
      onDataDeleted?.();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="max-w-5xl space-y-6 py-2">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold tracking-tight text-[#E8ECF3]">Settings</h1>
          <p className="text-[15px] text-[#A9B1C0] mt-1">
            Manage your account, AI preferences, privacy defaults, and data retention.
          </p>
        </div>

        {!isAuthenticated && onOpenAuth && (
          <button
            type="button"
            onClick={onOpenAuth}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[13px] font-medium text-white whitespace-nowrap self-start sm:self-auto"
          >
            <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sign in</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Category sidebar */}
        <nav
          aria-label="Settings categories"
          className="flex lg:flex-col gap-1 overflow-x-auto pb-1 lg:pb-0"
        >
          {SETTINGS_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-2 rounded-lg text-left text-[13.5px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED] ${
                  active
                    ? 'bg-[#282D38] text-[#E8ECF3]'
                    : 'text-[#A9B1C0] hover:bg-[#20242D] hover:text-[#E8ECF3]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Active settings content */}
        <div className="lg:col-span-3 space-y-6">
          {activeTab === 'account' && (
            <>
              <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-6 space-y-5">
                <div className="pb-4 border-b border-[#2E3440]">
                  <h2 className="text-[18px] font-semibold text-[#E8ECF3]">Account</h2>
                  <p className="text-[13px] text-[#8690A2] mt-0.5">
                    {isAuthenticated ? userEmail || 'Signed-in account' : 'Sign in to save settings across sessions.'}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {isAuthenticated && (
                    <div>
                      <label htmlFor="p1-display-name" className="block text-[13px] font-medium text-[#E8ECF3] mb-1.5">
                        Display name
                      </label>
                      <input
                        id="p1-display-name"
                        type="text"
                        value={nameDraft}
                        onChange={(e) => setNameDraft(e.target.value)}
                        className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3.5 py-2 text-[14px] text-[#E8ECF3] focus:border-[#5687ED] focus:outline-none"
                      />
                    </div>
                  )}

                  <div>
                    <label htmlFor="p1-ws-label" className="block text-[13px] font-medium text-[#E8ECF3] mb-1.5">
                      Workspace name
                    </label>
                    <input
                      id="p1-ws-label"
                      type="text"
                      value={workspaceLabel}
                      onChange={(e) => setWorkspaceLabel(e.target.value)}
                      className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3.5 py-2 text-[14px] text-[#E8ECF3] focus:border-[#5687ED] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave()}
                    className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] disabled:opacity-50 text-[13px] font-medium text-white"
                  >
                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Save account</span>
                  </button>
                </div>
              </section>

              {!isAuthenticated && (
                <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <Shield className="h-4 w-4 text-[#A9B1C0] mt-0.5 shrink-0" aria-hidden="true" />
                    <div>
                      <h3 className="text-[14px] font-semibold text-[#E8ECF3]">Reset preview state</h3>
                      <p className="text-[13px] text-[#A9B1C0] mt-0.5">
                        Restore default local preview settings.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onResetDemo}
                    className="inline-flex items-center gap-2 h-9 px-4 rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#282D38] text-[13px] font-medium text-[#E8ECF3] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Reset preview</span>
                  </button>
                </section>
              )}
            </>
          )}

          {activeTab === 'appearance' && (
            <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-6 space-y-4">
              <div className="pb-4 border-b border-[#2E3440]">
                <h2 className="text-[18px] font-semibold text-[#E8ECF3]">Appearance</h2>
                <p className="text-[13px] text-[#8690A2] mt-0.5">
                  Project 1 uses a calm dark-mode palette designed for comfortable reading.
                </p>
              </div>
              <div className="rounded-lg bg-[#171A21] p-4 space-y-2 text-[13.5px] text-[#A9B1C0]">
                <p className="font-medium text-[#E8ECF3]">Theme: Dark (active)</p>
                <p>
                  Light mode is not enabled yet. Palette tokens use high-contrast text (#E8ECF3) on
                  calm neutral dark surfaces (#101217, #171A21, #20242D).
                </p>
              </div>
            </section>
          )}

          {activeTab === 'providers' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-[#353B46] bg-[#171A21] px-4 py-3 flex items-start gap-2.5 text-[13px] text-[#A9B1C0]">
                <Info className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5" aria-hidden="true" />
                <p>
                  API keys are optional. You can use local prompt analysis and Manual Mode without
                  connecting any external AI provider.
                </p>
              </div>
              <AiProviderConfigSection isAuthenticated={isAuthenticated} onNotify={onNotify} />
              <ConnectedProvidersSection
                isAuthenticated={isAuthenticated}
                onOpenAuth={onOpenAuth}
                onNotify={onNotify}
              />
            </div>
          )}

          {activeTab === 'target-ai' && (
            <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-6 space-y-5">
              <div className="pb-4 border-b border-[#2E3440]">
                <h2 className="text-[18px] font-semibold text-[#E8ECF3]">Default target AI</h2>
                <p className="text-[13px] text-[#8690A2] mt-0.5">
                  Choose the AI platform you normally prepare prompts for. Selecting a target AI
                  does <strong className="text-[#E8ECF3] font-medium">not</strong> connect an API
                  key or send requests to that platform.
                </p>
              </div>

              <div className="space-y-2">
                {TARGET_AI_OPTIONS.map((opt) => {
                  const selected = defaultTargetAi === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        onChangeDefaultTargetAi(opt.id);
                        onNotify(
                          'Default target updated',
                          `New prompts will default to ${opt.label} formatting (stored locally in this browser).`,
                          'info'
                        );
                      }}
                      className={`w-full text-left rounded-lg border px-4 py-3 flex items-center justify-between gap-3 transition-colors ${
                        selected
                          ? 'border-[#5687ED] bg-[#282D38]'
                          : 'border-[#353B46] bg-[#171A21] hover:bg-[#282D38]/70'
                      }`}
                    >
                      <div>
                        <p className="text-[14px] font-medium text-[#E8ECF3]">{opt.label}</p>
                        <p className="text-[12.5px] text-[#8690A2] mt-0.5">{opt.platformHint}</p>
                      </div>
                      {selected && (
                        <CheckCircle2 className="h-4 w-4 text-[#5687ED] shrink-0" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
              <p className="text-[12px] text-[#8690A2]">
                Stored as a browser preference until per-account target AI syncing is added.
              </p>
            </section>
          )}

          {activeTab === 'privacy' && (
            <div className="space-y-6">
              <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-6 space-y-5">
                <div className="pb-4 border-b border-[#2E3440]">
                  <h2 className="text-[18px] font-semibold text-[#E8ECF3]">Privacy and data</h2>
                  <p className="text-[13px] text-[#A9B1C0] mt-0.5">
                    Control when prompts are sent externally. Project 1 never sends content silently.
                  </p>
                </div>

                <div className="flex items-center justify-between gap-4 py-2">
                  <div>
                    <p className="text-[14px] font-medium text-[#E8ECF3]">
                      Pre-select external AI review consent in Policy Intelligence
                    </p>
                    <p className="text-[13px] text-[#A9B1C0] mt-0.5">
                      Does not affect the main chat workspace, where external consent is always
                      explicit and unchecked by default.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={consentDefault}
                    onClick={() => setConsentDefault((v) => !v)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED] ${
                      consentDefault ? 'bg-[#5687ED]' : 'bg-[#353B46]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                        consentDefault ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="rounded-lg bg-[#171A21] p-4 text-[13px] text-[#A9B1C0] leading-relaxed">
                  External AI provider data handling depends on each provider&apos;s applicable terms
                  and your account settings. Local prompt analysis runs strictly inside your browser.
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave()}
                    className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] disabled:opacity-55 text-[13px] font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED]"
                  >
                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Save privacy preferences</span>
                  </button>
                </div>
              </section>

              {/* Danger Zone */}
              <section
                aria-labelledby="p1-danger-zone-title"
                className="rounded-xl border border-red-500/35 bg-red-950/15 p-6 space-y-4"
              >
                <div className="pb-3 border-b border-red-500/20">
                  <h3 id="p1-danger-zone-title" className="text-[16px] font-semibold text-red-200">
                    Danger Zone
                  </h3>
                  <p className="text-[13px] text-[#C5CCD8] mt-0.5">
                    Destructive actions cannot be undone.
                  </p>
                </div>

                {isAuthenticated ? (
                  <>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <Trash2 className="h-4 w-4 text-red-400 mt-0.5 shrink-0" aria-hidden="true" />
                        <div>
                          <h4 className="text-[14px] font-semibold text-[#E8ECF3]">
                            Delete all my workspace data
                          </h4>
                          <p className="text-[13px] text-[#A9B1C0] mt-0.5">
                            Permanently removes your projects, prompt history, policy assessments,
                            usage records, and logs for this account.
                          </p>
                        </div>
                      </div>
                      {!confirmDelete && (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDelete(true);
                            setDeleteConfirmText('');
                          }}
                          className="h-9 px-4 rounded-lg border border-red-500/50 text-[13px] font-medium text-red-200 hover:bg-red-950/40 whitespace-nowrap self-start sm:self-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                        >
                          Delete workspace data
                        </button>
                      )}
                    </div>

                    {confirmDelete && (
                      <div className="rounded-lg border border-red-500/30 bg-[#101217] p-4 space-y-3">
                        <label
                          htmlFor="p1-delete-confirm-input"
                          className="block text-[13px] text-red-200 leading-relaxed"
                        >
                          This permanently deletes all saved records in your workspace. Type{' '}
                          <strong className="font-mono text-white">DELETE</strong> below to confirm.
                        </label>
                        <input
                          id="p1-delete-confirm-input"
                          type="text"
                          value={deleteConfirmText}
                          onChange={(e) => setDeleteConfirmText(e.target.value)}
                          placeholder="Type DELETE to confirm"
                          autoComplete="off"
                          className="w-full sm:max-w-xs rounded-lg border border-red-500/40 bg-[#171A21] px-3 py-2 text-[13px] text-[#E8ECF3] placeholder:text-[#8690A2] focus:border-red-400 focus:outline-none"
                        />
                        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDelete(false);
                              setDeleteConfirmText('');
                            }}
                            className="h-8 px-3 rounded-lg border border-[#353B46] text-[13px] text-[#E8ECF3] hover:bg-[#282D38] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={deleting || deleteConfirmText.trim().toUpperCase() !== 'DELETE'}
                            onClick={() => void handleDeleteWorkspaceData()}
                            className="h-8 px-3.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-45 disabled:cursor-not-allowed text-[13px] font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                          >
                            {deleting ? 'Deleting...' : 'Confirm permanent delete'}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[13px] text-[#A9B1C0]">
                    Sign in to manage or permanently delete saved workspace data.
                  </p>
                )}
              </section>
            </div>
          )}

          {activeTab === 'retention' && (
            <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-6 space-y-5">
              <div className="pb-4 border-b border-[#2E3440]">
                <h2 className="text-[18px] font-semibold text-[#E8ECF3]">History and retention</h2>
                <p className="text-[13px] text-[#8690A2] mt-0.5">
                  Choose whether full prompt text is kept and how long it stays before cleanup.
                </p>
              </div>

              <div className="flex items-center justify-between gap-4 py-2">
                <div>
                  <p className="text-[14px] font-medium text-[#E8ECF3]">
                    Store full prompt text in history
                  </p>
                  <p className="text-[13px] text-[#8690A2] mt-0.5">
                    When off, full prompt content is not stored. Note: the current backend still
                    keeps a short secret-redacted preview snippet until you delete the entry.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={storePrompts}
                  onClick={() => setStorePrompts((v) => !v)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                    storePrompts ? 'bg-[#5687ED]' : 'bg-[#353B46]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                      storePrompts ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="max-w-xs">
                <label
                  htmlFor="p1-retention-days"
                  className="block text-[13px] font-medium text-[#E8ECF3] mb-1.5"
                >
                  Full-content retention window (days)
                </label>
                <input
                  id="p1-retention-days"
                  type="number"
                  min={1}
                  max={365}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(e.target.value)}
                  className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3.5 py-2 text-[14px] tabular-nums text-[#E8ECF3]"
                />
                <p className="text-[12px] text-[#8690A2] mt-1">
                  Allowed range: 1 to 365 days (current default: 30 days).
                </p>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] disabled:opacity-50 text-[13px] font-medium text-white"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Save retention settings</span>
                </button>
              </div>
            </section>
          )}

          {activeTab === 'usage' && (
            <div className="space-y-6">
              <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-6 space-y-4">
                <div className="pb-4 border-b border-[#2E3440]">
                  <h2 className="text-[18px] font-semibold text-[#E8ECF3]">Usage and budgets</h2>
                  <p className="text-[13px] text-[#8690A2] mt-0.5">
                    Optional monthly API budget reference. Automated alert delivery is not enabled.
                  </p>
                </div>

                <div className="max-w-xs">
                  <label
                    htmlFor="p1-ws-budget"
                    className="block text-[13px] font-medium text-[#E8ECF3] mb-1.5"
                  >
                    Monthly API budget cap (INR)
                  </label>
                  <input
                    id="p1-ws-budget"
                    type="number"
                    min={500}
                    step={500}
                    value={budgetVal}
                    onChange={(e) => setBudgetVal(e.target.value)}
                    className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3.5 py-2 text-[14px] tabular-nums text-[#E8ECF3]"
                  />
                  <p className="text-[12px] text-[#8690A2] mt-1">
                    Existing workspaces default to ₹18,000/mo on the server (minimum ₹500).
                  </p>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave()}
                    className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] disabled:opacity-50 text-[13px] font-medium text-white"
                  >
                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Save budget</span>
                  </button>
                </div>
              </section>

              {isAuthenticated && subscription && (
                <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-6 space-y-4">
                  <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#2E3440]">
                    <div className="flex items-center gap-2">
                      <CreditCard className="h-4 w-4 text-[#5687ED]" aria-hidden="true" />
                      <div>
                        <h3 className="text-[16px] font-semibold text-[#E8ECF3]">
                          Preview plan quotas (no real billing)
                        </h3>
                        <p className="text-[12.5px] text-[#8690A2]">
                          Test proposed limits without entering payment details.
                        </p>
                      </div>
                    </div>
                    <span className="text-[13px] font-medium capitalize text-[#5687ED]">
                      {subscription.planTier}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {PREVIEW_PLANS.map((plan) => {
                      const active = subscription.planTier === plan.id;
                      return (
                        <div
                          key={plan.id}
                          className={`rounded-lg border p-4 flex flex-col justify-between space-y-3 ${
                            active
                              ? 'border-[#5687ED] bg-[#282D38]'
                              : 'border-[#353B46] bg-[#171A21]'
                          }`}
                        >
                          <div>
                            <h4 className="text-[14px] font-semibold text-[#E8ECF3]">{plan.name}</h4>
                            <p className="text-[18px] font-semibold tabular-nums text-[#E8ECF3] mt-1">
                              {formatINR(plan.price)}
                              <span className="text-[12px] font-normal text-[#8690A2]">/mo proposed</span>
                            </p>
                            <ul className="text-[12.5px] text-[#A9B1C0] mt-2 space-y-1">
                              <li>{plan.assessments.toLocaleString()} policy checks / mo</li>
                              <li>{plan.usageRows.toLocaleString()} usage records / mo</li>
                              <li>Up to {plan.projects} projects</li>
                            </ul>
                          </div>
                          <button
                            type="button"
                            disabled={active || switchingPlan !== null}
                            onClick={() => void handleSwitchPlan(plan.id)}
                            className="w-full h-8 rounded-lg border border-[#353B46] text-[12.5px] font-medium text-[#E8ECF3] hover:bg-[#2E3442] disabled:opacity-50"
                          >
                            {active
                              ? 'Current preview'
                              : switchingPlan === plan.id
                                ? 'Switching...'
                                : `Preview ${plan.name}`}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          )}

          {activeTab === 'advanced' && (
            <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-6 space-y-5">
              <div className="pb-4 border-b border-[#2E3440]">
                <h2 className="text-[18px] font-semibold text-[#E8ECF3]">Advanced Tools</h2>
                <p className="text-[13px] text-[#A9B1C0] mt-1">
                  Secondary workspaces, governance pages, reports, and provider diagnostics moved out
                  of the primary sidebar to keep daily prompt work focused.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {ADVANCED_TOOL_LINKS.map((tool) => {
                  const Icon = tool.icon;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => onNavigate?.(tool.id)}
                      className="text-left rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#252A35] hover:border-[#474F5E] p-4 flex items-start justify-between gap-3 transition-colors group"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <Icon
                          className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="text-[13.5px] font-semibold text-[#E8ECF3]">{tool.label}</p>
                          <p className="text-[12px] text-[#8690A2] mt-0.5 leading-snug">
                            {tool.description}
                          </p>
                        </div>
                      </div>
                      <ArrowRight
                        className="h-4 w-4 text-[#8690A2] group-hover:text-[#E8ECF3] shrink-0 mt-0.5 transition-colors"
                        aria-hidden="true"
                      />
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setActiveTab('providers')}
                  className="text-left rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#252A35] hover:border-[#474F5E] p-4 flex items-start justify-between gap-3 transition-colors group"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <Wrench className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-semibold text-[#E8ECF3]">
                        Provider diagnostics
                      </p>
                      <p className="text-[12px] text-[#8690A2] mt-0.5 leading-snug">
                        Inspect readiness, rate limits, and manual troubleshooting discovery inside
                        AI Providers &gt; Developer Information.
                      </p>
                    </div>
                  </div>
                  <ArrowRight
                    className="h-4 w-4 text-[#8690A2] group-hover:text-[#E8ECF3] shrink-0 mt-0.5 transition-colors"
                    aria-hidden="true"
                  />
                </button>
              </div>
            </section>
          )}

          {activeTab === 'system' && (
            <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-6 space-y-4">
              <div className="pb-4 border-b border-[#2E3440]">
                <h2 className="text-[18px] font-semibold text-[#E8ECF3]">System Information</h2>
                <p className="text-[13px] text-[#8690A2] mt-0.5">
                  Technical status moved out of the main navigation sidebar.
                </p>
              </div>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[13.5px]">
                <div className="rounded-lg bg-[#171A21] p-4">
                  <dt className="text-[#8690A2]">Authentication</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">
                    {isAuthenticated ? 'Firebase Authentication (signed in)' : 'Firebase Authentication (signed out)'}
                  </dd>
                </div>
                <div className="rounded-lg bg-[#171A21] p-4">
                  <dt className="text-[#8690A2]">Database</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">
                    PostgreSQL (via Express + Drizzle)
                  </dd>
                </div>
                <div className="rounded-lg bg-[#171A21] p-4">
                  <dt className="text-[#8690A2]">Environment mode</dt>
                  <dd className="text-[#E8ECF3] font-medium mt-0.5">
                    {isAuthenticated ? 'Authenticated workspace' : 'Preview Mode'}
                  </dd>
                </div>
                <div className="rounded-lg bg-[#171A21] p-4">
                  <dt className="text-[#8690A2]">Browser extension</dt>
                  <dd className="text-[#A9B1C0] font-medium mt-0.5">Not implemented yet</dd>
                </div>
              </dl>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

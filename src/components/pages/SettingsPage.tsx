import { useState, useEffect, useRef } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Globe2,
  History,
  Info,
  Loader2,
  LogIn,
  RotateCcw,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  User,
} from 'lucide-react';
import { Workspace } from '../../types';
import { authFetch } from '../../lib/firebase';
import { TARGET_AI_OPTIONS, type TargetAiProfileId } from '../../utils/targetAi';
import type { MultiProviderStatusPayload } from '../../utils/providerStatus';
import type { ProcessingPreference } from '../../shared/intelligence';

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

type SettingsTabId = 'general' | 'preferences' | 'privacy' | 'plan';

const SETTINGS_TABS: {
  id: SettingsTabId;
  label: string;
  description: string;
  icon: typeof User;
}[] = [
  { id: 'general', label: 'General', description: 'Account & appearance', icon: User },
  {
    id: 'preferences',
    label: 'Preferences',
    description: 'Target AI & language',
    icon: SlidersHorizontal,
  },
  {
    id: 'privacy',
    label: 'Privacy & History',
    description: 'Consent & retention',
    icon: ShieldCheck,
  },
  { id: 'plan', label: 'Plan & Usage', description: 'Allowance & plan status', icon: CreditCard },
];

interface SettingsPageProps {
  workspace: Workspace;
  defaultTargetAi: TargetAiProfileId;
  onChangeDefaultTargetAi: (val: TargetAiProfileId) => void;
  processingPreference: ProcessingPreference;
  onChangeProcessingPreference: (next: ProcessingPreference) => void;
  applicationLimits?: MultiProviderStatusPayload['applicationLimits'] | null;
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
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

function formatResetDate(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}

export function SettingsPage({
  workspace,
  defaultTargetAi,
  onChangeDefaultTargetAi,
  processingPreference,
  onChangeProcessingPreference,
  applicationLimits = null,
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
  onNotify,
}: SettingsPageProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>('general');
  const [nameDraft, setNameDraft] = useState(displayName);
  const [workspaceLabel, setWorkspaceLabel] = useState(workspace.name);
  const [consentDefault, setConsentDefault] = useState(aiConsentDefault);
  const [storePrompts, setStorePrompts] = useState(storePromptContent);
  const [retentionDays, setRetentionDays] = useState(String(promptRetentionDays));

  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);

  const radioRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    setNameDraft(displayName);
    setWorkspaceLabel(workspace.name);
    setConsentDefault(aiConsentDefault);
    setStorePrompts(storePromptContent);
    setRetentionDays(String(promptRetentionDays));
  }, [
    displayName,
    workspace.name,
    aiConsentDefault,
    storePromptContent,
    promptRetentionDays,
  ]);

  const handleSave = async () => {
    if (!isAuthenticated) {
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

      onRefreshSession?.();
      onNotify('Settings saved', 'Your account preferences have been updated.', 'success');
    } finally {
      setSaving(false);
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
      onNotify(
        'Workspace data deleted',
        'All saved records for this account have been removed.',
        'info'
      );
      onDataDeleted?.();
    } finally {
      setDeleting(false);
    }
  };

  const handleTargetRadioKeyDown = (e: React.KeyboardEvent, idx: number) => {
    const total = TARGET_AI_OPTIONS.length;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIdx = (idx + 1) % total;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIdx = (idx - 1 + total) % total;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = total - 1;
    }
    if (nextIdx !== null) {
      e.preventDefault();
      const nextOpt = TARGET_AI_OPTIONS[nextIdx];
      onChangeDefaultTargetAi(nextOpt.id);
      radioRefs.current[nextIdx]?.focus();
    }
  };

  const hasValidAllowance =
    isAuthenticated &&
    applicationLimits !== null &&
    typeof applicationLimits.monthlyUserLimit === 'number' &&
    applicationLimits.monthlyUserLimit > 0 &&
    typeof applicationLimits.monthlyUserRemaining === 'number' &&
    Number.isFinite(applicationLimits.monthlyUserRemaining);

  const monthlyLimit = hasValidAllowance ? applicationLimits.monthlyUserLimit : 0;
  const monthlyRemaining = hasValidAllowance
    ? Math.max(0, Math.min(monthlyLimit, applicationLimits.monthlyUserRemaining))
    : 0;
  const monthlyUsed = hasValidAllowance ? Math.max(0, monthlyLimit - monthlyRemaining) : 0;
  const monthlyUsedPct = hasValidAllowance
    ? Math.min(100, Math.round((monthlyUsed / monthlyLimit) * 100))
    : 0;
  const monthlyResetLabel = hasValidAllowance
    ? formatResetDate(applicationLimits.monthlyResetAt)
    : null;

  const hasValidAssessmentUsage =
    isAuthenticated &&
    subscription !== null &&
    subscription !== undefined &&
    subscription.monthlyAssessmentLimit > 0 &&
    Number.isFinite(subscription.assessmentsUsed);

  return (
    <div className="w-full max-w-[1280px] mx-auto space-y-6 py-2">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#2E3440] pb-5">
        <div>
          <h1 className="text-[26px] sm:text-[28px] font-semibold tracking-tight text-[#E8ECF3]">
            Settings
          </h1>
          <p className="text-[15px] text-[#A9B1C0] mt-1 max-w-2xl leading-relaxed">
            Manage your account, prompt preferences, privacy controls, and monthly allowance.
          </p>
        </div>

        {!isAuthenticated && onOpenAuth && (
          <button
            type="button"
            onClick={onOpenAuth}
            className="inline-flex items-center gap-1.5 h-10 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[14px] font-medium text-white whitespace-nowrap self-start sm:self-auto transition-colors"
          >
            <LogIn className="h-4 w-4" aria-hidden="true" />
            <span>Sign in</span>
          </button>
        )}
      </div>

      {/* Mobile category selector */}
      <div className="lg:hidden">
        <label
          htmlFor="p1-settings-mobile-nav"
          className="block text-[13px] font-medium text-[#A9B1C0] mb-1.5"
        >
          Settings section
        </label>
        <select
          id="p1-settings-mobile-nav"
          value={activeTab}
          onChange={(e) => setActiveTab(e.target.value as SettingsTabId)}
          className="w-full h-11 rounded-xl border border-[#353B46] bg-[#20242D] px-3.5 text-[15px] font-medium text-[#E8ECF3] focus:border-[#5687ED] focus:outline-none"
        >
          {SETTINGS_TABS.map((tab) => (
            <option key={tab.id} value={tab.id}>
              {tab.label} — {tab.description}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col lg:flex-row gap-6 lg:gap-8 items-start">
        {/* Sticky fixed-width desktop settings navigation */}
        <nav
          aria-label="Settings categories"
          className="hidden lg:flex flex-col gap-1 w-[220px] shrink-0 sticky top-20 self-start"
        >
          {SETTINGS_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(tab.id)}
                className={`w-full flex items-start gap-2.5 px-3 py-2.5 rounded-xl text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED] ${
                  active
                    ? 'bg-[#282D38] text-[#E8ECF3]'
                    : 'text-[#A9B1C0] hover:bg-[#20242D] hover:text-[#E8ECF3]'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 mt-0.5 ${active ? 'text-[#5687ED]' : 'text-[#8690A2]'}`}
                  aria-hidden="true"
                />
                <span className="min-w-0">
                  <span className="block text-[14px] font-medium leading-snug">{tab.label}</span>
                  <span className="block text-[12px] text-[#8690A2] mt-0.5 leading-snug">
                    {tab.description}
                  </span>
                </span>
              </button>
            );
          })}
        </nav>

        {/* Flexible main content area */}
        <div className="flex-1 w-full min-w-0 space-y-5">
          {/* 1. GENERAL */}
          {activeTab === 'general' && (
            <>
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
                <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 sm:p-6 space-y-5 flex flex-col">
                  <div className="pb-4 border-b border-[#2E3440]">
                    <h2 className="text-[19px] font-semibold text-[#E8ECF3]">Account</h2>
                    <p className="text-[14px] text-[#A9B1C0] mt-1">
                      {isAuthenticated
                        ? userEmail || 'Signed-in account'
                        : 'Sign in to save your settings across devices.'}
                    </p>
                  </div>

                  <div className="space-y-4 flex-1">
                    {isAuthenticated && (
                      <div>
                        <label
                          htmlFor="p1-display-name"
                          className="block text-[14px] font-medium text-[#E8ECF3] mb-1.5"
                        >
                          Display name
                        </label>
                        <input
                          id="p1-display-name"
                          type="text"
                          value={nameDraft}
                          onChange={(e) => setNameDraft(e.target.value)}
                          className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3.5 py-2.5 text-[15px] text-[#E8ECF3] focus:border-[#5687ED] focus:outline-none"
                        />
                      </div>
                    )}

                    <div>
                      <label
                        htmlFor="p1-ws-label"
                        className="block text-[14px] font-medium text-[#E8ECF3] mb-1.5"
                      >
                        Workspace name
                      </label>
                      <input
                        id="p1-ws-label"
                        type="text"
                        value={workspaceLabel}
                        onChange={(e) => setWorkspaceLabel(e.target.value)}
                        className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3.5 py-2.5 text-[15px] text-[#E8ECF3] focus:border-[#5687ED] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave()}
                      className="inline-flex items-center gap-2 h-10 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] disabled:opacity-50 text-[14px] font-medium text-white transition-colors"
                    >
                      {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                      <span>Save changes</span>
                    </button>
                  </div>
                </section>

                <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 sm:p-6 space-y-5 flex flex-col">
                  <div className="pb-4 border-b border-[#2E3440]">
                    <h2 className="text-[19px] font-semibold text-[#E8ECF3]">Appearance</h2>
                    <p className="text-[14px] text-[#A9B1C0] mt-1">
                      Visual theme used across your workspace.
                    </p>
                  </div>

                  <div className="space-y-3 flex-1">
                    <div className="flex items-center justify-between gap-3 py-2 border-b border-[#2E3440]">
                      <div>
                        <p className="text-[15px] font-medium text-[#E8ECF3]">Dark theme</p>
                        <p className="text-[13.5px] text-[#A9B1C0] mt-0.5">
                          Designed for focused reading with balanced contrast.
                        </p>
                      </div>
                      <span className="text-[13px] font-medium text-[#5687ED] whitespace-nowrap">
                        Active
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-3 py-2">
                      <div>
                        <p className="text-[15px] font-medium text-[#A9B1C0]">Light theme</p>
                        <p className="text-[13.5px] text-[#8690A2] mt-0.5">
                          Not available yet.
                        </p>
                      </div>
                      <span className="text-[13px] text-[#8690A2] whitespace-nowrap">Planned</span>
                    </div>
                  </div>
                </section>
              </div>

              {!isAuthenticated && (
                <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <Shield className="h-4 w-4 text-[#A9B1C0] mt-1 shrink-0" aria-hidden="true" />
                    <div>
                      <h3 className="text-[15px] font-semibold text-[#E8ECF3]">
                        Reset preview settings
                      </h3>
                      <p className="text-[14px] text-[#A9B1C0] mt-0.5">
                        Restore default preferences for this local preview session.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onResetDemo}
                    className="inline-flex items-center gap-2 h-10 px-4 rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#282D38] text-[14px] font-medium text-[#E8ECF3] whitespace-nowrap self-start sm:self-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED]"
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    <span>Reset preview</span>
                  </button>
                </section>
              )}
            </>
          )}

          {/* 2. PREFERENCES */}
          {activeTab === 'preferences' && (
            <>
              <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 sm:p-6 space-y-5">
                <div className="pb-4 border-b border-[#2E3440]">
                  <h2 className="text-[19px] font-semibold text-[#E8ECF3]">Default target AI</h2>
                  <p className="text-[14px] text-[#A9B1C0] mt-1 max-w-2xl leading-relaxed">
                    Choose the AI platform you normally prepare prompts for. This shapes prompt
                    formatting only and does not connect an account or require an API key.
                  </p>
                </div>

                <div
                  role="radiogroup"
                  aria-label="Default target AI"
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
                >
                  {TARGET_AI_OPTIONS.map((opt, idx) => {
                    const selected = defaultTargetAi === opt.id;
                    return (
                      <button
                        key={opt.id}
                        ref={(el) => {
                          radioRefs.current[idx] = el;
                        }}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        tabIndex={selected ? 0 : -1}
                        onKeyDown={(e) => handleTargetRadioKeyDown(e, idx)}
                        onClick={() => {
                          onChangeDefaultTargetAi(opt.id);
                          onNotify(
                            'Default target updated',
                            `New prompts will default to ${opt.label} formatting.`,
                            'info'
                          );
                        }}
                        className={`text-left rounded-xl border p-4 flex flex-col justify-between gap-2.5 min-h-[104px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED] ${
                          selected
                            ? 'border-[#5687ED] bg-[#282D38]'
                            : 'border-[#353B46] bg-[#171A21] hover:bg-[#252A35] hover:border-[#474F5E]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-[15px] font-semibold text-[#E8ECF3]">
                            {opt.label}
                            {opt.id === 'auto' && (
                              <span className="ml-2 text-[12px] font-normal text-[#8690A2]">
                                Default
                              </span>
                            )}
                          </span>
                          {selected && (
                            <CheckCircle2
                              className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                        <p className="text-[13.5px] text-[#A9B1C0] leading-snug">
                          {opt.platformHint}
                        </p>
                      </button>
                    );
                  })}
                </div>

                <p className="text-[13px] text-[#8690A2]">
                  Saved in this browser so new conversations open with your preferred destination.
                </p>
              </section>

              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
                <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 sm:p-6 space-y-4">
                  <div className="pb-3 border-b border-[#2E3440]">
                    <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                      Refinement preferences
                    </h2>
                    <p className="text-[14px] text-[#A9B1C0] mt-1">
                      Control how Project 1 improves your prompts.
                    </p>
                  </div>

                  <div className="flex items-start justify-between gap-4 py-1">
                    <div>
                      <p className="text-[15px] font-medium text-[#E8ECF3]">
                        Keep prompts local only
                      </p>
                      <p className="text-[13.5px] text-[#A9B1C0] mt-1 leading-relaxed">
                        Always refine prompts inside your browser without sending content to
                        external AI providers.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={processingPreference === 'local_only'}
                      onClick={() => {
                        const next =
                          processingPreference === 'local_only' ? 'auto' : 'local_only';
                        onChangeProcessingPreference(next);
                        onNotify(
                          next === 'local_only' ? 'Local-only mode on' : 'Automatic mode on',
                          next === 'local_only'
                            ? 'Prompts will stay strictly inside your browser.'
                            : 'Simple prompts stay local; complex prompts may use external AI only with consent.',
                          'info'
                        );
                      }}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors mt-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED] ${
                        processingPreference === 'local_only' ? 'bg-[#5687ED]' : 'bg-[#353B46]'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                          processingPreference === 'local_only'
                            ? 'translate-x-6'
                            : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                </section>

                <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 sm:p-6 space-y-4">
                  <div className="pb-3 border-b border-[#2E3440] flex items-start gap-2.5">
                    <Globe2 className="h-4 w-4 text-[#5687ED] shrink-0 mt-1" aria-hidden="true" />
                    <div>
                      <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                        Language preferences
                      </h2>
                      <p className="text-[14px] text-[#A9B1C0] mt-1">
                        Automatic language detection and script preservation.
                      </p>
                    </div>
                  </div>
                  <p className="text-[14px] text-[#A9B1C0] leading-relaxed">
                    English, Tamil, and mixed Tamil-English prompts are detected automatically so
                    your refined prompt keeps its original language and script.
                  </p>
                </section>
              </div>
            </>
          )}

          {/* 3. PRIVACY & HISTORY */}
          {activeTab === 'privacy' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
                <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 sm:p-6 space-y-5 flex flex-col">
                  <div className="pb-4 border-b border-[#2E3440]">
                    <h2 className="text-[19px] font-semibold text-[#E8ECF3]">
                      External processing consent
                    </h2>
                    <p className="text-[14px] text-[#A9B1C0] mt-1">
                      Project 1 never sends your prompts to an external provider without permission.
                    </p>
                  </div>

                  <div className="space-y-4 flex-1">
                    <div className="flex items-start justify-between gap-4 py-1">
                      <div>
                        <p className="text-[15px] font-medium text-[#E8ECF3]">
                          Pre-select external review in Policy Intelligence
                        </p>
                        <p className="text-[13.5px] text-[#A9B1C0] mt-1 leading-relaxed">
                          The main workspace always keeps external consent unchecked until you opt
                          in.
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={consentDefault}
                        onClick={() => setConsentDefault((v) => !v)}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors mt-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED] ${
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

                    <p className="text-[13.5px] text-[#8690A2] leading-relaxed pt-2 border-t border-[#2E3440]">
                      Data handling by external AI providers (Cloudflare Workers AI and Groq for
                      prompt refinement) follows each provider&apos;s terms and your account settings.
                      Optional structured decision checks via Articul8 BIVIA are disabled for
                      customer traffic and require separate explicit consent—existing refinement
                      consent never authorizes BIVIA. You can revoke session consent or enable
                      local-only mode anytime.
                    </p>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave()}
                      className="inline-flex items-center gap-2 h-10 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] disabled:opacity-55 text-[14px] font-medium text-white transition-colors"
                    >
                      {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                      <span>Save privacy</span>
                    </button>
                  </div>
                </section>

                <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 sm:p-6 space-y-5 flex flex-col">
                  <div className="pb-4 border-b border-[#2E3440] flex items-start gap-2.5">
                    <History className="h-4 w-4 text-[#5687ED] shrink-0 mt-1" aria-hidden="true" />
                    <div>
                      <h2 className="text-[19px] font-semibold text-[#E8ECF3]">
                        Prompt history &amp; retention
                      </h2>
                      <p className="text-[14px] text-[#A9B1C0] mt-1">
                        Choose whether full prompt text is kept and for how long.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-4 flex-1">
                    <div className="flex items-start justify-between gap-4 py-1">
                      <div>
                        <p className="text-[15px] font-medium text-[#E8ECF3]">
                          Store full prompt text in history
                        </p>
                        <p className="text-[13.5px] text-[#A9B1C0] mt-1 leading-relaxed">
                          When off, only a short redacted preview is kept until you delete the
                          entry.
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={storePrompts}
                        onClick={() => setStorePrompts((v) => !v)}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors mt-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED] ${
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
                        className="block text-[14px] font-medium text-[#E8ECF3] mb-1.5"
                      >
                        Retention period (days)
                      </label>
                      <input
                        id="p1-retention-days"
                        type="number"
                        min={1}
                        max={365}
                        value={retentionDays}
                        onChange={(e) => setRetentionDays(e.target.value)}
                        className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3.5 py-2.5 text-[15px] tabular-nums text-[#E8ECF3] focus:border-[#5687ED] focus:outline-none"
                      />
                      <p className="text-[13px] text-[#8690A2] mt-1">
                        Between 1 and 365 days (default: 30 days).
                      </p>
                    </div>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave()}
                      className="inline-flex items-center gap-2 h-10 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] disabled:opacity-55 text-[14px] font-medium text-white transition-colors"
                    >
                      {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                      <span>Save retention</span>
                    </button>
                  </div>
                </section>
              </div>

              {/* Data deletion & account controls */}
              <section
                aria-labelledby="p1-danger-zone-title"
                className="rounded-xl border border-red-500/35 bg-red-950/15 p-5 sm:p-6 space-y-4"
              >
                <div className="pb-3 border-b border-red-500/20">
                  <h3
                    id="p1-danger-zone-title"
                    className="text-[18px] font-semibold text-red-200"
                  >
                    Data deletion &amp; account controls
                  </h3>
                  <p className="text-[14px] text-[#C5CCD8] mt-0.5">
                    Permanent deletion cannot be undone.
                  </p>
                </div>

                {isAuthenticated ? (
                  <>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <Trash2
                          className="h-4 w-4 text-red-400 mt-1 shrink-0"
                          aria-hidden="true"
                        />
                        <div>
                          <h4 className="text-[15px] font-semibold text-[#E8ECF3]">
                            Delete all my workspace data
                          </h4>
                          <p className="text-[14px] text-[#A9B1C0] mt-0.5">
                            Removes your saved projects, prompt history, assessments, and usage
                            records for this account.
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
                          className="h-10 px-4 rounded-lg border border-red-500/50 text-[14px] font-medium text-red-200 hover:bg-red-950/40 whitespace-nowrap self-start sm:self-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                        >
                          Delete workspace data
                        </button>
                      )}
                    </div>

                    {confirmDelete && (
                      <div className="rounded-lg border border-red-500/30 bg-[#101217] p-4 space-y-3">
                        <label
                          htmlFor="p1-delete-confirm-input"
                          className="block text-[14px] text-red-200 leading-relaxed"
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
                          className="w-full sm:max-w-xs rounded-lg border border-red-500/40 bg-[#171A21] px-3.5 py-2 text-[14px] text-[#E8ECF3] placeholder:text-[#8690A2] focus:border-red-400 focus:outline-none"
                        />
                        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDelete(false);
                              setDeleteConfirmText('');
                            }}
                            className="h-9 px-3.5 rounded-lg border border-[#353B46] text-[14px] text-[#E8ECF3] hover:bg-[#282D38]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={
                              deleting || deleteConfirmText.trim().toUpperCase() !== 'DELETE'
                            }
                            onClick={() => void handleDeleteWorkspaceData()}
                            className="h-9 px-4 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-45 disabled:cursor-not-allowed text-[14px] font-medium text-white"
                          >
                            {deleting ? 'Deleting...' : 'Confirm permanent delete'}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[14px] text-[#A9B1C0]">
                    Sign in to manage or permanently delete saved workspace data.
                  </p>
                )}
              </section>
            </div>
          )}

          {/* 4. PLAN & USAGE */}
          {activeTab === 'plan' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
                <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 sm:p-6 space-y-5 flex flex-col">
                  <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#2E3440]">
                    <div>
                      <h2 className="text-[19px] font-semibold text-[#E8ECF3]">
                        Refinement allowance
                      </h2>
                      <p className="text-[14px] text-[#A9B1C0] mt-1">
                        Monthly AI-assisted refinement limit for your account.
                      </p>
                    </div>
                    {subscription && (
                      <span className="text-[13px] font-medium capitalize text-[#5687ED] whitespace-nowrap">
                        {subscription.planTier} preview
                      </span>
                    )}
                  </div>

                  {!isAuthenticated ? (
                    <p className="text-[14px] text-[#A9B1C0] leading-relaxed">
                      Sign in to view your current plan and monthly AI refinement allowance. Local
                      prompt improvements remain available immediately.
                    </p>
                  ) : hasValidAllowance ? (
                    <div className="space-y-4">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="text-[28px] font-semibold tabular-nums text-[#E8ECF3]">
                          {monthlyRemaining}{' '}
                          <span className="text-[15px] font-normal text-[#A9B1C0]">
                            of {monthlyLimit} remaining
                          </span>
                        </p>
                        <span className="text-[13.5px] text-[#8690A2] tabular-nums">
                          {monthlyUsed} used
                        </span>
                      </div>

                      <div className="h-2 w-full rounded-full bg-[#101217] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-transform origin-left ${
                            monthlyRemaining === 0 ? 'bg-amber-400' : 'bg-[#5687ED]'
                          }`}
                          style={{ width: `${monthlyUsedPct}%` }}
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[13.5px] text-[#A9B1C0]">
                        <span>
                          {monthlyResetLabel
                            ? `Resets on ${monthlyResetLabel}`
                            : 'Monthly reset schedule applies'}
                        </span>
                        <span className="text-[#8690A2]">
                          Local refinements do not use allowance
                        </span>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[14px] text-[#A9B1C0] leading-relaxed">
                      Your monthly AI refinement allowance is not currently available from the
                      server. Local prompt refinements remain available.
                    </p>
                  )}

                  {hasValidAssessmentUsage && subscription && (
                    <div className="pt-4 mt-auto border-t border-[#2E3440] flex items-center justify-between text-[13.5px] text-[#A9B1C0] tabular-nums">
                      <span>Policy checks used this month</span>
                      <span className="text-[#E8ECF3] font-medium">
                        {subscription.assessmentsUsed} / {subscription.monthlyAssessmentLimit}
                      </span>
                    </div>
                  )}
                </section>

                <section className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 sm:p-6 space-y-5 flex flex-col">
                  <div className="pb-4 border-b border-[#2E3440]">
                    <h2 className="text-[19px] font-semibold text-[#E8ECF3]">
                      Current plan &amp; upgrades
                    </h2>
                    <p className="text-[14px] text-[#A9B1C0] mt-1">
                      Account tier status and billing availability.
                    </p>
                  </div>

                  <div className="space-y-4 flex-1 text-[14px]">
                    <div className="flex items-center justify-between gap-3 py-1.5 border-b border-[#2E3440]">
                      <span className="text-[#A9B1C0]">Active tier</span>
                      <span className="font-medium capitalize text-[#E8ECF3]">
                        {isAuthenticated && subscription
                          ? `${subscription.planTier} preview`
                          : 'Free preview'}
                      </span>
                    </div>

                    {isAuthenticated && subscription && (
                      <>
                        <div className="flex items-center justify-between gap-3 py-1.5 border-b border-[#2E3440]">
                          <span className="text-[#A9B1C0]">Policy checks included</span>
                          <span className="tabular-nums text-[#E8ECF3]">
                            {subscription.monthlyAssessmentLimit.toLocaleString()} / month
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3 py-1.5 border-b border-[#2E3440]">
                          <span className="text-[#A9B1C0]">Workspace projects</span>
                          <span className="tabular-nums text-[#E8ECF3]">
                            Up to {subscription.maxProjects}
                          </span>
                        </div>
                      </>
                    )}

                    <div className="flex items-start gap-2.5 rounded-lg bg-[#171A21] p-3.5 text-[13.5px] text-[#A9B1C0] leading-relaxed">
                      <Info
                        className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <p>
                        Paid plans and self-serve upgrades are not available during the current
                        preview. No payment details are collected and no charges apply.
                      </p>
                    </div>
                  </div>
                </section>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

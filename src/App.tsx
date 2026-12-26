import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import { Search, X, ArrowRight } from 'lucide-react';
import {
  ActivityLogEntry,
  AgentActivity,
  AgentDecision,
  DateRangeId,
  GovernanceRule,
  IntegrationItem,
  PageId,
  PolicyAnalysisResult,
  ProviderId,
  ToastMessage,
  Workspace,
} from './types';
import {
  INITIAL_ACTIVITY_LOGS,
  INITIAL_AGENT_ACTIVITIES,
  INITIAL_GOVERNANCE_RULES,
  INITIAL_INTEGRATIONS,
  RECENT_POLICY_ALERTS,
  WORKSPACES,
} from './data/mockData';
import { createInitialDemoPolicyHistory } from './utils/policyEngine';
import { auth, authFetch, logOut } from './lib/firebase';
import { Sidebar } from './components/layout/Sidebar';
import { TopBar, type TopBarProjectOption } from './components/layout/TopBar';
import { AuthModal } from './components/auth/AuthModal';
import { ToastStack } from './components/ui/Toast';
import { AuthViewStatus } from './components/ui/FeatureStatus';
import { resolveProviderStatus, type RawManagedAiStatus } from './utils/providerStatus';
import type { TargetAiProfileId } from './utils/targetAi';
import {
  EXTERNAL_REFINEMENT_SCOPE,
  isConsentGrantValid,
  migrateLegacyProcessingPreference,
  type ConsentGrant,
  type ConsentScopeKey,
  type ProcessingPreference,
} from './shared/intelligence';
import { OverviewPage } from './components/pages/OverviewPage';
import { HomePage } from './components/pages/HomePage';
import { PersonalAiHubPage } from './components/pages/PersonalAiHubPage';
import { PromptHistoryPage } from './components/pages/PromptHistoryPage';
import { ImportantPromptsPage } from './components/pages/ImportantPromptsPage';
import { KnowledgeFilesPage } from './components/pages/KnowledgeFilesPage';
import { PolicyIntelligencePage } from './components/pages/PolicyIntelligencePage';
import { PolicyLibraryPage } from './components/pages/PolicyLibraryPage';
import { UsageIntelligencePage } from './components/pages/UsageIntelligencePage';
import { AgentGovernancePage } from './components/pages/AgentGovernancePage';
import { ProjectsPage } from './components/pages/ProjectsPage';
import { ActivityLogsPage } from './components/pages/ActivityLogsPage';
import { IntegrationsPage } from './components/pages/IntegrationsPage';
import { ReportsPage } from './components/pages/ReportsPage';
import { SettingsPage } from './components/pages/SettingsPage';
import { AdminConsolePage } from './components/pages/AdminConsolePage';
import { getSearchablePages, isPageAllowedForRole } from './config/navigation';
import { ExplainPolicyGuardPage } from './components/pages/ExplainPolicyGuardPage';
import { BusinessModelPage } from './components/pages/BusinessModelPage';

interface SessionContext {
  user: {
    id: number;
    uid: string;
    email: string;
    displayName: string;
    aiConsentDefault: boolean;
    storePromptContent: boolean;
    promptRetentionDays: number;
  };
  workspace: {
    id: number;
    name: string;
  };
  subscription: {
    planTier: 'starter' | 'professional' | 'business';
    billingCycle: 'monthly' | 'annual';
    monthlyAssessmentLimit: number;
    assessmentsUsed: number;
    monthlyUsageRecordLimit: number;
    usageRecordsUsed: number;
    maxProjects: number;
    status: string;
  };
  budget: {
    monthlyCapInr: number;
  };
  isAdmin?: boolean;
}

export default function App() {
  const [activePage, setActivePage] = useState<PageId>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchActiveIndex, setSearchActiveIndex] = useState(0);
  const lastFocusedBeforeSearchRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  // Real Firebase Auth & PostgreSQL session context
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');
  const [session, setSession] = useState<SessionContext | null>(null);

  const [selectedWorkspace, setSelectedWorkspace] = useState<Workspace>(WORKSPACES[0]);
  const [dateRange, setDateRange] = useState<DateRangeId>('30d');
  const [monthlyBudget, setMonthlyBudget] = useState<number>(18000);

  const [agentActivities, setAgentActivities] = useState<AgentActivity[]>(INITIAL_AGENT_ACTIVITIES);
  const [governanceRules, setGovernanceRules] = useState<GovernanceRule[]>(INITIAL_GOVERNANCE_RULES);
  const [activityLogs, setActivityLogs] = useState<ActivityLogEntry[]>(INITIAL_ACTIVITY_LOGS);
  const [integrations, setIntegrations] = useState<IntegrationItem[]>(INITIAL_INTEGRATIONS);
  const [policyHistory, setPolicyHistory] = useState<PolicyAnalysisResult[]>(() =>
    createInitialDemoPolicyHistory()
  );
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [studioPrefill, setStudioPrefill] = useState<{
    prompt: string;
    provider: ProviderId;
  } | null>(null);
  const [promptIntelPrefill, setPromptIntelPrefill] = useState<{
    prompt: string;
    action?: string;
  } | null>(null);
  const [chatResetKey, setChatResetKey] = useState(0);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [projectsList, setProjectsList] = useState<TopBarProjectOption[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<number | null>(null);
  const [managedAiSummary, setManagedAiSummary] = useState<RawManagedAiStatus | null>(null);
  const statusFetchInFlightRef = useRef<Promise<void> | null>(null);
  const lastStatusFetchMsRef = useRef(0);
  const [defaultTargetAi, setDefaultTargetAi] = useState<TargetAiProfileId>(() => {
    try {
      const saved = window.localStorage.getItem('p1_default_target_ai');
      if (
        saved === 'auto' ||
        saved === 'generic' ||
        saved === 'openai' ||
        saved === 'anthropic' ||
        saved === 'gemini' ||
        saved === 'grok'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage access errors
    }
    return 'auto';
  });

  const handleSetDefaultTargetAi = (val: TargetAiProfileId) => {
    setDefaultTargetAi(val);
    try {
      window.localStorage.setItem('p1_default_target_ai', val);
    } catch {
      // Ignore storage access errors
    }
  };

  // Privacy preference ('auto' | 'local_only'). Legacy 'ai_only' is migrated cleanly to 'auto'
  // so customers are never trapped in a hidden mode while explicit 'local_only' opt-out is preserved.
  const [processingPreference, setProcessingPreference] = useState<ProcessingPreference>(() => {
    try {
      const saved = window.localStorage.getItem('p1_processing_preference');
      const { preference, migrated } = migrateLegacyProcessingPreference(saved);
      if (migrated) {
        window.localStorage.setItem('p1_processing_preference', preference);
      }
      return preference;
    } catch {
      // Ignore storage access errors
    }
    return 'auto';
  });

  const handleSetProcessingPreference = (next: ProcessingPreference) => {
    const { preference } = migrateLegacyProcessingPreference(next);
    setProcessingPreference(preference);
    try {
      window.localStorage.setItem('p1_processing_preference', preference);
    } catch {
      // Ignore storage access errors
    }
    if (preference === 'local_only') {
      // Immediately clear active in-memory external consent when user chooses Local only
      setConsentGrant(null);
    }
  };

  // In-memory scope-bound consent grant (cleared on logout, account switch, or scope change).
  // Survives "+ New Chat" when account, provider, model, and scope have NOT changed.
  const [consentGrant, setConsentGrant] = useState<ConsentGrant | null>(null);

  const pushToast = useCallback(
    (title: string, description?: string, tone: ToastMessage['tone'] = 'info') => {
      const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-3), { id, title, description, tone }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 4500);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const refreshSession = useCallback(async () => {
    if (!auth.currentUser) {
      setSession(null);
      setAuthError('');
      return;
    }
    try {
      const res = await authFetch('/api/me');
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        const message =
          body?.error || `Could not verify your session with the server (HTTP ${res.status}).`;
        setAuthError(message);
        pushToast(
          res.status === 401 || res.status === 403
            ? 'Session verification failed'
            : 'Workspace load failed',
          message,
          'danger'
        );
        return;
      }
      const data = (await res.json()) as SessionContext;
      setSession(data);
      setAuthError('');
      if (data.budget?.monthlyCapInr) {
        setMonthlyBudget(data.budget.monthlyCapInr);
      }
      if (data.workspace?.name) {
        setSelectedWorkspace({
          id: `ws-${data.workspace.id}`,
          name: data.workspace.name,
          description: 'Private account workspace',
          role: 'Owner',
          spendMultiplier: 1,
        });
      }
    } catch {
      const message =
        'Signed in locally, but could not reach the Project 1 API. Try retrying.';
      setAuthError(message);
      pushToast('Session sync interrupted', message, 'warning');
    }
  }, [pushToast]);

  const refreshProviderStatus = useCallback(async (force = false) => {
    if (!auth.currentUser) {
      setManagedAiSummary(null);
      return;
    }
    const nowMs = Date.now();
    if (!force && nowMs - lastStatusFetchMsRef.current < 3_000) return;
    if (statusFetchInFlightRef.current) return statusFetchInFlightRef.current;

    const task = (async () => {
      try {
        lastStatusFetchMsRef.current = Date.now();
        const res = await authFetch('/api/managed-ai/status');
        if (!res.ok) return;
        const m = (await res.json()) as {
          status?: string;
          configuredModel?: string;
          resolvedModel?: string;
          resolutionSource?: 'explicit_env' | 'auto_discovered' | 'none';
          discoveryVerified?: boolean;
          inferenceVerified?: boolean;
          isGroqManagedProvider?: boolean;
          modelsDiscoveredAt?: string | null;
          multiProvider?: RawManagedAiStatus['multiProvider'];
        };
        setManagedAiSummary({
          status: m.status || 'not_configured',
          configuredModel: m.configuredModel || '',
          resolvedModel: m.resolvedModel || m.configuredModel || '',
          resolutionSource: m.resolutionSource,
          discoveryVerified: m.discoveryVerified,
          inferenceVerified: m.inferenceVerified,
          isGroqManagedProvider: m.isGroqManagedProvider,
          modelsDiscoveredAt: m.modelsDiscoveredAt ?? null,
          multiProvider: m.multiProvider,
        });
      } catch {
        // Keep last known status quietly if transient network error occurs
      } finally {
        statusFetchInFlightRef.current = null;
      }
    })();

    statusFetchInFlightRef.current = task;
    return task;
  }, []);

  const loadSidebarWorkspaceData = useCallback(async () => {
    if (!auth.currentUser) {
      setProjectsList([]);
      setActiveProjectId(null);
      setManagedAiSummary(null);
      return;
    }
    try {
      const [projRes, sumRes] = await Promise.all([
        authFetch('/api/projects'),
        authFetch('/api/hub/summary'),
      ]);
      if (projRes.ok) {
        const pData = (await projRes.json()) as { projects?: TopBarProjectOption[] };
        setProjectsList(Array.isArray(pData.projects) ? pData.projects : []);
      }
      if (sumRes.ok) {
        lastStatusFetchMsRef.current = Date.now();
        const sData = (await sumRes.json()) as {
          managedAi?: {
            status?: string;
            configuredModel?: string;
            resolvedModel?: string;
            resolutionSource?: 'explicit_env' | 'auto_discovered' | 'none';
            discoveryVerified?: boolean;
            inferenceVerified?: boolean;
            isGroqManagedProvider?: boolean;
            modelsDiscoveredAt?: string | null;
            multiProvider?: RawManagedAiStatus['multiProvider'];
          };
        };
        if (sData.managedAi) {
          setManagedAiSummary({
            status: sData.managedAi.status || 'not_configured',
            configuredModel: sData.managedAi.configuredModel || '',
            resolvedModel: sData.managedAi.resolvedModel || sData.managedAi.configuredModel || '',
            resolutionSource: sData.managedAi.resolutionSource,
            discoveryVerified: sData.managedAi.discoveryVerified,
            inferenceVerified: sData.managedAi.inferenceVerified,
            isGroqManagedProvider: sData.managedAi.isGroqManagedProvider,
            modelsDiscoveredAt: sData.managedAi.modelsDiscoveredAt ?? null,
            multiProvider: sData.managedAi.multiProvider,
          });
        }
      }
    } catch {
      // Quietly degrade when API unavailable
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (user) {
        void refreshSession();
        void loadSidebarWorkspaceData();
      } else {
        setSession(null);
        setAuthError('');
        setSelectedWorkspace(WORKSPACES[0]);
        setProjectsList([]);
        setActiveProjectId(null);
        setManagedAiSummary(null);
        setConsentGrant(null);
      }
    });
    return () => unsubscribe();
  }, [refreshSession, loadSidebarWorkspaceData]);

  // Save focus when opening search and restore focus when closing
  useEffect(() => {
    if (searchOpen) {
      if (document.activeElement instanceof HTMLElement) {
        lastFocusedBeforeSearchRef.current = document.activeElement;
      }
      setSearchActiveIndex(0);
      requestAnimationFrame(() => searchInputRef.current?.focus());
    } else if (lastFocusedBeforeSearchRef.current) {
      const target = lastFocusedBeforeSearchRef.current;
      lastFocusedBeforeSearchRef.current = null;
      requestAnimationFrame(() => target.focus());
    }
  }, [searchOpen]);

  // Global Ctrl+K / Cmd+K search shortcut
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  const handleSelectPage = (page: PageId) => {
    setActivePage(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSignOut = async () => {
    await logOut();
    setSession(null);
    setAuthError('');
    setActivePage('overview');
    pushToast('Signed out', 'Returned to Demo Environment.', 'info');
  };

  const handleSimulateAgentDecision = (id: string, decision: AgentDecision) => {
    const target = agentActivities.find((a) => a.id === id);
    if (!target) return;

    setAgentActivities((prev) =>
      prev.map((item) => (item.id === id ? { ...item, status: decision } : item))
    );

    const newLog: ActivityLogEntry = {
      id: `log-${Date.now()}`,
      timestamp: `Dec 20, 2026 · ${new Date().toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
      })}`,
      dateKey: '2026-12-20',
      provider: target.provider,
      user: target.agentName,
      project: target.project,
      activity: target.detail,
      category: 'Agent Governance',
      risk: target.risk,
      decision,
      note: `Simulated ${decision.toLowerCase()} decision updated in prototype queue.`,
    };
    setActivityLogs((prev) => [newLog, ...prev]);

    pushToast(
      `Simulated ${decision}: ${target.agentName}`,
      `${target.action} recorded in Activity Logs (demo only).`,
      decision === 'Blocked' ? 'danger' : decision === 'Review' ? 'warning' : 'success'
    );
  };

  const handleToggleRule = (ruleId: string) => {
    setGovernanceRules((prev) =>
      prev.map((r) => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r))
    );
    const rule = governanceRules.find((r) => r.id === ruleId);
    if (rule) {
      pushToast(
        `${rule.enabled ? 'Disabled' : 'Enabled'} demo rule`,
        `${rule.name} (simulated state updated).`,
        'info'
      );
    }
  };

  const handleToggleIntegration = (id: string) => {
    const target = integrations.find((i) => i.id === id);
    if (!target) return;
    const nextState = !target.connected;
    setIntegrations((prev) =>
      prev.map((item) => (item.id === id ? { ...item, connected: nextState } : item))
    );
    pushToast(
      nextState ? `${target.name} simulated connected` : `${target.name} disconnected`,
      'No real API keys or live credentials were collected.',
      nextState ? 'success' : 'info'
    );
  };

  const handleRecordAnalysis = (analysis: PolicyAnalysisResult) => {
    setPolicyHistory((prev) => [analysis, ...prev.slice(0, 14)]);
    const logEntry: ActivityLogEntry = {
      id: `log-p-${Date.now()}`,
      timestamp: `Dec 20, 2026 · ${analysis.timestamp}`,
      dateKey: '2026-12-20',
      provider: analysis.provider,
      user: 'Preview User',
      project: selectedWorkspace.name,
      activity: `Policy check: ${analysis.category}`,
      category: 'Policy Check',
      risk: analysis.riskLevel,
      decision: analysis.riskLevel === 'High' ? 'Blocked' : analysis.riskLevel === 'Medium' ? 'Review' : 'Allowed',
      note: 'Local transparent demo rule check.',
    };
    setActivityLogs((prev) => [logEntry, ...prev]);
  };

  const handleResetDemo = () => {
    setSelectedWorkspace(WORKSPACES[0]);
    setDateRange('30d');
    setMonthlyBudget(18000);
    setAgentActivities(INITIAL_AGENT_ACTIVITIES);
    setGovernanceRules(INITIAL_GOVERNANCE_RULES);
    setActivityLogs(INITIAL_ACTIVITY_LOGS);
    setIntegrations(INITIAL_INTEGRATIONS);
    setPolicyHistory(createInitialDemoPolicyHistory());
    pushToast('Demo state reset', 'Restored default illustrative datasets and rules.', 'info');
  };

  const isAuthenticated = Boolean(firebaseUser);
  const authStatus: AuthViewStatus = !authReady
    ? 'loading'
    : !firebaseUser
      ? 'signed-out'
      : authError
        ? 'error'
        : session
          ? 'authenticated'
          : 'loading';
  const connectedProvidersCount = integrations.filter(
    (i) => i.category === 'Model Provider' && i.connected
  ).length;
  const pendingReviewsCount = agentActivities.filter((a) => a.status === 'Review').length;

  const resolvedTopBarProvider = resolveProviderStatus({
    isLive: authStatus === 'authenticated' && isAuthenticated,
    managedAi: managedAiSummary,
  });

  // Schedule ONE lightweight status refresh immediately after provider cooldown expiry
  useEffect(() => {
    if (!isAuthenticated || authStatus !== 'authenticated') return;
    const nextIso = resolvedTopBarProvider.nextRefreshAtIso;
    if (!nextIso) return;
    const delayMs = Date.parse(nextIso) - Date.now() + 1_000;
    if (!Number.isFinite(delayMs) || delayMs <= 0) return;
    const timer = window.setTimeout(() => {
      void refreshProviderStatus(true);
    }, Math.min(delayMs, 15 * 60_000));
    return () => window.clearTimeout(timer);
  }, [isAuthenticated, authStatus, resolvedTopBarProvider.nextRefreshAtIso, refreshProviderStatus]);

  // Refresh status quietly when returning to the app tab if last fetch is stale (>15s)
  useEffect(() => {
    if (!isAuthenticated || authStatus !== 'authenticated') return;
    const onFocusOrVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastStatusFetchMsRef.current > 15_000) {
        void refreshProviderStatus(false);
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [isAuthenticated, authStatus, refreshProviderStatus]);

  const currentConsentScope: ConsentScopeKey | null = useMemo(() => {
    if (!firebaseUser?.uid || authStatus !== 'authenticated' || !resolvedTopBarProvider.canCallExternal) {
      return null;
    }
    const providers = resolvedTopBarProvider.authorizedProviders;
    return {
      accountId: firebaseUser.uid,
      provider: providers.length > 0 ? providers.join('+') : 'none',
      model: resolvedTopBarProvider.resolvedModel || 'auto',
      dataScope: EXTERNAL_REFINEMENT_SCOPE,
      authorizedProviders: providers,
    };
  }, [
    firebaseUser?.uid,
    authStatus,
    resolvedTopBarProvider.canCallExternal,
    resolvedTopBarProvider.resolvedModel,
    resolvedTopBarProvider.authorizedProviders,
  ]);

  // Automatically clear stale consent if account, provider, model, or data scope changes
  useEffect(() => {
    if (consentGrant && !isConsentGrantValid(consentGrant, currentConsentScope)) {
      setConsentGrant(null);
    }
  }, [consentGrant, currentConsentScope]);

  const handleGrantConsent = useCallback(() => {
    if (!currentConsentScope) return;
    setConsentGrant({
      ...currentConsentScope,
      grantedAtIso: new Date().toISOString(),
    });
  }, [currentConsentScope]);

  const handleRevokeConsent = useCallback(() => {
    setConsentGrant(null);
  }, []);

  const isVerifiedAdmin = isAuthenticated && Boolean(session?.isAdmin);
  const canViewActivePage = isPageAllowedForRole(activePage, isVerifiedAdmin);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matchedPages = getSearchablePages(isVerifiedAdmin).filter(
      (p) =>
        !q ||
        p.label.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
    );
    const matchedLogs =
      q && isVerifiedAdmin
        ? activityLogs
            .filter(
              (l) =>
                l.activity.toLowerCase().includes(q) ||
                l.user.toLowerCase().includes(q) ||
                l.project.toLowerCase().includes(q)
            )
            .slice(0, 4)
        : [];
    return { matchedPages, matchedLogs };
  }, [searchQuery, activityLogs, isVerifiedAdmin]);

  return (
    <div className="min-h-screen flex bg-[#101217] text-[#E8ECF3]">
      <Sidebar
        activePage={activePage}
        onSelectPage={handleSelectPage}
        onNewChat={() => {
          setChatResetKey((k) => k + 1);
          handleSelectPage('overview');
        }}
        onOpenQuickSearch={() => setSearchOpen(true)}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        pendingReviews={isAuthenticated ? 0 : pendingReviewsCount}
        authStatus={authStatus}
        isAdmin={isVerifiedAdmin}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          activePage={activePage}
          onSelectPage={handleSelectPage}
          projects={projectsList}
          activeProjectId={activeProjectId}
          onSelectProject={setActiveProjectId}
          activeProviderLabel={
            resolvedTopBarProvider.canCallExternal && resolvedTopBarProvider.activeProviderLabel
              ? resolvedTopBarProvider.state === 'Provider available'
                ? resolvedTopBarProvider.activeProviderLabel
                : `${resolvedTopBarProvider.activeProviderLabel} (unverified)`
              : resolvedTopBarProvider.state
          }
          activeProviderState={resolvedTopBarProvider.state}
          activeProviderDetail={resolvedTopBarProvider.detail}
          authorizedProviders={resolvedTopBarProvider.authorizedProviders}
          applicationLimits={managedAiSummary?.multiProvider?.applicationLimits ?? null}
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenSearch={() => setSearchOpen(true)}
          authStatus={authStatus}
          authError={authError}
          isAuthenticated={isAuthenticated}
          userEmail={session?.user.email || firebaseUser?.email || ''}
          userName={session?.user.displayName || firebaseUser?.displayName || ''}
          userPhotoUrl={firebaseUser?.photoURL || ''}
          planTier={session?.subscription.planTier}
          onOpenAuth={() => setAuthModalOpen(true)}
          onRetryAuth={() => void refreshSession()}
          onSignOut={() => void handleSignOut()}
        />

        <main className="flex-1 w-full min-w-0 px-4 sm:px-5 lg:px-8 py-4 sm:py-6">
          {!canViewActivePage ? (
            <div className="max-w-xl mx-auto mt-12 rounded-xl border border-red-500/40 bg-red-950/20 p-6 text-center space-y-3">
              <h1 className="text-[18px] font-semibold text-red-200">Access restricted</h1>
              <p className="text-[14px] text-red-100/90">
                Verified administrator access is required to view this section.
              </p>
              <button
                type="button"
                onClick={() => handleSelectPage('overview')}
                className="inline-flex items-center justify-center h-9 px-4 rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#282D38] text-[13.5px] font-medium text-[#E8ECF3]"
              >
                Back to workspace
              </button>
            </div>
          ) : (
            <>
              {activePage === 'overview' && (
                <HomePage
                  authStatus={authStatus}
                  authError={authError}
                  isAuthenticated={isAuthenticated}
                  activeProject={projectsList.find((p) => p.id === activeProjectId) ?? null}
                  managedAi={managedAiSummary}
                  defaultTargetAi={defaultTargetAi}
                  processingPreference={processingPreference}
                  onChangeProcessingPreference={handleSetProcessingPreference}
                  consentGrant={consentGrant}
                  currentConsentScope={currentConsentScope}
                  onGrantConsent={handleGrantConsent}
                  onRevokeConsent={handleRevokeConsent}
                  chatResetKey={chatResetKey}
                  onRefreshWorkspaceData={() => void refreshProviderStatus(true)}
                  onOpenAuth={() => setAuthModalOpen(true)}
                  onRetryAuth={() => void refreshSession()}
                  onNavigate={handleSelectPage}
                  onLaunchPromptIntelligence={(prompt, action) => {
                    if (isVerifiedAdmin) {
                      if (prompt) {
                        setPromptIntelPrefill({ prompt, action });
                      }
                      handleSelectPage('prompt-intelligence');
                    } else {
                      handleSelectPage('overview');
                    }
                  }}
                  onSendToPolicyIntelligence={(prompt, provider) => {
                    setStudioPrefill({ prompt, provider });
                    handleSelectPage('policy');
                  }}
                  onNotify={pushToast}
                />
              )}

              {activePage === 'prompt-intelligence' && (
                <PersonalAiHubPage
                  authStatus={authStatus}
                  authError={authError}
                  isAuthenticated={isAuthenticated}
                  userName={session?.user.displayName || firebaseUser?.displayName || ''}
                  userEmail={session?.user.email || firebaseUser?.email || ''}
                  initialPrompt={promptIntelPrefill?.prompt}
                  initialAction={promptIntelPrefill?.action}
                  onClearInitialPrompt={() => setPromptIntelPrefill(null)}
                  onOpenAuth={() => setAuthModalOpen(true)}
                  onRetryAuth={() => void refreshSession()}
                  onNavigate={handleSelectPage}
                  onSendToPolicyIntelligence={(prompt, provider) => {
                    setStudioPrefill({ prompt, provider });
                    handleSelectPage('policy');
                  }}
                  onNotify={pushToast}
                />
              )}

              {activePage === 'prompt-history' && (
                <PromptHistoryPage
                  authStatus={authStatus}
                  isAuthenticated={isAuthenticated}
                  onOpenAuth={() => setAuthModalOpen(true)}
                  onNavigate={handleSelectPage}
                  onOpenInPromptIntelligence={(prompt) => {
                    if (isVerifiedAdmin) {
                      setPromptIntelPrefill({ prompt, action: 'improve' });
                      handleSelectPage('prompt-intelligence');
                    } else {
                      handleSelectPage('overview');
                    }
                  }}
                  onNotify={pushToast}
                />
              )}

              {activePage === 'important-prompts' && (
                <ImportantPromptsPage onNavigate={handleSelectPage} />
              )}

              {activePage === 'knowledge' && (
                <KnowledgeFilesPage onNavigate={handleSelectPage} />
              )}

              {activePage === 'analytics' && (
                <OverviewPage
                  dateRange={dateRange}
                  onChangeDateRange={setDateRange}
                  workspace={selectedWorkspace}
                  connectedProvidersCount={connectedProvidersCount}
                  monthlyBudget={monthlyBudget}
                  alerts={RECENT_POLICY_ALERTS}
                  agentActivities={agentActivities}
                  onNavigate={handleSelectPage}
                  authStatus={authStatus}
                  authError={authError}
                  isAuthenticated={isAuthenticated}
                  onOpenAuth={() => setAuthModalOpen(true)}
                  onRetryAuth={() => void refreshSession()}
                />
              )}

              {activePage === 'policy' && (
                <PolicyIntelligencePage
                  history={policyHistory}
                  onRecordAnalysis={handleRecordAnalysis}
                  onNavigateHome={() => handleSelectPage('overview')}
                  onNavigateLibrary={() => handleSelectPage('library')}
                  isAuthenticated={isAuthenticated}
                  aiConsentDefault={session?.user.aiConsentDefault ?? false}
                  assessmentsUsed={session?.subscription.assessmentsUsed}
                  monthlyAssessmentLimit={session?.subscription.monthlyAssessmentLimit}
                  planTier={session?.subscription.planTier}
                  onOpenAuth={() => setAuthModalOpen(true)}
                  onRefreshSession={() => void refreshSession()}
                  prefillPrompt={studioPrefill?.prompt}
                  prefillProvider={studioPrefill?.provider}
                  onClearPrefill={() => setStudioPrefill(null)}
                  onNotify={pushToast}
                />
              )}

              {activePage === 'library' && <PolicyLibraryPage />}

              {activePage === 'usage' && (
                <UsageIntelligencePage
                  workspace={selectedWorkspace}
                  monthlyBudget={monthlyBudget}
                  onChangeBudget={setMonthlyBudget}
                  applicationLimits={managedAiSummary?.multiProvider?.applicationLimits ?? null}
                  authorizedProviders={resolvedTopBarProvider.authorizedProviders}
                  isAuthenticated={isAuthenticated}
                  onOpenAuth={() => setAuthModalOpen(true)}
                  onRefreshSession={() => void refreshSession()}
                  onNotify={pushToast}
                />
              )}

              {activePage === 'agents' && (
                <AgentGovernancePage
                  activities={agentActivities}
                  rules={governanceRules}
                  onSimulateDecision={handleSimulateAgentDecision}
                  onToggleRule={handleToggleRule}
                  isAuthenticated={isAuthenticated}
                  onOpenAuth={() => setAuthModalOpen(true)}
                  onNotify={pushToast}
                />
              )}

              {activePage === 'projects' && (
                <ProjectsPage
                  isAuthenticated={isAuthenticated}
                  maxProjects={session?.subscription.maxProjects ?? 3}
                  onOpenAuth={() => setAuthModalOpen(true)}
                  onNotify={pushToast}
                />
              )}

              {activePage === 'logs' && (
                <ActivityLogsPage
                  logs={activityLogs}
                  isAuthenticated={isAuthenticated}
                  onOpenAuth={() => setAuthModalOpen(true)}
                  onNotify={pushToast}
                />
              )}

              {activePage === 'integrations' && (
                <IntegrationsPage
                  integrations={integrations}
                  onToggleIntegration={handleToggleIntegration}
                />
              )}

              {activePage === 'reports' && (
                <ReportsPage
                  workspace={selectedWorkspace}
                  agentActivities={agentActivities}
                  policyHistory={policyHistory}
                  isAuthenticated={isAuthenticated}
                  onNotify={pushToast}
                />
              )}

              {activePage === 'settings' && (
                <SettingsPage
                  workspace={selectedWorkspace}
                  defaultTargetAi={defaultTargetAi}
                  onChangeDefaultTargetAi={handleSetDefaultTargetAi}
                  processingPreference={processingPreference}
                  onChangeProcessingPreference={handleSetProcessingPreference}
                  applicationLimits={managedAiSummary?.multiProvider?.applicationLimits ?? null}
                  onResetDemo={handleResetDemo}
                  isAuthenticated={isAuthenticated}
                  displayName={session?.user.displayName ?? ''}
                  userEmail={session?.user.email || firebaseUser?.email || ''}
                  aiConsentDefault={session?.user.aiConsentDefault ?? false}
                  storePromptContent={session?.user.storePromptContent ?? false}
                  promptRetentionDays={session?.user.promptRetentionDays ?? 30}
                  subscription={session?.subscription ?? null}
                  onOpenAuth={() => setAuthModalOpen(true)}
                  onRefreshSession={() => void refreshSession()}
                  onDataDeleted={() => {
                    void refreshSession();
                    handleSelectPage('overview');
                  }}
                  onNotify={pushToast}
                />
              )}

              {activePage === 'admin' && (
                <AdminConsolePage
                  isAuthenticated={isAuthenticated}
                  subscription={session?.subscription ?? null}
                  onRefreshSession={() => void refreshSession()}
                  onNavigate={handleSelectPage}
                  onNotify={pushToast}
                />
              )}

              {activePage === 'explain' && <ExplainPolicyGuardPage />}

              {activePage === 'business' && (
                <div className="w-full max-w-[1600px] mx-auto">
                  <BusinessModelPage />
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Authentication Modal */}
      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={(msg) => {
          pushToast('Authenticated', msg, 'success');
          void refreshSession();
        }}
      />

      {/* Global Search Modal */}
      {searchOpen && (() => {
        const flatResults = [
          ...searchResults.matchedPages.map((p) => ({
            key: `page-${p.id}`,
            onSelect: () => {
              handleSelectPage(p.id);
              setSearchOpen(false);
              setSearchQuery('');
            },
          })),
          ...searchResults.matchedLogs.map((log) => ({
            key: `log-${log.id}`,
            onSelect: () => {
              handleSelectPage('logs');
              setSearchOpen(false);
              setSearchQuery('');
            },
          })),
        ];
        const safeActive = flatResults.length > 0 ? Math.min(searchActiveIndex, flatResults.length - 1) : -1;

        return (
          <div
            className="fixed inset-0 z-50 flex items-start justify-center pt-20 p-4 bg-black/70 backdrop-blur-xs"
            onClick={() => setSearchOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Quick search"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSearchOpen(false);
                } else if (e.key === 'ArrowDown' && flatResults.length > 0) {
                  e.preventDefault();
                  setSearchActiveIndex((prev) => (prev + 1) % flatResults.length);
                } else if (e.key === 'ArrowUp' && flatResults.length > 0) {
                  e.preventDefault();
                  setSearchActiveIndex((prev) => (prev - 1 + flatResults.length) % flatResults.length);
                } else if (e.key === 'Enter' && safeActive >= 0) {
                  e.preventDefault();
                  flatResults[safeActive].onSelect();
                }
              }}
              className="w-full max-w-xl rounded-xl border border-[#353B46] bg-[#20242D] shadow-2xl shadow-black/60 overflow-hidden"
            >
              <div className="flex items-center gap-3 px-4 py-3 border-b border-[#2E3440]">
                <Search className="h-4 w-4 text-[#8690A2] shrink-0" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  id="global-quick-search-input"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setSearchActiveIndex(0);
                  }}
                  aria-label="Search workspace pages and tools"
                  placeholder="Search workspace pages and tools..."
                  className="flex-1 bg-transparent text-[14px] text-[#E8ECF3] placeholder:text-[#8690A2] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setSearchOpen(false)}
                  className="text-[#A9B1C0] hover:text-[#E8ECF3] p-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED]"
                  aria-label="Close search"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="max-h-96 overflow-y-auto p-2 space-y-3" role="listbox" aria-label="Search results">
                <div>
                  <p className="px-2.5 py-1 text-[12px] font-medium text-[#8690A2]">Pages</p>
                  {searchResults.matchedPages.length === 0 ? (
                    <p className="px-2.5 py-2 text-[13px] text-[#A9B1C0]">No matching pages.</p>
                  ) : (
                    searchResults.matchedPages.map((p, idx) => (
                      <button
                        key={p.id}
                        type="button"
                        role="option"
                        aria-selected={safeActive === idx}
                        onMouseEnter={() => setSearchActiveIndex(idx)}
                        onClick={() => {
                          handleSelectPage(p.id);
                          setSearchOpen(false);
                          setSearchQuery('');
                        }}
                        className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-left transition-colors ${
                          safeActive === idx ? 'bg-[#282D38]' : 'hover:bg-[#282D38]'
                        }`}
                      >
                        <div>
                          <p className="text-[14px] font-medium text-[#E8ECF3]">{p.label}</p>
                          <p className="text-[12.5px] text-[#A9B1C0]">{p.description}</p>
                        </div>
                        <ArrowRight className="h-3.5 w-3.5 text-[#8690A2] shrink-0" aria-hidden="true" />
                      </button>
                    ))
                  )}
                </div>

                {searchResults.matchedLogs.length > 0 && (
                  <div className="pt-2 border-t border-[#2E3440]">
                    <p className="px-2.5 py-1 text-[12px] font-medium text-[#8690A2]">
                      Matching activity logs
                    </p>
                    {searchResults.matchedLogs.map((log, logIdx) => {
                      const flatIdx = searchResults.matchedPages.length + logIdx;
                      return (
                        <button
                          key={log.id}
                          type="button"
                          role="option"
                          aria-selected={safeActive === flatIdx}
                          onMouseEnter={() => setSearchActiveIndex(flatIdx)}
                          onClick={() => {
                            handleSelectPage('logs');
                            setSearchOpen(false);
                            setSearchQuery('');
                          }}
                          className={`w-full px-3 py-2 rounded-lg text-left transition-colors ${
                            safeActive === flatIdx ? 'bg-[#282D38]' : 'hover:bg-[#282D38]'
                          }`}
                        >
                          <p className="text-[13px] font-medium text-[#E8ECF3] truncate">{log.activity}</p>
                          <p className="text-[12px] text-[#8690A2] mt-0.5">
                            {log.user} · {log.project} · {log.risk} risk
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

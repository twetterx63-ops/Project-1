import { useState, useEffect, useCallback, useMemo } from 'react';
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
import { TopBar } from './components/layout/TopBar';
import { AuthModal } from './components/auth/AuthModal';
import { ToastStack } from './components/ui/Toast';
import { AuthViewStatus } from './components/ui/FeatureStatus';
import { OverviewPage } from './components/pages/OverviewPage';
import { PersonalAiHubPage } from './components/pages/PersonalAiHubPage';
import { PolicyIntelligencePage } from './components/pages/PolicyIntelligencePage';
import { PolicyLibraryPage } from './components/pages/PolicyLibraryPage';
import { UsageIntelligencePage } from './components/pages/UsageIntelligencePage';
import { AgentGovernancePage } from './components/pages/AgentGovernancePage';
import { ProjectsPage } from './components/pages/ProjectsPage';
import { ActivityLogsPage } from './components/pages/ActivityLogsPage';
import { IntegrationsPage } from './components/pages/IntegrationsPage';
import { ReportsPage } from './components/pages/ReportsPage';
import { SettingsPage } from './components/pages/SettingsPage';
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
}

const QUICK_PAGES: { id: PageId; label: string; description: string }[] = [
  { id: 'overview', label: 'Personal AI Hub', description: 'BYOK Prompt Engineering Studio, defaults & recent history' },
  { id: 'policy', label: 'Policy Intelligence', description: 'Deterministic rules + consent-gated Gemini review' },
  { id: 'analytics', label: 'Governance Analytics', description: 'KPI summary, expenditure & workspace checklist' },
  { id: 'library', label: 'Policy Library', description: 'Verified official provider policy portals' },
  { id: 'usage', label: 'AI Usage Intelligence', description: 'CSV import, manual records, pricing & budgets' },
  { id: 'agents', label: 'Agent Governance', description: 'Workspace rules & simulated approval queue' },
  { id: 'projects', label: 'Projects', description: 'Manage projects & budget attribution' },
  { id: 'logs', label: 'Activity Logs', description: 'Persistent audit trail & CSV export' },
  { id: 'integrations', label: 'Integrations', description: 'Simulated provider & agent connections' },
  { id: 'reports', label: 'Reports', description: 'Downloadable workspace CSV reports' },
  { id: 'settings', label: 'Settings', description: 'Privacy, retention, plan quotas & data deletion' },
  { id: 'explain', label: 'Explain PolicyGuard', description: 'Parent-friendly Tamil & English slideshow' },
  { id: 'business', label: 'Business Model', description: 'Proposed plans & revenue calculator' },
];

export default function App() {
  const [activePage, setActivePage] = useState<PageId>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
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
          description: 'Private PostgreSQL workspace',
          role: 'Owner',
          spendMultiplier: 1,
        });
      }
    } catch {
      const message =
        'Signed in locally, but could not reach the PolicyGuard API. Try retrying.';
      setAuthError(message);
      pushToast('Session sync interrupted', message, 'warning');
    }
  }, [pushToast]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (user) {
        void refreshSession();
      } else {
        setSession(null);
        setAuthError('');
        setSelectedWorkspace(WORKSPACES[0]);
      }
    });
    return () => unsubscribe();
  }, [refreshSession]);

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

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matchedPages = QUICK_PAGES.filter(
      (p) =>
        !q ||
        p.label.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
    );
    const matchedLogs = q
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
  }, [searchQuery, activityLogs]);

  return (
    <div className="min-h-screen flex bg-[#060B16] text-slate-100">
      <Sidebar
        activePage={activePage}
        onSelectPage={handleSelectPage}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        pendingReviews={isAuthenticated ? 0 : pendingReviewsCount}
        authStatus={authStatus}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          activePage={activePage}
          onSelectPage={handleSelectPage}
          workspaces={isAuthenticated ? [selectedWorkspace] : WORKSPACES}
          selectedWorkspace={selectedWorkspace}
          onSelectWorkspace={(ws) => {
            setSelectedWorkspace(ws);
            pushToast(`Switched workspace to ${ws.name}`, ws.description, 'info');
          }}
          alerts={RECENT_POLICY_ALERTS}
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

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 max-w-[1480px] w-full mx-auto">
          {activePage === 'overview' && (
            <PersonalAiHubPage
              authStatus={authStatus}
              authError={authError}
              isAuthenticated={isAuthenticated}
              userName={session?.user.displayName || firebaseUser?.displayName || ''}
              userEmail={session?.user.email || firebaseUser?.email || ''}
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
              monthlyBudget={monthlyBudget}
              onChangeBudget={setMonthlyBudget}
              onResetDemo={handleResetDemo}
              isAuthenticated={isAuthenticated}
              displayName={session?.user.displayName ?? ''}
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

          {activePage === 'explain' && <ExplainPolicyGuardPage />}

          {activePage === 'business' && <BusinessModelPage />}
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
      {searchOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center pt-20 p-4 bg-black/70 backdrop-blur-xs"
          onClick={() => setSearchOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Quick search"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-xl border border-[#243452] bg-[#0B1222] shadow-2xl shadow-black/60 overflow-hidden"
          >
            <div className="flex items-center gap-3 px-4 py-3 border-b border-[#17233A]">
              <Search className="h-4 w-4 text-slate-400 shrink-0" />
              <input
                type="text"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search pages, agents, projects, or logs..."
                className="flex-1 bg-transparent text-sm text-white placeholder:text-slate-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                className="text-slate-400 hover:text-white p-1"
                aria-label="Close search"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-96 overflow-y-auto p-2 space-y-3">
              <div>
                <p className="px-2.5 py-1 text-[11px] font-medium text-slate-500">Pages</p>
                {searchResults.matchedPages.length === 0 ? (
                  <p className="px-2.5 py-2 text-xs text-slate-400">No matching pages.</p>
                ) : (
                  searchResults.matchedPages.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        handleSelectPage(p.id);
                        setSearchOpen(false);
                        setSearchQuery('');
                      }}
                      className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-left hover:bg-[#10192D] transition-colors"
                    >
                      <div>
                        <p className="text-sm font-medium text-white">{p.label}</p>
                        <p className="text-xs text-slate-400">{p.description}</p>
                      </div>
                      <ArrowRight className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                    </button>
                  ))
                )}
              </div>

              {searchResults.matchedLogs.length > 0 && (
                <div className="pt-2 border-t border-[#17233A]">
                  <p className="px-2.5 py-1 text-[11px] font-medium text-slate-500">
                    Matching activity logs
                  </p>
                  {searchResults.matchedLogs.map((log) => (
                    <button
                      key={log.id}
                      type="button"
                      onClick={() => {
                        handleSelectPage('logs');
                        setSearchOpen(false);
                        setSearchQuery('');
                      }}
                      className="w-full px-3 py-2 rounded-lg text-left hover:bg-[#10192D] transition-colors"
                    >
                      <p className="text-xs font-medium text-slate-200 truncate">{log.activity}</p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {log.user} · {log.project} · {log.risk} risk
                      </p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

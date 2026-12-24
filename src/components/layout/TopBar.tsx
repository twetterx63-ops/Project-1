import { useState, useRef, useEffect } from 'react';
import {
  Search,
  Bell,
  HelpCircle,
  ChevronDown,
  Menu,
  Check,
  X,
  ArrowRight,
  Info,
  LogIn,
  LogOut,
  Loader2,
  AlertCircle,
  ShieldCheck,
  Eye,
} from 'lucide-react';
import { PageId, PolicyAlert, Workspace } from '../../types';
import { RiskIndicator } from '../ui/RiskIndicator';
import { AuthViewStatus } from '../ui/FeatureStatus';

const PAGE_LABELS: Record<PageId, string> = {
  overview: 'Personal AI Hub',
  policy: 'Policy Intelligence',
  analytics: 'Governance Analytics',
  library: 'Policy Library',
  usage: 'AI Usage Intelligence',
  agents: 'Agent Governance',
  projects: 'Projects',
  logs: 'Activity Logs',
  integrations: 'Integrations',
  reports: 'Reports',
  settings: 'Settings',
  explain: 'Explain PolicyGuard',
  business: 'Business Model',
};

interface TopBarProps {
  activePage: PageId;
  onSelectPage: (page: PageId) => void;
  workspaces: Workspace[];
  selectedWorkspace: Workspace;
  onSelectWorkspace: (ws: Workspace) => void;
  alerts: PolicyAlert[];
  onOpenMobileMenu: () => void;
  onOpenSearch: () => void;
  authStatus: AuthViewStatus;
  authError?: string;
  isAuthenticated: boolean;
  userEmail?: string;
  userName?: string;
  userPhotoUrl?: string;
  planTier?: string;
  onOpenAuth: () => void;
  onRetryAuth?: () => void;
  onSignOut: () => void;
}

function getInitials(name?: string, email?: string): string {
  const source = (name || email || '').trim();
  if (!source) return 'U';
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function TopBar({
  activePage,
  onSelectPage,
  workspaces,
  selectedWorkspace,
  onSelectWorkspace,
  alerts,
  onOpenMobileMenu,
  onOpenSearch,
  authStatus,
  authError,
  isAuthenticated,
  userEmail,
  userName,
  userPhotoUrl,
  planTier,
  onOpenAuth,
  onRetryAuth,
  onSignOut,
}: TopBarProps) {
  const [wsOpen, setWsOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [readIds, setReadIds] = useState<string[]>([]);
  const [photoFailed, setPhotoFailed] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPhotoFailed(false);
  }, [userPhotoUrl]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setWsOpen(false);
        setNotifOpen(false);
        setProfileOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWsOpen(false);
        setNotifOpen(false);
        setProfileOpen(false);
        setHelpOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const isLive = isAuthenticated && authStatus === 'authenticated';
  const showAlerts = !isLive;
  const unreadCount = showAlerts ? alerts.filter((a) => !readIds.includes(a.id)).length : 0;

  const resolvedDisplayName =
    (userName && userName.trim()) ||
    (userEmail ? userEmail.split('@')[0] : '') ||
    'Signed-in user';

  const initials = getInitials(userName, userEmail);

  const markAllRead = () => {
    setReadIds(alerts.map((a) => a.id));
  };

  return (
    <>
      <header
        ref={containerRef}
        className="sticky top-0 z-30 h-16 border-b border-[#17233A] bg-[#060B16]/95 backdrop-blur-sm px-4 sm:px-6 flex items-center justify-between gap-4"
      >
        {/* Left zone: Mobile menu + Workspace selector + Breadcrumb */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className="lg:hidden rounded-lg p-2 text-slate-300 hover:bg-[#10192D] hover:text-white transition-colors"
            aria-label="Open navigation menu"
          >
            <Menu className="h-5 w-5" />
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setWsOpen((v) => !v);
                setNotifOpen(false);
                setProfileOpen(false);
              }}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-[#1C2942] bg-[#0B1222] hover:bg-[#10192D] text-sm font-medium text-white transition-colors whitespace-nowrap"
              aria-expanded={wsOpen}
              aria-haspopup="listbox"
              aria-label={`Active workspace: ${selectedWorkspace.name}`}
            >
              <span className="max-w-[130px] sm:max-w-[190px] truncate">
                {selectedWorkspace.name}
              </span>
              <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
            </button>

            {wsOpen && (
              <div
                role="listbox"
                aria-label="Select workspace"
                className="absolute left-0 mt-2 w-72 rounded-xl border border-[#1F2F4A] bg-[#0B1222] shadow-xl shadow-black/50 p-1.5 z-50"
              >
                <p className="px-2.5 py-1.5 text-[11px] font-medium text-slate-400">
                  {isLive ? 'Live workspace (PostgreSQL)' : 'Demo preview workspaces'}
                </p>
                {workspaces.map((ws) => {
                  const selected = ws.id === selectedWorkspace.id;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSelectWorkspace(ws);
                        setWsOpen(false);
                      }}
                      className={`w-full flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors ${
                        selected ? 'bg-[#13203A] text-white' : 'text-slate-300 hover:bg-[#10192D]'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{ws.name}</p>
                        <p className="text-xs text-slate-400 truncate mt-0.5">{ws.description}</p>
                      </div>
                      {selected && (
                        <Check className="h-4 w-4 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <span className="hidden sm:inline text-slate-600" aria-hidden="true">
            /
          </span>
          <span className="hidden sm:inline text-sm font-medium text-slate-300 truncate whitespace-nowrap">
            {PAGE_LABELS[activePage]}
          </span>
        </div>

        {/* Right zone: Search, Environment indicator, Notifications (demo only), Help, Auth/Profile */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Environment indicator (desktop) */}
          <div className="hidden md:flex items-center pr-2 mr-1 border-r border-[#17233A]">
            {authStatus === 'loading' && (
              <span className="inline-flex items-center gap-1.5 text-xs text-slate-400 whitespace-nowrap">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
                <span>Checking session</span>
              </span>
            )}
            {authStatus === 'authenticated' && (
              <span
                className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 whitespace-nowrap"
                title="Authenticated with Firebase and backed by PostgreSQL"
              >
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Live</span>
              </span>
            )}
            {authStatus === 'error' && (
              <button
                type="button"
                onClick={onRetryAuth}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400 hover:text-red-300 whitespace-nowrap"
                title={authError || 'Authentication verification failed. Click to retry.'}
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Auth Error</span>
              </button>
            )}
            {authStatus === 'signed-out' && (
              <span
                className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400 whitespace-nowrap"
                title="Showing local sample data. Sign in for your private Live Workspace."
              >
                <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Demo</span>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onOpenSearch}
            className="flex items-center gap-2 h-9 px-2.5 sm:px-3 rounded-lg border border-[#1C2942] bg-[#0B1222] hover:bg-[#10192D] text-slate-400 hover:text-slate-200 transition-colors text-xs whitespace-nowrap"
            aria-label="Search PolicyGuard (Ctrl+K)"
          >
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden lg:inline">Search...</span>
            <kbd className="hidden xl:inline font-mono text-[10px] text-slate-500 pl-2">Ctrl K</kbd>
          </button>

          {/* Notification bell */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setNotifOpen((v) => !v);
                setWsOpen(false);
                setProfileOpen(false);
              }}
              className="relative h-9 w-9 flex items-center justify-center rounded-lg text-slate-400 hover:bg-[#10192D] hover:text-white transition-colors"
              aria-label={
                showAlerts
                  ? `Demo notifications (${unreadCount} unread)`
                  : 'Notifications (no live alerts)'
              }
              aria-expanded={notifOpen}
            >
              <Bell className="h-4 w-4" aria-hidden="true" />
              {unreadCount > 0 && (
                <span
                  className="absolute top-2 right-2 h-1.5 w-1.5 rounded-full bg-amber-400"
                  aria-hidden="true"
                />
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-xl border border-[#1F2F4A] bg-[#0B1222] shadow-xl shadow-black/50 overflow-hidden z-50">
                <div className="flex items-center justify-between px-4 py-3 border-b border-[#17233A]">
                  <p className="text-sm font-semibold text-white">
                    {isLive ? 'Workspace Notifications' : 'Sample Alerts (Demo Only)'}
                  </p>
                  {showAlerts && unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={markAllRead}
                      className="text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors"
                    >
                      Mark all read
                    </button>
                  )}
                </div>

                {isLive ? (
                  <div className="px-4 py-6 text-center">
                    <p className="text-xs text-slate-300 font-medium">
                      No real-time alerts configured yet
                    </p>
                    <p className="text-[11.5px] text-slate-500 mt-1 leading-relaxed">
                      Review persisted policy assessments and simulated governance events in Activity Logs.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-[#17233A] max-h-80 overflow-y-auto">
                    {alerts.map((alert) => {
                      const isRead = readIds.includes(alert.id);
                      return (
                        <button
                          key={alert.id}
                          type="button"
                          onClick={() => {
                            if (!isRead) setReadIds((prev) => [...prev, alert.id]);
                            setNotifOpen(false);
                            onSelectPage('logs');
                          }}
                          className={`w-full text-left px-4 py-3 hover:bg-[#10192D] transition-colors ${
                            isRead ? 'opacity-65' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <RiskIndicator level={alert.risk} />
                            <span className="text-[11px] font-mono tabular-nums text-slate-500">
                              {alert.timestamp}
                            </span>
                          </div>
                          <p className="text-[13px] font-medium text-slate-100 mt-1 leading-snug">
                            {alert.title}
                          </p>
                          <p className="text-xs text-slate-400 mt-0.5 line-clamp-2">
                            {alert.project} · {alert.category}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setNotifOpen(false);
                    onSelectPage('logs');
                  }}
                  className="w-full flex items-center justify-center gap-1.5 py-2.5 border-t border-[#17233A] text-xs font-medium text-blue-400 hover:bg-[#10192D] transition-colors"
                >
                  <span>View activity logs</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>

          {/* Help button */}
          <button
            type="button"
            onClick={() => setHelpOpen(true)}
            className="h-9 w-9 flex items-center justify-center rounded-lg text-slate-400 hover:bg-[#10192D] hover:text-white transition-colors"
            aria-label="Help and platform information"
          >
            <HelpCircle className="h-4 w-4" aria-hidden="true" />
          </button>

          {/* Auth / Profile zone */}
          {authStatus === 'loading' ? (
            <div
              className="h-9 w-20 rounded-lg bg-[#10192D] animate-pulse"
              aria-label="Loading account state"
            />
          ) : isAuthenticated ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((v) => !v);
                  setWsOpen(false);
                  setNotifOpen(false);
                }}
                className="flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-lg border border-[#1C2942] bg-[#0B1222] hover:bg-[#10192D] transition-colors"
                aria-label={`Account menu for ${resolvedDisplayName}`}
                aria-expanded={profileOpen}
              >
                {userPhotoUrl && !photoFailed ? (
                  <img
                    src={userPhotoUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => setPhotoFailed(true)}
                    className="h-6 w-6 rounded-full object-cover border border-[#243452]"
                  />
                ) : (
                  <span className="h-6 w-6 rounded-full bg-blue-600/25 border border-blue-500/40 text-[10.5px] font-semibold text-blue-200 flex items-center justify-center shrink-0">
                    {initials}
                  </span>
                )}
                <span className="hidden xl:inline text-xs font-medium text-slate-100 max-w-[140px] truncate whitespace-nowrap">
                  {resolvedDisplayName}
                </span>
                <ChevronDown className="h-3 w-3 text-slate-400 shrink-0" aria-hidden="true" />
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-64 rounded-xl border border-[#1F2F4A] bg-[#0B1222] shadow-xl shadow-black/50 p-1.5 z-50">
                  <div className="px-3 py-2.5 border-b border-[#17233A] mb-1">
                    <p className="text-sm font-medium text-white truncate">{resolvedDisplayName}</p>
                    {userEmail && (
                      <p className="text-xs text-slate-400 truncate mt-0.5">{userEmail}</p>
                    )}
                    <p className="text-[11px] mt-1.5 text-slate-500">
                      {authStatus === 'authenticated'
                        ? `Live Workspace${planTier ? ` · ${planTier.charAt(0).toUpperCase() + planTier.slice(1)} plan` : ''}`
                        : 'Session verification issue'}
                    </p>
                  </div>

                  {authStatus === 'error' && onRetryAuth && (
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        onRetryAuth();
                      }}
                      className="w-full flex items-center gap-2 text-left px-3 py-2 rounded-lg text-xs font-medium text-amber-300 hover:bg-[#10192D] transition-colors"
                    >
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Retry workspace verification</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onSelectPage('settings');
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-slate-300 hover:bg-[#10192D] hover:text-white transition-colors"
                  >
                    Workspace settings
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onSelectPage('explain');
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-slate-300 hover:bg-[#10192D] hover:text-white transition-colors"
                  >
                    Explain PolicyGuard
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onSelectPage('business');
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-slate-300 hover:bg-[#10192D] hover:text-white transition-colors"
                  >
                    Business model
                  </button>
                  <div className="my-1 border-t border-[#17233A]" />
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onSignOut();
                    }}
                    className="w-full flex items-center gap-2 text-left px-3 py-2 rounded-lg text-xs font-medium text-red-300 hover:bg-red-950/30 hover:text-red-200 transition-colors"
                  >
                    <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Sign out</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0"
            >
              <LogIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Sign in</span>
            </button>
          )}
        </div>
      </header>

      {/* Help modal */}
      {helpOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
          onClick={() => setHelpOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pg-help-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl border border-[#243452] bg-[#0B1222] p-6 shadow-2xl shadow-black/60"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <Info className="h-5 w-5 text-blue-400 shrink-0" aria-hidden="true" />
                <h2 id="pg-help-title" className="text-lg font-semibold text-white">
                  {isLive ? 'About your PolicyGuard workspace' : 'About the Demo Environment'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setHelpOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-[#10192D] hover:text-white transition-colors"
                aria-label="Close help dialog"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-sm text-slate-300 leading-relaxed">
              <p>
                PolicyGuard helps teams assess prompts against provider policies, record API
                expenditure, and evaluate simulated agent governance rules across OpenAI, Anthropic
                Claude, and Google Gemini.
              </p>
              {isLive ? (
                <p>
                  You are signed in to a private workspace backed by PostgreSQL. Policy assessments
                  use server-side deterministic rules with optional consent-gated Gemini review.
                  Agent governance events and integrations remain simulated until later stages.
                </p>
              ) : (
                <p>
                  You are currently viewing the Demo Environment using local sample data. No demo
                  figures represent real customer traffic or billing. Sign in to switch to a private
                  PostgreSQL-backed workspace.
                </p>
              )}
              <p className="text-slate-400 text-xs pt-2 border-t border-[#17233A]">
                PolicyGuard does not prevent account bans, guarantee compliance, predict provider
                enforcement decisions, or access private provider systems.
              </p>
            </div>

            <div className="mt-5 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => {
                  setHelpOpen(false);
                  onSelectPage('explain');
                }}
                className="px-4 py-2 rounded-lg border border-[#243452] bg-[#10192D] text-xs font-medium text-slate-200 hover:bg-[#142038] transition-colors whitespace-nowrap"
              >
                Explain PolicyGuard
              </button>
              <button
                type="button"
                onClick={() => setHelpOpen(false)}
                className="px-4 py-2 rounded-lg bg-blue-600 text-xs font-medium text-white hover:bg-blue-500 transition-colors whitespace-nowrap"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

import { useState, useRef, useEffect } from 'react';
import {
  ChevronDown,
  Menu,
  Check,
  X,
  Info,
  LogIn,
  LogOut,
  AlertCircle,
  PanelLeftOpen,
  FolderKanban,
  Plus,
  Search,
  HelpCircle,
} from 'lucide-react';
import { PageId } from '../../types';
import { type CanonicalProviderState, getCompactProviderLabel } from '../../utils/providerStatus';
import { getShortcutHint } from '../../utils/platform';
import { AuthViewStatus } from '../ui/FeatureStatus';

export interface TopBarProjectOption {
  id: number;
  name: string;
  description: string;
}

const PAGE_LABELS: Record<PageId, string> = {
  overview: 'Chat',
  'prompt-intelligence': 'Prompt Intelligence',
  'prompt-history': 'Prompt History',
  'important-prompts': 'Important Prompts',
  knowledge: 'Knowledge Files',
  projects: 'Projects',
  usage: 'AI Intelligence',
  policy: 'Policy Intelligence',
  settings: 'Settings',
  analytics: 'Analytics Overview',
  library: 'Policy Library',
  agents: 'Agent Governance',
  logs: 'Activity Logs',
  integrations: 'Integrations',
  reports: 'Reports',
  explain: 'About Project 1',
  business: 'Business Model',
};

interface TopBarProps {
  activePage: PageId;
  onSelectPage: (page: PageId) => void;
  projects: TopBarProjectOption[];
  activeProjectId: number | null;
  onSelectProject: (projectId: number | null) => void;
  activeProviderLabel: string;
  activeProviderState?: CanonicalProviderState;
  activeProviderDetail?: string;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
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
  projects,
  activeProjectId,
  onSelectProject,
  activeProviderLabel,
  activeProviderState,
  activeProviderDetail,
  sidebarCollapsed,
  onExpandSidebar,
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
  const [projOpen, setProjOpen] = useState(false);
  const [providerOpen, setProviderOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [photoFailed, setPhotoFailed] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPhotoFailed(false);
  }, [userPhotoUrl]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setProjOpen(false);
        setProviderOpen(false);
        setProfileOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProjOpen(false);
        setProviderOpen(false);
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
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const activeProjectLabel = activeProject?.name ?? 'General';

  const resolvedDisplayName =
    (userName && userName.trim()) ||
    (userEmail ? userEmail.split('@')[0] : '') ||
    'Account';

  const initials = getInitials(userName, userEmail);

  const resolvedState: CanonicalProviderState = activeProviderState ?? 'Manual Mode';
  const compactProviderLabel = getCompactProviderLabel(resolvedState);
  const searchShortcut = getShortcutHint('K');

  const providerDotClass =
    resolvedState === 'Provider available'
      ? 'bg-emerald-400'
      : resolvedState === 'Limit reached'
        ? 'bg-rose-400'
        : resolvedState === 'Temporarily unavailable' ||
            resolvedState === 'Provider configured, availability unverified'
          ? 'bg-amber-400'
          : 'bg-[#8690A2]';

  const providerBadgeToneClass =
    resolvedState === 'Provider available'
      ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/15'
      : resolvedState === 'Limit reached'
        ? 'text-rose-200 border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/15'
        : resolvedState === 'Temporarily unavailable' ||
            resolvedState === 'Provider configured, availability unverified'
          ? 'text-amber-200 border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/15'
          : 'text-[#A9B1C0] border-[#353B46] bg-[#171A21] hover:bg-[#20242D] hover:text-[#E8ECF3]';

  return (
    <>
      <header
        ref={containerRef}
        className="sticky top-0 z-30 h-14 border-b border-[#282D37] bg-[#101217]/95 backdrop-blur-sm px-3 sm:px-5 flex items-center justify-between gap-3"
      >
        {/* Left zone: Menu / Expand sidebar + Project selector + Provider status */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className="lg:hidden rounded-lg p-2 text-[#A9B1C0] hover:bg-[#20242D] hover:text-[#E8ECF3] transition-colors"
            aria-label="Open navigation menu"
          >
            <Menu className="h-5 w-5" />
          </button>

          {sidebarCollapsed && (
            <button
              type="button"
              onClick={onExpandSidebar}
              className="hidden lg:inline-flex items-center justify-center h-8 w-8 rounded-lg text-[#A9B1C0] hover:bg-[#20242D] hover:text-[#E8ECF3] transition-colors shrink-0"
              aria-label="Expand sidebar"
              title="Expand sidebar"
            >
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          {/* Project selector */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setProjOpen((v) => !v);
                setProviderOpen(false);
                setProfileOpen(false);
              }}
              className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg hover:bg-[#20242D] text-[14px] font-medium text-[#E8ECF3] transition-colors whitespace-nowrap"
              aria-expanded={projOpen}
              aria-haspopup="listbox"
              aria-label={`Current project: ${activeProjectLabel}`}
            >
              <FolderKanban className="h-4 w-4 text-[#5687ED] shrink-0" aria-hidden="true" />
              <span className="max-w-[140px] sm:max-w-[200px] truncate">{activeProjectLabel}</span>
              <ChevronDown className="h-3.5 w-3.5 text-[#8690A2] shrink-0" aria-hidden="true" />
            </button>

            {projOpen && (
              <div
                role="listbox"
                aria-label="Select project"
                className="absolute left-0 mt-1.5 w-64 rounded-xl border border-[#353B46] bg-[#20242D] shadow-xl shadow-black/50 p-1.5 z-50"
              >
                <p className="px-2.5 py-1 text-[12px] font-medium text-[#8690A2]">
                  Project context
                </p>
                <button
                  type="button"
                  role="option"
                  aria-selected={activeProjectId === null}
                  onClick={() => {
                    onSelectProject(null);
                    setProjOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-[13px] transition-colors ${
                    activeProjectId === null
                      ? 'bg-[#2E3442] text-[#E8ECF3]'
                      : 'text-[#A9B1C0] hover:bg-[#282D38] hover:text-[#E8ECF3]'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="font-medium">General</p>
                    <p className="text-[12px] text-[#8690A2] mt-0.5">No project selected</p>
                  </div>
                  {activeProjectId === null && (
                    <Check className="h-4 w-4 text-[#5687ED] shrink-0" aria-hidden="true" />
                  )}
                </button>

                {isLive && projects.length > 0 && (
                  <div className="my-1 border-t border-[#2E3440]" />
                )}

                {isLive ? (
                  projects.map((proj) => {
                    const selected = proj.id === activeProjectId;
                    return (
                      <button
                        key={proj.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          onSelectProject(proj.id);
                          setProjOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-[13px] transition-colors ${
                          selected
                            ? 'bg-[#2E3442] text-[#E8ECF3]'
                            : 'text-[#A9B1C0] hover:bg-[#282D38] hover:text-[#E8ECF3]'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="font-medium truncate">{proj.name}</p>
                          {proj.description && (
                            <p className="text-[12px] text-[#8690A2] truncate mt-0.5">
                              {proj.description}
                            </p>
                          )}
                        </div>
                        {selected && (
                          <Check className="h-4 w-4 text-[#5687ED] shrink-0" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })
                ) : (
                  <p className="px-2.5 py-2 text-[12px] text-[#8690A2]">
                    Sign in to switch between saved projects.
                  </p>
                )}

                <div className="mt-1 pt-1 border-t border-[#2E3440]">
                  <button
                    type="button"
                    onClick={() => {
                      setProjOpen(false);
                      onSelectPage('projects');
                    }}
                    className="w-full flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-[13px] font-medium text-[#5687ED] hover:bg-[#282D38] transition-colors"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>Manage projects</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Compact provider status indicator + details dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setProviderOpen((v) => !v);
                setProjOpen(false);
                setProfileOpen(false);
              }}
              aria-expanded={providerOpen}
              aria-haspopup="dialog"
              aria-label={`Provider status: ${resolvedState}. Open details`}
              title={activeProviderDetail || resolvedState}
              className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED] ${providerBadgeToneClass}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${providerDotClass}`} aria-hidden="true" />
              <span className="truncate max-w-[92px] sm:max-w-none">{compactProviderLabel}</span>
            </button>

            {providerOpen && (
              <div
                role="dialog"
                aria-label="Provider connection details"
                className="fixed sm:absolute left-3 right-3 sm:left-0 sm:right-auto top-14 sm:top-auto sm:mt-1.5 sm:w-80 rounded-xl border border-[#353B46] bg-[#20242D] shadow-xl shadow-black/60 p-4 z-50 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11.5px] font-medium text-[#8690A2]">Refinement engine</p>
                    <p className="text-[13.5px] font-semibold text-[#E8ECF3] mt-0.5 flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-full shrink-0 ${providerDotClass}`} aria-hidden="true" />
                      <span>{activeProviderLabel}</span>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setProviderOpen(false)}
                    className="rounded-md p-1 text-[#A9B1C0] hover:bg-[#282D38] hover:text-[#E8ECF3]"
                    aria-label="Close provider details"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                <p className="text-[12.5px] text-[#A9B1C0] leading-relaxed">
                  {activeProviderDetail || 'No external provider is active. Local analysis and Manual Mode remain available.'}
                </p>

                <div className="rounded-lg border border-[#2E3440] bg-[#171A21] px-3 py-2 text-[11.5px] text-[#A9B1C0] space-y-1">
                  <p className="font-medium text-[#E8ECF3]">Status legend</p>
                  <ul className="grid grid-cols-2 gap-x-2 gap-y-1 text-[#A9B1C0]">
                    <li className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />Available</li>
                    <li className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-amber-400" />Configured</li>
                    <li className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-rose-400" />Limit reached</li>
                    <li className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-amber-400" />Unavailable</li>
                    <li className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-[#8690A2]" />Not connected</li>
                    <li className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-[#8690A2]" />Manual Mode</li>
                  </ul>
                </div>

                <p className="text-[11.5px] text-[#8690A2] leading-snug">
                  Status reflects server configuration only — opening this panel makes no external API calls.
                </p>

                <div className="pt-1 border-t border-[#2E3440] flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setProviderOpen(false);
                      onSelectPage('settings');
                    }}
                    className="text-[12.5px] font-medium text-[#5687ED] hover:text-[#7BA3F2] transition-colors"
                  >
                    Open Settings
                  </button>
                </div>
              </div>
            )}
          </div>

          {activePage !== 'overview' && (
            <>
              <span className="hidden md:inline text-[#353B46]" aria-hidden="true">
                /
              </span>
              <span className="hidden md:inline text-[13px] font-medium text-[#A9B1C0] truncate whitespace-nowrap">
                {PAGE_LABELS[activePage]}
              </span>
            </>
          )}
        </div>

        {/* Right zone: Quiet actions + Account menu */}
        <div className="flex items-center gap-1.5 shrink-0">
          {authStatus === 'error' && (
            <button
              type="button"
              onClick={onRetryAuth}
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg text-[13px] font-medium text-red-300 hover:bg-red-950/30 whitespace-nowrap"
              title={authError || 'Authentication verification failed. Click to retry.'}
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Retry sign-in</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenSearch}
            className="h-8 w-8 flex items-center justify-center rounded-lg text-[#A9B1C0] hover:bg-[#20242D] hover:text-[#E8ECF3] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED]"
            aria-label={`Quick search (${searchShortcut})`}
            title={`Quick search (${searchShortcut})`}
          >
            <Search className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => setHelpOpen(true)}
            className="h-8 w-8 flex items-center justify-center rounded-lg text-[#A9B1C0] hover:bg-[#20242D] hover:text-[#E8ECF3] transition-colors"
            aria-label="About Project 1"
            title="About Project 1"
          >
            <HelpCircle className="h-4 w-4" aria-hidden="true" />
          </button>

          {/* Account menu */}
          {authStatus === 'loading' ? (
            <div
              className="h-8 w-8 rounded-full bg-[#20242D] animate-pulse"
              aria-label="Loading account state"
            />
          ) : isAuthenticated ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((v) => !v);
                  setProjOpen(false);
                  setProviderOpen(false);
                }}
                className="flex items-center gap-2 pl-1 pr-2 py-1 rounded-lg hover:bg-[#20242D] transition-colors"
                aria-label={`Account menu for ${resolvedDisplayName}`}
                aria-expanded={profileOpen}
              >
                {userPhotoUrl && !photoFailed ? (
                  <img
                    src={userPhotoUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => setPhotoFailed(true)}
                    className="h-6 w-6 rounded-full object-cover border border-[#353B46]"
                  />
                ) : (
                  <span className="h-6 w-6 rounded-full bg-[#282D38] border border-[#353B46] text-[11px] font-semibold text-[#E8ECF3] flex items-center justify-center shrink-0">
                    {initials}
                  </span>
                )}
                <span className="hidden md:inline text-[13px] font-medium text-[#E8ECF3] max-w-[120px] truncate whitespace-nowrap">
                  {resolvedDisplayName}
                </span>
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-1.5 w-60 rounded-xl border border-[#353B46] bg-[#20242D] shadow-xl shadow-black/50 p-1.5 z-50">
                  <div className="px-3 py-2 border-b border-[#2E3440] mb-1">
                    <p className="text-sm font-medium text-[#E8ECF3] truncate">{resolvedDisplayName}</p>
                    {userEmail && (
                      <p className="text-xs text-[#A9B1C0] truncate mt-0.5">{userEmail}</p>
                    )}
                    <p className="text-[12px] mt-1 text-[#8690A2]">
                      {isLive
                        ? `Signed in${planTier ? ` · ${planTier.charAt(0).toUpperCase() + planTier.slice(1)} preview` : ''}`
                        : 'Session check needed'}
                    </p>
                  </div>

                  {authStatus === 'error' && onRetryAuth && (
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        onRetryAuth();
                      }}
                      className="w-full flex items-center gap-2 text-left px-3 py-2 rounded-lg text-[13px] font-medium text-amber-300 hover:bg-[#282D38]"
                    >
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Retry account check</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onSelectPage('settings');
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#A9B1C0] hover:bg-[#282D38] hover:text-[#E8ECF3] transition-colors"
                  >
                    Settings
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onSelectPage('explain');
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg text-[13px] text-[#A9B1C0] hover:bg-[#282D38] hover:text-[#E8ECF3] transition-colors"
                  >
                    About Project 1
                  </button>
                  <div className="my-1 border-t border-[#2E3440]" />
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onSignOut();
                    }}
                    className="w-full flex items-center gap-2 text-left px-3 py-2 rounded-lg text-[13px] text-red-300 hover:bg-red-950/30 hover:text-red-200 transition-colors"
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
              className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[13px] font-medium text-white transition-colors whitespace-nowrap shrink-0"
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
            aria-labelledby="p1-help-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl border border-[#353B46] bg-[#20242D] p-6 shadow-2xl shadow-black/60 space-y-4"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-2">
                <Info className="h-4 w-4 text-[#5687ED] shrink-0" aria-hidden="true" />
                <h2 id="p1-help-title" className="text-[18px] font-semibold text-[#E8ECF3]">
                  About Project 1
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setHelpOpen(false)}
                className="rounded-lg p-1 text-[#A9B1C0] hover:bg-[#282D38] hover:text-[#E8ECF3]"
                aria-label="Close help dialog"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-[14px] text-[#A9B1C0] leading-relaxed">
              <p className="text-[#E8ECF3]">
                Your Intelligence Layer for AI. Better prompts, clearer context, and smarter workflows.
              </p>
              <p>
                External prompt refinement only runs when you are signed in, a provider is ready,
                and you give explicit consent. Local prompt analysis and Policy Intelligence risk
                checks work without calling any external AI model.
              </p>
              <p className="text-[13px] text-[#8690A2] pt-3 border-t border-[#2E3440]">
                Data handling by external AI providers depends on each provider&apos;s applicable
                terms and your account settings.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setHelpOpen(false);
                  onSelectPage('explain');
                }}
                className="h-9 px-3.5 rounded-lg border border-[#353B46] bg-[#171A21] text-[13px] font-medium text-[#E8ECF3] hover:bg-[#282D38]"
              >
                Product guide
              </button>
              <button
                type="button"
                onClick={() => setHelpOpen(false)}
                className="h-9 px-4 rounded-lg bg-[#3B6CD4] text-[13px] font-medium text-white hover:bg-[#4778DF]"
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

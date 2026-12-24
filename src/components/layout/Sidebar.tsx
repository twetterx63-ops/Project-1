import {
  LayoutDashboard,
  ShieldCheck,
  BookOpen,
  BarChart3,
  Bot,
  FolderKanban,
  ScrollText,
  Plug,
  FileSpreadsheet,
  Settings,
  Presentation,
  TrendingUp,
  Sparkles,
  X,
} from 'lucide-react';
import { PageId } from '../../types';
import { Logo } from '../ui/Logo';
import { AuthViewStatus, FEATURE_STATUS_MAP } from '../ui/FeatureStatus';

interface SidebarProps {
  activePage: PageId;
  onSelectPage: (page: PageId) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  pendingReviews: number;
  authStatus: AuthViewStatus;
}

interface NavItem {
  id: PageId;
  label: string;
  icon: typeof LayoutDashboard;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'INTELLIGENCE',
    items: [
      { id: 'overview', label: 'Personal AI Hub', icon: Sparkles },
      { id: 'policy', label: 'Policy Intelligence', icon: ShieldCheck },
      { id: 'analytics', label: 'Governance Analytics', icon: LayoutDashboard },
      { id: 'library', label: 'Policy Library', icon: BookOpen },
    ],
  },
  {
    label: 'MONITORING',
    items: [
      { id: 'usage', label: 'AI Usage Intelligence', icon: BarChart3 },
      { id: 'agents', label: 'Agent Governance', icon: Bot },
      { id: 'logs', label: 'Activity Logs', icon: ScrollText },
    ],
  },
  {
    label: 'WORKSPACE',
    items: [
      { id: 'projects', label: 'Projects', icon: FolderKanban },
      { id: 'integrations', label: 'Integrations', icon: Plug },
      { id: 'reports', label: 'Reports', icon: FileSpreadsheet },
      { id: 'settings', label: 'Settings', icon: Settings },
    ],
  },
  {
    label: 'RESOURCES',
    items: [
      { id: 'explain', label: 'Explain PolicyGuard', icon: Presentation },
      { id: 'business', label: 'Business Model', icon: TrendingUp },
    ],
  },
];

function renderNavStatusTag(id: PageId) {
  const status = FEATURE_STATUS_MAP[id].status;
  if (status === 'beta') {
    return (
      <span
        className="text-[10px] font-medium text-amber-400/90 shrink-0"
        title={FEATURE_STATUS_MAP[id].detail}
      >
        Beta
      </span>
    );
  }
  if (status === 'coming-soon') {
    return (
      <span
        className="text-[10px] font-medium text-slate-500 shrink-0"
        title={FEATURE_STATUS_MAP[id].detail}
      >
        Soon
      </span>
    );
  }
  return null;
}

export function Sidebar({
  activePage,
  onSelectPage,
  mobileOpen,
  onCloseMobile,
  pendingReviews,
  authStatus,
}: SidebarProps) {
  const handleSelect = (id: PageId) => {
    onSelectPage(id);
    onCloseMobile();
  };

  const navContent = (
    <div className="flex h-full flex-col bg-[#080E1C] border-r border-[#17233A]">
      <div className="flex h-16 items-center justify-between px-5 border-b border-[#17233A] shrink-0">
        <button
          type="button"
          onClick={() => handleSelect('overview')}
          className="text-left focus-visible:outline-blue-500 rounded-md"
          aria-label="Go to PolicyGuard Overview"
        >
          <Logo />
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden rounded-md p-1.5 text-slate-400 hover:bg-[#10192D] hover:text-white transition-colors"
          aria-label="Close navigation menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5" aria-label="Main navigation">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="space-y-0.5">
            <p className="px-3 pb-1.5 text-[10.5px] font-semibold tracking-wider text-slate-500 uppercase">
              {group.label}
            </p>
            {group.items.map((item) => {
              const Icon = item.icon;
              const isActive = activePage === item.id;
              const meta = FEATURE_STATUS_MAP[item.id];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelect(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label={
                    meta.status === 'available'
                      ? item.label
                      : `${item.label} (${meta.label})`
                  }
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-[#13203A] text-white'
                      : 'text-slate-400 hover:bg-[#0E1729] hover:text-slate-100'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        isActive ? 'text-blue-400' : 'text-slate-500'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    {item.id === 'agents' && pendingReviews > 0 && (
                      <span
                        className="font-mono text-[10.5px] tabular-nums text-amber-300"
                        aria-label={`${pendingReviews} pending review`}
                      >
                        {pendingReviews}
                      </span>
                    )}
                    {renderNavStatusTag(item.id)}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="border-t border-[#17233A] px-5 py-4 shrink-0 space-y-2">
        <div>
          <p className="text-[12px] font-medium text-slate-200">Understand. Monitor. Govern.</p>
          <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
            {authStatus === 'authenticated'
              ? 'Live Workspace · Signed in via Firebase & PostgreSQL.'
              : authStatus === 'loading'
                ? 'Verifying authentication session…'
                : authStatus === 'error'
                  ? 'Authentication error · Unable to verify session.'
                  : 'Demo Environment · Sample data only.'}
          </p>
        </div>
        <div className="flex items-center gap-2.5 text-[10.5px] text-slate-500 pt-1">
          <span className="text-emerald-400/80">Available</span>
          <span aria-hidden="true">·</span>
          <span className="text-amber-400/80">Beta</span>
          <span aria-hidden="true">·</span>
          <span>Soon</span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-[260px] shrink-0 h-screen sticky top-0">
        {navContent}
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-[272px] max-w-[85vw] h-full shadow-2xl shadow-black/60">
            {navContent}
          </aside>
        </div>
      )}
    </>
  );
}

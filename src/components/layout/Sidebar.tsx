import {
  Plus,
  Search,
  FolderKanban,
  BarChart3,
  Settings,
  History,
  PanelLeftClose,
  ShieldCheck,
  X,
} from 'lucide-react';
import { PageId } from '../../types';
import { getNavigationEntry } from '../../config/navigation';
import { Logo } from '../ui/Logo';
import { getShortcutHint } from '../../utils/platform';
import { AuthViewStatus, FEATURE_STATUS_MAP } from '../ui/FeatureStatus';

interface SidebarProps {
  activePage: PageId;
  onSelectPage: (page: PageId) => void;
  onNewChat: () => void;
  onOpenQuickSearch: () => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  pendingReviews: number;
  authStatus: AuthViewStatus;
  isAdmin?: boolean;
  recentChats?: Array<{ id: string; title: string }>;
}

interface NavItem {
  id: PageId;
  label: string;
  icon: typeof FolderKanban;
}

const PRIMARY_NAV: NavItem[] = [
  { id: 'projects', label: 'Projects', icon: FolderKanban },
  { id: 'prompt-history', label: 'Prompt History', icon: History },
  { id: 'usage', label: 'AI Intelligence', icon: BarChart3 },
];

export function Sidebar({
  activePage,
  onSelectPage,
  onNewChat,
  onOpenQuickSearch,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  pendingReviews,
  authStatus,
  isAdmin = false,
  recentChats = [],
}: SidebarProps) {
  const isAdminPageActive = getNavigationEntry(activePage)?.audience === 'admin';

  const handleSelect = (id: PageId) => {
    onSelectPage(id);
    onCloseMobile();
  };

  const handleNewChat = () => {
    onNewChat();
    onCloseMobile();
  };

  const renderItem = (item: NavItem, highlight = false) => {
    const Icon = item.icon;
    const isActive = activePage === item.id || highlight;
    const meta = FEATURE_STATUS_MAP[item.id];
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => handleSelect(item.id)}
        aria-current={activePage === item.id ? 'page' : undefined}
        aria-label={meta.status === 'available' ? item.label : `${item.label} (${meta.label})`}
        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[14px] font-medium transition-colors whitespace-nowrap ${
          isActive
            ? 'bg-[#282D38] text-[#E8ECF3]'
            : 'text-[#A9B1C0] hover:bg-[#20242D] hover:text-[#E8ECF3]'
        }`}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <Icon
            className={`h-4 w-4 shrink-0 ${isActive ? 'text-[#5687ED]' : 'text-[#8690A2]'}`}
            aria-hidden="true"
          />
          <span className="truncate">{item.label}</span>
        </span>
        {item.id === 'settings' && pendingReviews > 0 && (
          <span
            className="text-[12px] tabular-nums text-amber-300 shrink-0"
            aria-label={`${pendingReviews} pending review`}
          >
            {pendingReviews}
          </span>
        )}
      </button>
    );
  };

  const navContent = (
    <div className="flex h-full flex-col bg-[#171A21] border-r border-[#282D37]">
      {/* Brand header */}
      <div className="flex h-14 items-center justify-between px-4 shrink-0">
        <button
          type="button"
          onClick={handleNewChat}
          className="text-left rounded-md px-1 py-0.5 hover:opacity-90 transition-opacity"
          aria-label="Go to Project 1 Home"
        >
          <Logo className="h-6 w-6" />
        </button>
        <button
          type="button"
          onClick={onToggleCollapse}
          className="hidden lg:inline-flex items-center justify-center h-8 w-8 rounded-lg text-[#A9B1C0] hover:bg-[#20242D] hover:text-[#E8ECF3] transition-colors"
          aria-label="Collapse sidebar"
          title="Collapse sidebar"
        >
          <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden rounded-lg p-1.5 text-[#A9B1C0] hover:bg-[#20242D] hover:text-[#E8ECF3] transition-colors"
          aria-label="Close navigation menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* New Chat + Search */}
      <div className="px-3 pt-1 pb-3 space-y-2 shrink-0">
        <button
          type="button"
          onClick={handleNewChat}
          className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-[14px] font-medium transition-colors whitespace-nowrap ${
            activePage === 'overview'
              ? 'bg-[#282D38] text-[#E8ECF3] hover:bg-[#2E3442]'
              : 'bg-[#20242D] text-[#E8ECF3] hover:bg-[#282D38]'
          }`}
        >
          <Plus className="h-4 w-4 text-[#5687ED] shrink-0" aria-hidden="true" />
          <span>New Chat</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onOpenQuickSearch();
            onCloseMobile();
          }}
          className="w-full flex items-center justify-between gap-2 h-9 px-3 rounded-lg border border-[#353B46] bg-[#101217] text-[13px] text-[#8690A2] hover:text-[#E8ECF3] hover:border-[#474F5E] transition-colors"
          aria-label="Search workspace"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Search</span>
          </span>
          <span className="text-[11px] font-medium text-[#A9B1C0] hidden sm:inline tabular-nums">
            {getShortcutHint('K')}
          </span>
        </button>
      </div>

      {/* Main navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-2 space-y-5" aria-label="Main navigation">
        <div className="space-y-0.5">{PRIMARY_NAV.map((item) => renderItem(item))}</div>

        {/* Hide Recent Chats section when it has no content */}
        {recentChats.length > 0 && (
          <div className="pt-4 border-t border-[#282D37] space-y-1.5">
            <p className="px-3 text-[12px] font-medium text-[#8690A2]">Recent Chats</p>
            <div className="space-y-0.5">
              {recentChats.map((chat) => (
                <button
                  key={chat.id}
                  type="button"
                  onClick={() => handleSelect('prompt-history')}
                  className="w-full text-left px-3 py-1.5 rounded-lg text-[13px] text-[#A9B1C0] hover:bg-[#20242D] hover:text-[#E8ECF3] truncate transition-colors"
                >
                  {chat.title}
                </button>
              ))}
            </div>
          </div>
        )}
      </nav>

      {/* Bottom Settings entry + Admin Console (verified admins only) */}
      <div className="border-t border-[#282D37] px-3 py-2.5 space-y-1.5 shrink-0">
        {authStatus === 'authenticated' && isAdmin && (
          renderItem({ id: 'admin', label: 'Admin Console', icon: ShieldCheck }, isAdminPageActive)
        )}
        {renderItem({ id: 'settings', label: 'Settings', icon: Settings })}
        <div className="px-3 pt-0.5 flex items-center justify-between text-[11.5px] text-[#8690A2]">
          <span>Your Intelligence Layer</span>
          <span>
            {authStatus === 'authenticated'
              ? 'Signed in'
              : authStatus === 'loading'
                ? 'Loading'
                : authStatus === 'error'
                  ? 'Issue'
                  : 'Preview'}
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside
        className={`hidden lg:block shrink-0 h-screen sticky top-0 transition-[width] duration-200 overflow-hidden ${
          collapsed ? 'w-0' : 'w-[260px]'
        }`}
        aria-hidden={collapsed}
      >
        <div className="w-[260px] h-full">{navContent}</div>
      </aside>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 lg:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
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

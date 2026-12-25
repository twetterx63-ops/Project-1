import { PageId } from '../types';

export type NavigationAudience = 'customer' | 'admin';

export interface NavigationEntry {
  id: PageId;
  label: string;
  description: string;
  audience: NavigationAudience;
  adminSection?:
    | 'overview'
    | 'api-management'
    | 'refinement-intelligence'
    | 'customer-intelligence'
    | 'plans-pricing'
    | 'business-intelligence'
    | 'development-tools'
    | 'system-health';
}

/**
 * Single role-aware navigation registry used by global search, sidebar,
 * breadcrumbs, and direct page access checks.
 *
 * NOTE: Client-side role filtering improves UX only. All privileged data
 * and mutations remain strictly enforced server-side.
 */
export const NAVIGATION_REGISTRY: NavigationEntry[] = [
  // Customer-facing pages
  {
    id: 'overview',
    label: 'Chat',
    description: 'Improve prompts with automatic routing and optional local checks',
    audience: 'customer',
  },
  {
    id: 'projects',
    label: 'Projects',
    description: 'Organise your work in personal projects',
    audience: 'customer',
  },
  {
    id: 'prompt-history',
    label: 'Prompt History',
    description: 'Browse, export, and manage your saved prompt refinements',
    audience: 'customer',
  },
  {
    id: 'usage',
    label: 'AI Intelligence',
    description: 'Recorded prompt improvements, activity, insights, and allowance',
    audience: 'customer',
  },
  {
    id: 'policy',
    label: 'Policy Intelligence',
    description: 'Check prompts for privacy, safety, and policy considerations',
    audience: 'customer',
  },
  {
    id: 'settings',
    label: 'Settings',
    description: 'General, preferences, privacy & history, and plan & usage',
    audience: 'customer',
  },
  {
    id: 'explain',
    label: 'About Project 1',
    description: 'Interactive product guide (Tamil & English)',
    audience: 'customer',
  },

  // Administrator-only / internal pages
  {
    id: 'admin',
    label: 'Admin Console',
    description: 'Operations, API management, plans, business insights, and system health',
    audience: 'admin',
    adminSection: 'overview',
  },
  {
    id: 'prompt-intelligence',
    label: 'Advanced Prompt Workspace',
    description: 'Full refinement studio and offline prompt builder',
    audience: 'admin',
    adminSection: 'development-tools',
  },
  {
    id: 'business',
    label: 'Business Model',
    description: 'Proposed plans and revenue calculator',
    audience: 'admin',
    adminSection: 'business-intelligence',
  },
  {
    id: 'analytics',
    label: 'Governance Overview',
    description: 'Legacy workspace summary and checklist',
    audience: 'admin',
    adminSection: 'business-intelligence',
  },
  {
    id: 'reports',
    label: 'Reports',
    description: 'Downloadable workspace CSV reports',
    audience: 'admin',
    adminSection: 'business-intelligence',
  },
  {
    id: 'library',
    label: 'Policy Library',
    description: 'Official provider policy portals and references',
    audience: 'admin',
    adminSection: 'development-tools',
  },
  {
    id: 'agents',
    label: 'Agent Governance',
    description: 'Workspace rules and simulated approval queue',
    audience: 'admin',
    adminSection: 'development-tools',
  },
  {
    id: 'integrations',
    label: 'Integrations Catalog',
    description: 'Simulated provider connection previews',
    audience: 'admin',
    adminSection: 'api-management',
  },
  {
    id: 'logs',
    label: 'Activity Logs',
    description: 'Workspace audit and activity logs',
    audience: 'admin',
    adminSection: 'system-health',
  },
  {
    id: 'knowledge',
    label: 'Knowledge Files',
    description: 'Document storage (planned, not yet enabled)',
    audience: 'admin',
    adminSection: 'development-tools',
  },
  {
    id: 'important-prompts',
    label: 'Important Prompts',
    description: 'Pinned prompts (planned, not yet enabled)',
    audience: 'admin',
    adminSection: 'development-tools',
  },
];

export const PAGE_LABEL_MAP: Record<PageId, string> = NAVIGATION_REGISTRY.reduce(
  (acc, item) => {
    acc[item.id] = item.label;
    return acc;
  },
  {} as Record<PageId, string>
);

export function getNavigationEntry(pageId: PageId): NavigationEntry | undefined {
  return NAVIGATION_REGISTRY.find((entry) => entry.id === pageId);
}

export function isPageAllowedForRole(pageId: PageId, isVerifiedAdmin: boolean): boolean {
  const entry = getNavigationEntry(pageId);
  if (!entry) return false;
  return entry.audience === 'customer' || isVerifiedAdmin;
}

export function getSearchablePages(isVerifiedAdmin: boolean): NavigationEntry[] {
  return NAVIGATION_REGISTRY.filter((entry) => entry.audience === 'customer' || isVerifiedAdmin);
}

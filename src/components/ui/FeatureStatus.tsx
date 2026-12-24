import {
  CheckCircle2,
  FlaskConical,
  Clock,
  ShieldCheck,
  Eye,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { PageId } from '../../types';

export type FeatureStatus = 'available' | 'beta' | 'coming-soon';

export const FEATURE_STATUS_MAP: Record<
  PageId,
  { status: FeatureStatus; label: string; detail: string }
> = {
  overview: {
    status: 'available',
    label: 'Available',
    detail: 'Personal AI Hub and Prompt Engineering Studio powered by your BYOK keys.',
  },
  analytics: {
    status: 'available',
    label: 'Available',
    detail: 'Backed by PostgreSQL overview API when signed in.',
  },
  policy: {
    status: 'available',
    label: 'Available',
    detail: 'Deterministic rules plus consent-gated Gemini review.',
  },
  library: {
    status: 'coming-soon',
    label: 'Coming Soon',
    detail: 'Reference portals only; Stage 3 Policy Library is not yet implemented.',
  },
  usage: {
    status: 'beta',
    label: 'Beta',
    detail: 'Manual entry and CSV import persisted to PostgreSQL; live provider billing sync is not yet available.',
  },
  agents: {
    status: 'beta',
    label: 'Beta',
    detail: 'Simulation queue only; does not monitor or block external agents.',
  },
  logs: {
    status: 'available',
    label: 'Available',
    detail: 'Workspace audit trail stored in PostgreSQL.',
  },
  projects: {
    status: 'available',
    label: 'Available',
    detail: 'Project creation, limits, and budget tracking in PostgreSQL.',
  },
  integrations: {
    status: 'coming-soon',
    label: 'Coming Soon',
    detail: 'Simulated toggles only; live provider API connections are not yet built.',
  },
  reports: {
    status: 'beta',
    label: 'Beta',
    detail: 'CSV exports from workspace records; scheduled reports are planned.',
  },
  settings: {
    status: 'available',
    label: 'Available',
    detail: 'Privacy, retention, budget cap, and account controls.',
  },
  explain: {
    status: 'available',
    label: 'Available',
    detail: 'Interactive Tamil & English product overview.',
  },
  business: {
    status: 'available',
    label: 'Available',
    detail: 'Proposed pricing tiers and revenue estimator.',
  },
};

export function FeatureStatusLabel({
  status,
  compact = false,
}: {
  status: FeatureStatus;
  compact?: boolean;
}) {
  if (status === 'available') {
    return (
      <span
        className={`inline-flex items-center gap-1 font-medium text-emerald-400 whitespace-nowrap shrink-0 ${
          compact ? 'text-[10.5px]' : 'text-xs'
        }`}
      >
        <CheckCircle2 className={compact ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 shrink-0'} aria-hidden="true" />
        <span>Available</span>
      </span>
    );
  }
  if (status === 'beta') {
    return (
      <span
        className={`inline-flex items-center gap-1 font-medium text-amber-400 whitespace-nowrap shrink-0 ${
          compact ? 'text-[10.5px]' : 'text-xs'
        }`}
      >
        <FlaskConical className={compact ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 shrink-0'} aria-hidden="true" />
        <span>Beta</span>
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1 font-medium text-slate-400 whitespace-nowrap shrink-0 ${
        compact ? 'text-[10.5px]' : 'text-xs'
      }`}
    >
      <Clock className={compact ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 shrink-0'} aria-hidden="true" />
      <span>Coming Soon</span>
    </span>
  );
}

export type AuthViewStatus = 'loading' | 'signed-out' | 'authenticated' | 'error';

export function EnvironmentIndicator({
  authStatus,
  workspaceName,
}: {
  authStatus: AuthViewStatus;
  workspaceName?: string;
}) {
  if (authStatus === 'loading') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 whitespace-nowrap">
        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
        <span>Verifying session</span>
      </span>
    );
  }
  if (authStatus === 'authenticated') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 whitespace-nowrap">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Live Workspace{workspaceName ? ` · ${workspaceName}` : ''}</span>
      </span>
    );
  }
  if (authStatus === 'error') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400 whitespace-nowrap">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Auth Error</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400 whitespace-nowrap">
      <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>Demo Environment{workspaceName ? ` · ${workspaceName}` : ''}</span>
    </span>
  );
}

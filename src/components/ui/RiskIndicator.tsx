import {
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  ShieldCheck,
  Clock,
  Ban,
  OctagonAlert,
} from 'lucide-react';
import { AgentDecision, AssessmentSeverity, RiskLevel } from '../../types';

export function RiskIndicator({ level }: { level: RiskLevel }) {
  if (level === 'High') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400 whitespace-nowrap">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>High</span>
      </span>
    );
  }
  if (level === 'Medium') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400 whitespace-nowrap">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Medium</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 whitespace-nowrap">
      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>Low</span>
    </span>
  );
}

export function SeverityIndicator({
  severity,
  compact = false,
}: {
  severity: AssessmentSeverity;
  compact?: boolean;
}) {
  const size = compact ? 'h-3 w-3' : 'h-3.5 w-3.5';
  if (severity === 'Critical') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-400 whitespace-nowrap">
        <OctagonAlert className={`${size} shrink-0 text-rose-500`} aria-hidden="true" />
        <span>Critical</span>
      </span>
    );
  }
  if (severity === 'High') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-400 whitespace-nowrap">
        <ShieldAlert className={`${size} shrink-0`} aria-hidden="true" />
        <span>High</span>
      </span>
    );
  }
  if (severity === 'Medium') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-400 whitespace-nowrap">
        <AlertTriangle className={`${size} shrink-0`} aria-hidden="true" />
        <span>Medium</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400 whitespace-nowrap">
      <CheckCircle2 className={`${size} shrink-0`} aria-hidden="true" />
      <span>Low</span>
    </span>
  );
}

export function DecisionIndicator({ decision }: { decision: AgentDecision }) {
  if (decision === 'Blocked') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400 whitespace-nowrap">
        <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Blocked</span>
      </span>
    );
  }
  if (decision === 'Review') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400 whitespace-nowrap">
        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Review</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 whitespace-nowrap">
      <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>Allowed</span>
    </span>
  );
}

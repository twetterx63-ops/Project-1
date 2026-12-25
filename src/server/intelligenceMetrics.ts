// Bounded in-memory background usage & conversion intelligence store (Stage 2A.6).
// STRICT INVARIANT: Stores strictly numeric counters and allowlisted enum labels.
// NEVER stores prompt text, refined prompts, emails, IP addresses, or credentials.
// Note: Resets on server restart until the proposed DB migration is approved & applied.

import type {
  AnalyticsRoutingDecision,
  EngagementEventName,
} from '../shared/analytics/events.ts';

interface MetricsState {
  sinceIso: string;
  routingDecisions: Record<AnalyticsRoutingDecision, number>;
  executionCounts: {
    local: number;
    externalAi: number;
  };
  providerAttempts: {
    cloudflareSuccess: number;
    cloudflareFailed: number;
    groqSuccess: number;
    groqFailed: number;
  };
  tokenTotals: {
    externalInputActual: number;
    externalOutputActual: number;
    externalInputEstimated: number;
    externalOutputEstimated: number;
    externalRefinementsCounted: number;
  };
  estimatedOperatingCostInr: number;
  engagement: Record<EngagementEventName, number>;
  languageCounts: {
    en: number;
    ta: number;
    mixed_ta_en: number;
    other: number;
  };
}

function createInitialState(): MetricsState {
  return {
    sinceIso: new Date().toISOString(),
    routingDecisions: {
      NO_CHANGE_REQUIRED: 0,
      LOCAL_REFINEMENT: 0,
      CLARIFICATION_REQUIRED: 0,
      AI_REFINEMENT_REQUIRED: 0,
    },
    executionCounts: {
      local: 0,
      externalAi: 0,
    },
    providerAttempts: {
      cloudflareSuccess: 0,
      cloudflareFailed: 0,
      groqSuccess: 0,
      groqFailed: 0,
    },
    tokenTotals: {
      externalInputActual: 0,
      externalOutputActual: 0,
      externalInputEstimated: 0,
      externalOutputEstimated: 0,
      externalRefinementsCounted: 0,
    },
    estimatedOperatingCostInr: 0,
    engagement: {
      refinement_completed: 0,
      copy: 0,
      edit: 0,
      compare: 0,
      return_visit: 0,
    },
    languageCounts: {
      en: 0,
      ta: 0,
      mixed_ta_en: 0,
      other: 0,
    },
  };
}

export class IntelligenceMetricsCollector {
  private state: MetricsState = createInitialState();

  recordEngagement(event: {
    event: EngagementEventName;
    routingDecision?: AnalyticsRoutingDecision;
    executionMode?: 'local' | 'external_ai';
    language?: 'en' | 'ta' | 'mixed_ta_en' | 'other';
  }): void {
    this.state.engagement[event.event] += 1;
    if (event.event === 'refinement_completed') {
      if (event.routingDecision) {
        this.state.routingDecisions[event.routingDecision] += 1;
      }
      if (event.executionMode === 'local') {
        this.state.executionCounts.local += 1;
      } else if (event.executionMode === 'external_ai') {
        this.state.executionCounts.externalAi += 1;
      }
      if (event.language) {
        this.state.languageCounts[event.language] += 1;
      }
    }
  }

  recordProviderOutcome(params: {
    provider: 'cloudflare' | 'groq';
    ok: boolean;
    inputTokens: number | null;
    outputTokens: number | null;
    inputTokensSource?: 'provider_reported' | 'estimated' | 'none';
    outputTokensSource?: 'provider_reported' | 'estimated' | 'none';
    estimatedCostInr?: number;
  }): void {
    if (params.provider === 'cloudflare') {
      if (params.ok) this.state.providerAttempts.cloudflareSuccess += 1;
      else this.state.providerAttempts.cloudflareFailed += 1;
    } else {
      if (params.ok) this.state.providerAttempts.groqSuccess += 1;
      else this.state.providerAttempts.groqFailed += 1;
    }

    if (params.ok) {
      this.state.tokenTotals.externalRefinementsCounted += 1;
      if (typeof params.inputTokens === 'number' && params.inputTokens >= 0) {
        if (params.inputTokensSource === 'provider_reported') {
          this.state.tokenTotals.externalInputActual += params.inputTokens;
        } else {
          this.state.tokenTotals.externalInputEstimated += params.inputTokens;
        }
      }
      if (typeof params.outputTokens === 'number' && params.outputTokens >= 0) {
        if (params.outputTokensSource === 'provider_reported') {
          this.state.tokenTotals.externalOutputActual += params.outputTokens;
        } else {
          this.state.tokenTotals.externalOutputEstimated += params.outputTokens;
        }
      }
      if (typeof params.estimatedCostInr === 'number' && params.estimatedCostInr >= 0) {
        this.state.estimatedOperatingCostInr += params.estimatedCostInr;
      }
    }
  }

  getSnapshot() {
    const totalExecutions =
      this.state.executionCounts.local + this.state.executionCounts.externalAi;
    const localProcessingRatioPct =
      totalExecutions > 0
        ? Math.round((this.state.executionCounts.local / totalExecutions) * 1000) / 10
        : null;
    const extCount = this.state.tokenTotals.externalRefinementsCounted;
    const totalExtTokens =
      this.state.tokenTotals.externalInputActual +
      this.state.tokenTotals.externalOutputActual +
      this.state.tokenTotals.externalInputEstimated +
      this.state.tokenTotals.externalOutputEstimated;

    return {
      sinceIso: this.state.sinceIso,
      persistenceMode: 'in_memory_pending_migration' as const,
      containsPromptContent: false as const,
      routingDecisions: { ...this.state.routingDecisions },
      executionCounts: { ...this.state.executionCounts },
      localProcessingRatioPct,
      providerAttempts: { ...this.state.providerAttempts },
      tokenTotals: { ...this.state.tokenTotals },
      avgTokensPerExternalRefinement:
        extCount > 0 ? Math.round(totalExtTokens / extCount) : null,
      estimatedOperatingCostInr:
        Math.round(this.state.estimatedOperatingCostInr * 100) / 100,
      engagement: { ...this.state.engagement },
      languageCounts: { ...this.state.languageCounts },
    };
  }

  resetForTests(): void {
    this.state = createInitialState();
  }
}

export const defaultIntelligenceMetrics = new IntelligenceMetricsCollector();

/**
 * Verifies whether an authenticated email is authorized to view admin-only
 * infrastructure and intelligence metrics. Uses process.env.ADMIN_EMAILS
 * (comma-separated) — never hardcoded secrets.
 */
export function isAuthorizedAdminEmail(email?: string | null): boolean {
  const normalized = (email ?? '').trim().toLowerCase();
  if (!normalized) return false;
  const allowlistRaw = process.env.ADMIN_EMAILS ?? '';
  if (!allowlistRaw.trim()) return false;
  const allowlist = allowlistRaw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return allowlist.includes(normalized);
}

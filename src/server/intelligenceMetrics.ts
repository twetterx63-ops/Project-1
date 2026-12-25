// Bounded in-memory background usage & conversion intelligence store (Stage 2A.6.1).
// STRICT INVARIANT: Stores strictly numeric counters and allowlisted enum labels.
// NEVER stores prompt text, refined prompts, emails, IP addresses, or credentials.
// Note: Resets on server restart until the proposed DB migration is approved & applied.

import type {
  AnalyticsRoutingDecision,
  EngagementEventName,
} from '../shared/analytics/events.ts';

/**
 * Canonical 5-way refinement efficiency outcomes (Stage 2A.7B).
 * STRICT RULE: ONLY 'generative_ai' consumes the external generation allowance.
 */
export type RefinementEfficiencyOutcome =
  | 'already_clear'
  | 'local_refinement'
  | 'bivia_decision'
  | 'generative_ai'
  | 'clarification_required';

export function doesOutcomeConsumeGenerationAllowance(
  outcome: RefinementEfficiencyOutcome
): boolean {
  return outcome === 'generative_ai';
}

export interface ProviderUsageMetricsBucket {
  successCount: number;
  failedCount: number;
  attemptsWithUnknownUsage: number;
  inputTokensReported: number | null;
  inputTokensEstimated: number | null;
  outputTokensReported: number | null;
  outputTokensEstimated: number | null;
  reasoningTokensReported: number | null;
  failedInputTokensEstimated: number | null;
  failedOutputTokensEstimated: number | null;
  estimatedNeurons: number | null;
}

interface MetricsState {
  sinceIso: string;
  totalSubmissions: number;
  successfulRefinements: number;
  externalProviderAttempts: number;
  externalResultsDelivered: number;
  externalResultsRejected: number;
  localResultsCount: number;
  adminDiagnosticsCount: number;
  localFallbackCount: number;
  validationFailureCount: number;
  constraintFailureCount: number;
  routingDecisions: Record<AnalyticsRoutingDecision, number>;
  executionCounts: {
    local: number;
    externalAi: number;
  };
  efficiencyOutcomes: Record<RefinementEfficiencyOutcome, number>;
  providerAttempts: {
    cloudflareSuccess: number;
    cloudflareFailed: number;
    groqSuccess: number;
    groqFailed: number;
  };
  providerDetails: {
    cloudflare: ProviderUsageMetricsBucket;
    groq: ProviderUsageMetricsBucket;
  };
  tokenTotals: {
    externalInputActual: number;
    externalOutputActual: number;
    externalInputEstimated: number;
    externalOutputEstimated: number;
    externalRefinementsCounted: number;
    externalRefinementsWithReportedTokens: number;
    externalRefinementsEstimatedOnly: number;
    externalRefinementsUnknownTokens: number;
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

function createEmptyProviderBucket(): ProviderUsageMetricsBucket {
  return {
    successCount: 0,
    failedCount: 0,
    attemptsWithUnknownUsage: 0,
    inputTokensReported: null,
    inputTokensEstimated: null,
    outputTokensReported: null,
    outputTokensEstimated: null,
    reasoningTokensReported: null,
    failedInputTokensEstimated: null,
    failedOutputTokensEstimated: null,
    estimatedNeurons: null,
  };
}

function addNullable(current: number | null, delta: number | null | undefined): number | null {
  if (typeof delta !== 'number' || !Number.isFinite(delta) || delta < 0) {
    return current;
  }
  return (current ?? 0) + delta;
}

function createInitialState(): MetricsState {
  return {
    sinceIso: new Date().toISOString(),
    totalSubmissions: 0,
    successfulRefinements: 0,
    externalProviderAttempts: 0,
    externalResultsDelivered: 0,
    externalResultsRejected: 0,
    localResultsCount: 0,
    adminDiagnosticsCount: 0,
    localFallbackCount: 0,
    validationFailureCount: 0,
    constraintFailureCount: 0,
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
    efficiencyOutcomes: {
      already_clear: 0,
      local_refinement: 0,
      bivia_decision: 0,
      generative_ai: 0,
      clarification_required: 0,
    },
    providerAttempts: {
      cloudflareSuccess: 0,
      cloudflareFailed: 0,
      groqSuccess: 0,
      groqFailed: 0,
    },
    providerDetails: {
      cloudflare: createEmptyProviderBucket(),
      groq: createEmptyProviderBucket(),
    },
    tokenTotals: {
      externalInputActual: 0,
      externalOutputActual: 0,
      externalInputEstimated: 0,
      externalOutputEstimated: 0,
      externalRefinementsCounted: 0,
      externalRefinementsWithReportedTokens: 0,
      externalRefinementsEstimatedOnly: 0,
      externalRefinementsUnknownTokens: 0,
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

  /**
   * Client-reported privacy-safe engagement event (distinct from server-authoritative API stats).
   */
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

  /**
   * Server-authoritative submission & adaptive routing outcome.
   */
  recordServerSubmission(params: {
    succeeded: boolean;
    routingDecision?: AnalyticsRoutingDecision;
    executionMode?: 'local' | 'external_ai';
    language?: 'en' | 'ta' | 'mixed_ta_en' | 'other';
    fallbackUsed?: boolean;
    externalResultRejected?: boolean;
    validationIssueKinds?: string[];
    efficiencyOutcome?: RefinementEfficiencyOutcome;
  }): void {
    this.state.totalSubmissions += 1;
    if (params.succeeded) {
      this.state.successfulRefinements += 1;
    }
    if (params.routingDecision) {
      this.state.routingDecisions[params.routingDecision] += 1;
    }
    if (params.efficiencyOutcome) {
      this.state.efficiencyOutcomes[params.efficiencyOutcome] += 1;
    } else if (params.succeeded) {
      // Infer cleanly from existing routingDecision & executionMode when omitted
      if (params.routingDecision === 'NO_CHANGE_REQUIRED') {
        this.state.efficiencyOutcomes.already_clear += 1;
      } else if (params.routingDecision === 'CLARIFICATION_REQUIRED') {
        this.state.efficiencyOutcomes.clarification_required += 1;
      } else if (params.executionMode === 'external_ai') {
        this.state.efficiencyOutcomes.generative_ai += 1;
      } else if (params.executionMode === 'local') {
        this.state.efficiencyOutcomes.local_refinement += 1;
      }
    }
    if (params.executionMode === 'local') {
      this.state.executionCounts.local += 1;
      this.state.localResultsCount += 1;
    } else if (params.executionMode === 'external_ai') {
      this.state.executionCounts.externalAi += 1;
      if (params.succeeded) {
        this.state.externalResultsDelivered += 1;
      }
    }
    if (params.externalResultRejected) {
      this.state.externalResultsRejected += 1;
    }
    if (params.language) {
      this.state.languageCounts[params.language] += 1;
    }
    if (params.fallbackUsed) {
      this.state.localFallbackCount += 1;
    }
    if (Array.isArray(params.validationIssueKinds) && params.validationIssueKinds.length > 0) {
      this.state.validationFailureCount += 1;
      if (params.validationIssueKinds.some((k) => /constraint|negative|number|length|language|script/i.test(k))) {
        this.state.constraintFailureCount += 1;
      }
    }
  }

  /** Records a standalone BIVIA-assisted decision outcome (never consumes generation allowance). */
  recordEfficiencyOutcome(outcome: RefinementEfficiencyOutcome): void {
    this.state.efficiencyOutcomes[outcome] += 1;
  }

  /** Records an admin diagnostic invocation separately from customer submission totals. */
  recordAdminDiagnostic(): void {
    this.state.adminDiagnosticsCount += 1;
  }

  /**
   * Server-authoritative provider attempt outcome.
   * Unknown provider-reported usage stays null — never converted to fake 0.
   */
  recordProviderOutcome(params: {
    provider: 'cloudflare' | 'groq';
    ok: boolean;
    inputTokens: number | null;
    outputTokens: number | null;
    reasoningTokens?: number | null;
    inputTokensSource?: 'provider_reported' | 'estimated' | 'none';
    outputTokensSource?: 'provider_reported' | 'estimated' | 'none';
    quotaUnits?: number | null;
    estimatedCostInr?: number;
  }): void {
    const bucket = this.state.providerDetails[params.provider];
    this.state.externalProviderAttempts += 1;
    if (params.provider === 'cloudflare') {
      if (params.ok) this.state.providerAttempts.cloudflareSuccess += 1;
      else this.state.providerAttempts.cloudflareFailed += 1;
    } else {
      if (params.ok) this.state.providerAttempts.groqSuccess += 1;
      else this.state.providerAttempts.groqFailed += 1;
    }

    if (params.provider === 'cloudflare' && typeof params.quotaUnits === 'number' && params.quotaUnits >= 0) {
      bucket.estimatedNeurons = addNullable(bucket.estimatedNeurons, params.quotaUnits);
    }

    const hasKnownInput = typeof params.inputTokens === 'number' && params.inputTokens >= 0;
    const hasKnownOutput = typeof params.outputTokens === 'number' && params.outputTokens >= 0;
    if (!hasKnownInput && !hasKnownOutput) {
      bucket.attemptsWithUnknownUsage += 1;
    }

    if (params.ok) {
      bucket.successCount += 1;
      this.state.tokenTotals.externalRefinementsCounted += 1;
      const inputReported = hasKnownInput && params.inputTokensSource === 'provider_reported';
      const outputReported = hasKnownOutput && params.outputTokensSource === 'provider_reported';
      if (inputReported || outputReported) {
        this.state.tokenTotals.externalRefinementsWithReportedTokens += 1;
      } else if (hasKnownInput || hasKnownOutput) {
        this.state.tokenTotals.externalRefinementsEstimatedOnly += 1;
      } else {
        this.state.tokenTotals.externalRefinementsUnknownTokens += 1;
      }
      if (hasKnownInput) {
        if (params.inputTokensSource === 'provider_reported') {
          bucket.inputTokensReported = addNullable(bucket.inputTokensReported, params.inputTokens);
          this.state.tokenTotals.externalInputActual += params.inputTokens!;
        } else {
          bucket.inputTokensEstimated = addNullable(bucket.inputTokensEstimated, params.inputTokens);
          this.state.tokenTotals.externalInputEstimated += params.inputTokens!;
        }
      }
      if (hasKnownOutput) {
        if (params.outputTokensSource === 'provider_reported') {
          bucket.outputTokensReported = addNullable(bucket.outputTokensReported, params.outputTokens);
          this.state.tokenTotals.externalOutputActual += params.outputTokens!;
        } else {
          bucket.outputTokensEstimated = addNullable(bucket.outputTokensEstimated, params.outputTokens);
          this.state.tokenTotals.externalOutputEstimated += params.outputTokens!;
        }
      }
      if (typeof params.reasoningTokens === 'number' && params.reasoningTokens >= 0) {
        bucket.reasoningTokensReported = addNullable(bucket.reasoningTokensReported, params.reasoningTokens);
      }
      if (typeof params.estimatedCostInr === 'number' && params.estimatedCostInr >= 0) {
        this.state.estimatedOperatingCostInr += params.estimatedCostInr;
      }
    } else {
      bucket.failedCount += 1;
      if (hasKnownInput) {
        bucket.failedInputTokensEstimated = addNullable(bucket.failedInputTokensEstimated, params.inputTokens);
      }
      if (hasKnownOutput) {
        bucket.failedOutputTokensEstimated = addNullable(bucket.failedOutputTokensEstimated, params.outputTokens);
      }
      if (typeof params.reasoningTokens === 'number' && params.reasoningTokens >= 0) {
        bucket.reasoningTokensReported = addNullable(bucket.reasoningTokensReported, params.reasoningTokens);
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
    const externalAiProcessingRatioPct =
      totalExecutions > 0
        ? Math.round((this.state.executionCounts.externalAi / totalExecutions) * 1000) / 10
        : null;
    const reportedRefCount = this.state.tokenTotals.externalRefinementsWithReportedTokens;
    const estimatedRefCount = this.state.tokenTotals.externalRefinementsEstimatedOnly;
    const totalReportedTokens =
      this.state.tokenTotals.externalInputActual + this.state.tokenTotals.externalOutputActual;
    const totalEstimatedTokens =
      this.state.tokenTotals.externalInputEstimated + this.state.tokenTotals.externalOutputEstimated;

    const totalOutcomes =
      this.state.efficiencyOutcomes.already_clear +
      this.state.efficiencyOutcomes.local_refinement +
      this.state.efficiencyOutcomes.bivia_decision +
      this.state.efficiencyOutcomes.generative_ai +
      this.state.efficiencyOutcomes.clarification_required;
    const localOnlyOutcomes =
      this.state.efficiencyOutcomes.already_clear +
      this.state.efficiencyOutcomes.local_refinement +
      this.state.efficiencyOutcomes.clarification_required;

    // Stage 2A.7C: avgTokensPerMeasuredRefinement strictly averages ONLY provider-reported tokens.
    // Estimated tokens are NEVER blended into measured usage metrics.
    const avgTokensPerMeasuredRefinement =
      reportedRefCount > 0 ? Math.round(totalReportedTokens / reportedRefCount) : null;
    const avgTokensEstimatedFallback =
      estimatedRefCount > 0 ? Math.round(totalEstimatedTokens / estimatedRefCount) : null;
    const avgTokensPerRefinement = avgTokensPerMeasuredRefinement;

    return {
      sinceIso: this.state.sinceIso,
      persistenceMode: 'session_only_pending_migration' as const,
      containsPromptContent: false as const,
      totalSubmissions: this.state.totalSubmissions,
      successfulRefinements: this.state.successfulRefinements,
      externalProviderAttempts: this.state.externalProviderAttempts,
      externalResultsDelivered: this.state.externalResultsDelivered,
      externalResultsRejected: this.state.externalResultsRejected,
      localResultsCount: this.state.localResultsCount,
      adminDiagnosticsCount: this.state.adminDiagnosticsCount,
      localFallbackCount: this.state.localFallbackCount,
      validationFailureCount: this.state.validationFailureCount,
      constraintFailureCount: this.state.constraintFailureCount,
      routingDecisions: { ...this.state.routingDecisions },
      efficiencyOutcomes: { ...this.state.efficiencyOutcomes },
      executionCounts: { ...this.state.executionCounts },
      localProcessingRatioPct,
      externalAiProcessingRatioPct,
      externalGenerationRatioPct:
        totalOutcomes > 0
          ? Math.round((this.state.efficiencyOutcomes.generative_ai / totalOutcomes) * 1000) / 10
          : null,
      biviaDecisionRatioPct:
        totalOutcomes > 0
          ? Math.round((this.state.efficiencyOutcomes.bivia_decision / totalOutcomes) * 1000) / 10
          : null,
      localOutcomeRatioPct:
        totalOutcomes > 0 ? Math.round((localOnlyOutcomes / totalOutcomes) * 1000) / 10 : null,
      providerAttempts: { ...this.state.providerAttempts },
      providerDetails: {
        cloudflare: { ...this.state.providerDetails.cloudflare },
        groq: { ...this.state.providerDetails.groq },
      },
      tokenTotals: { ...this.state.tokenTotals },
      avgTokensPerExternalRefinement: avgTokensPerMeasuredRefinement,
      avgTokensPerMeasuredRefinement,
      avgTokensEstimatedFallback,
      avgTokensPerRefinement,
      tokenOverheadComparison: {
        baselineAvgSystemTokens: 846,
        currentAvgSystemTokens: 231,
        estimatedReductionPct: 72.7,
        source: 'measured_stage2a6_instruction_benchmark' as const,
      },
      measuredUsage: {
        source: 'server_authoritative_runtime_counters' as const,
        totalOutcomes,
        localOnlyOutcomes,
        biviaDecisionOutcomes: this.state.efficiencyOutcomes.bivia_decision,
        generativeAiOutcomes: this.state.efficiencyOutcomes.generative_ai,
        externalProviderAttempts: this.state.externalProviderAttempts,
        externalResultsDelivered: this.state.externalResultsDelivered,
        externalResultsRejected: this.state.externalResultsRejected,
        adminDiagnosticsCount: this.state.adminDiagnosticsCount,
        externalInputReported: this.state.tokenTotals.externalInputActual,
        externalOutputReported: this.state.tokenTotals.externalOutputActual,
        externalRefinementsCounted: reportedRefCount,
        externalRefinementsWithReportedTokens: reportedRefCount,
        externalRefinementsEstimatedOnly: estimatedRefCount,
        externalRefinementsUnknownTokens: this.state.tokenTotals.externalRefinementsUnknownTokens,
        avgTokensPerRefinement: avgTokensPerMeasuredRefinement,
        avgTokensPerMeasuredRefinement,
        operatingCostInr: null as number | null,
        operatingCostStatus: 'not_connected_billing_ledger' as const,
      },
      estimatedSavings: {
        source: 'estimated_offline_benchmark_not_billing' as const,
        baselineAvgSystemTokens: 846,
        currentAvgSystemTokens: 231,
        estimatedInstructionReductionPct: 72.7,
        estimatedExternalInputTokens: this.state.tokenTotals.externalInputEstimated,
        estimatedExternalOutputTokens: this.state.tokenTotals.externalOutputEstimated,
        avgTokensEstimatedFallback,
        note: 'Estimated token values and reductions are strictly separate from provider-reported billing consumption.',
      },
      // Never fabricate operating cost when billing ledger is unconnected.
      estimatedOperatingCostInr: null as number | null,
      serverAuthoritativeUsage: {
        totalSubmissions: this.state.totalSubmissions,
        successfulRefinements: this.state.successfulRefinements,
        externalProviderAttempts: this.state.externalProviderAttempts,
        externalResultsDelivered: this.state.externalResultsDelivered,
        externalResultsRejected: this.state.externalResultsRejected,
        localResultsCount: this.state.localResultsCount,
        adminDiagnosticsCount: this.state.adminDiagnosticsCount,
        localFallbackCount: this.state.localFallbackCount,
        validationFailureCount: this.state.validationFailureCount,
        constraintFailureCount: this.state.constraintFailureCount,
        providerDetails: {
          cloudflare: { ...this.state.providerDetails.cloudflare },
          groq: { ...this.state.providerDetails.groq },
        },
      },
      clientReportedEngagement: { ...this.state.engagement },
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
 * Verifies whether an email address matches process.env.ADMIN_EMAILS
 * (comma-separated, case-insensitive). Fails closed when unset or empty.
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

/**
 * Strict administrator authorization gate (Stage 2A.6.1).
 * Requires BOTH verified email ownership (email_verified === true from Firebase ID token)
 * AND membership in the server-side ADMIN_EMAILS allowlist.
 * Fails closed whenever email_verified is false/missing or ADMIN_EMAILS is unset.
 */
export function isVerifiedAdminUser(
  user?: { email?: string | null; email_verified?: boolean | null } | null
): boolean {
  if (!user || user.email_verified !== true) return false;
  return isAuthorizedAdminEmail(user.email);
}

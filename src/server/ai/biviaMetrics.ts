// Separate session-only, privacy-safe usage accounting for Articul8 BIVIA (Stage 2A.6.4).
// STRICT INVARIANTS:
// - Kept strictly separate from Cloudflare/Groq generative refinement usage and customer allowances.
// - Never stores prompt text, decision context, raw provider responses, or credentials.
// - Never treats 0 output tokens as 0 consumption; enforces documented 1,000 billable-token floor.
// - Session-only until Stage 2A.7 persistent per-provider accounting tables are implemented.

import { BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST } from './biviaConfig.ts';

export type BiviaDecisionType = 'boolean' | 'choice' | 'score' | 'multi_select' | 'batch';

export type BiviaOutcomeKind =
  | 'succeeded'
  | 'abstained'
  | 'low_confidence'
  | 'failed'
  | 'blocked_guardrail';

export type BiviaFailureCategory =
  | 'none'
  | 'auth_error'
  | 'rate_limited'
  | 'timeout'
  | 'network_error'
  | 'malformed_response'
  | 'http_error'
  | 'guardrail_blocked';

export interface BiviaUsageRecordInput {
  decisionType: BiviaDecisionType;
  outcome: BiviaOutcomeKind;
  failureCategory?: BiviaFailureCategory;
  inputTokensReported: number | null;
  billableTokensReported: number | null;
  /** True when the request reached BIVIA (or attempted to) and may consume quota. */
  consumedRequestAttempt: boolean;
  confidence: number | null;
  durationMs: number;
  now?: Date;
}

/**
 * Integration contract for Stage 2A.7 persistent per-provider accounting.
 * Currently backed by in-memory session storage only.
 */
export interface BiviaPersistentAccountingSink {
  record(entry: {
    dayKey: string;
    provider: 'bivia';
    decisionType: BiviaDecisionType;
    outcome: BiviaOutcomeKind;
    failureCategory: BiviaFailureCategory;
    inputTokensReported: number | null;
    billableTokensReported: number | null;
    billableTokensEffective: number;
    confidence: number | null;
    durationMs: number;
  }): void | Promise<void>;
}

interface BiviaDailyBucket {
  dayKey: string;
  requestsAttempted: number;
  requestsReserved: number;
  billableTokensReserved: number;
  billableTokensEffective: number;
  inputTokensReported: number | null;
  billableTokensReported: number | null;
  unknownTokenCount: number;
}

interface BiviaMetricsState {
  sinceIso: string;
  daily: BiviaDailyBucket;
  byDecisionType: Record<BiviaDecisionType, number>;
  byOutcome: Record<BiviaOutcomeKind, number>;
  byFailureCategory: Record<Exclude<BiviaFailureCategory, 'none'>, number>;
  abstentionCount: number;
  lowConfidenceCount: number;
  confidenceSum: number;
  confidenceCount: number;
  durationSumMs: number;
  durationCount: number;
  lastOutcome: BiviaOutcomeKind | null;
  lastFailureCategory: BiviaFailureCategory | null;
  lastDecisionAtIso: string | null;
}

function getUtcDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function addNullable(current: number | null, delta: number | null): number | null {
  if (typeof delta !== 'number' || !Number.isFinite(delta) || delta < 0) return current;
  return (current ?? 0) + delta;
}

function createEmptyDailyBucket(dayKey: string): BiviaDailyBucket {
  return {
    dayKey,
    requestsAttempted: 0,
    requestsReserved: 0,
    billableTokensReserved: 0,
    billableTokensEffective: 0,
    inputTokensReported: null,
    billableTokensReported: null,
    unknownTokenCount: 0,
  };
}

function createInitialState(now: Date = new Date()): BiviaMetricsState {
  return {
    sinceIso: now.toISOString(),
    daily: createEmptyDailyBucket(getUtcDayKey(now)),
    byDecisionType: {
      boolean: 0,
      choice: 0,
      score: 0,
      multi_select: 0,
      batch: 0,
    },
    byOutcome: {
      succeeded: 0,
      abstained: 0,
      low_confidence: 0,
      failed: 0,
      blocked_guardrail: 0,
    },
    byFailureCategory: {
      auth_error: 0,
      rate_limited: 0,
      timeout: 0,
      network_error: 0,
      malformed_response: 0,
      http_error: 0,
      guardrail_blocked: 0,
    },
    abstentionCount: 0,
    lowConfidenceCount: 0,
    confidenceSum: 0,
    confidenceCount: 0,
    durationSumMs: 0,
    durationCount: 0,
    lastOutcome: null,
    lastFailureCategory: null,
    lastDecisionAtIso: null,
  };
}

export class BiviaMetricsCollector {
  private state: BiviaMetricsState = createInitialState();
  private sink: BiviaPersistentAccountingSink | null = null;

  /** Hook for Stage 2A.7 persistent DB sink without altering callers. */
  setPersistentSink(sink: BiviaPersistentAccountingSink | null): void {
    this.sink = sink;
  }

  private rollDayIfNeeded(now: Date = new Date()): void {
    const key = getUtcDayKey(now);
    if (this.state.daily.dayKey !== key) {
      this.state.daily = createEmptyDailyBucket(key);
    }
  }

  getDailyUsage(now: Date = new Date()): {
    dayKey: string;
    requestsUsed: number;
    billableTokensUsed: number;
  } {
    this.rollDayIfNeeded(now);
    return {
      dayKey: this.state.daily.dayKey,
      requestsUsed: this.state.daily.requestsAttempted + this.state.daily.requestsReserved,
      billableTokensUsed:
        this.state.daily.billableTokensEffective + this.state.daily.billableTokensReserved,
    };
  }

  /** Reserves conservative billable budget before calling BIVIA (min 1,000 tokens). */
  reserve(estimatedBillableTokens: number, now: Date = new Date()): {
    reservationTokens: number;
    dayKey: string;
  } {
    this.rollDayIfNeeded(now);
    const reservationTokens = Math.max(
      BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
      Math.ceil(Number.isFinite(estimatedBillableTokens) ? estimatedBillableTokens : 0)
    );
    this.state.daily.requestsReserved += 1;
    this.state.daily.billableTokensReserved += reservationTokens;
    return { reservationTokens, dayKey: this.state.daily.dayKey };
  }

  /**
   * Reconciles a reservation and records privacy-safe decision metadata.
   * Never treats 0 output tokens as 0 consumption — effective billable tokens
   * always enforce the documented 1,000-token minimum per executed request.
   */
  record(input: BiviaUsageRecordInput, reservationTokens = 0): void {
    const now = input.now ?? new Date();
    this.rollDayIfNeeded(now);

    if (reservationTokens > 0) {
      this.state.daily.requestsReserved = Math.max(0, this.state.daily.requestsReserved - 1);
      this.state.daily.billableTokensReserved = Math.max(
        0,
        this.state.daily.billableTokensReserved - reservationTokens
      );
    }

    const failureCategory: BiviaFailureCategory = input.failureCategory ?? 'none';
    const hasReportedBillable =
      typeof input.billableTokensReported === 'number' &&
      Number.isFinite(input.billableTokensReported) &&
      input.billableTokensReported >= 0;
    const hasReportedInput =
      typeof input.inputTokensReported === 'number' &&
      Number.isFinite(input.inputTokensReported) &&
      input.inputTokensReported >= 0;

    // Effective billable tokens for an executed request: never < 1,000 floor.
    const effectiveBillable = input.consumedRequestAttempt
      ? Math.max(
          BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
          hasReportedBillable
            ? Math.ceil(input.billableTokensReported!)
            : hasReportedInput
              ? Math.ceil(input.inputTokensReported!)
              : Math.ceil(reservationTokens || BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST)
        )
      : 0;

    if (input.consumedRequestAttempt) {
      this.state.daily.requestsAttempted += 1;
      this.state.daily.billableTokensEffective += effectiveBillable;
      if (hasReportedInput) {
        this.state.daily.inputTokensReported = addNullable(
          this.state.daily.inputTokensReported,
          Math.ceil(input.inputTokensReported!)
        );
      }
      if (hasReportedBillable) {
        this.state.daily.billableTokensReported = addNullable(
          this.state.daily.billableTokensReported,
          Math.ceil(input.billableTokensReported!)
        );
      }
      if (!hasReportedInput && !hasReportedBillable) {
        this.state.daily.unknownTokenCount += 1;
      }
    }

    this.state.byDecisionType[input.decisionType] += 1;
    this.state.byOutcome[input.outcome] += 1;
    if (failureCategory !== 'none') {
      this.state.byFailureCategory[failureCategory] += 1;
    }
    if (input.outcome === 'abstained') this.state.abstentionCount += 1;
    if (input.outcome === 'low_confidence') this.state.lowConfidenceCount += 1;

    if (typeof input.confidence === 'number' && Number.isFinite(input.confidence)) {
      this.state.confidenceSum += input.confidence;
      this.state.confidenceCount += 1;
    }
    if (Number.isFinite(input.durationMs) && input.durationMs >= 0) {
      this.state.durationSumMs += input.durationMs;
      this.state.durationCount += 1;
    }

    this.state.lastOutcome = input.outcome;
    this.state.lastFailureCategory = failureCategory;
    this.state.lastDecisionAtIso = now.toISOString();

    if (this.sink) {
      try {
        void this.sink.record({
          dayKey: this.state.daily.dayKey,
          provider: 'bivia',
          decisionType: input.decisionType,
          outcome: input.outcome,
          failureCategory,
          inputTokensReported: hasReportedInput ? Math.ceil(input.inputTokensReported!) : null,
          billableTokensReported: hasReportedBillable
            ? Math.ceil(input.billableTokensReported!)
            : null,
          billableTokensEffective: effectiveBillable,
          confidence:
            typeof input.confidence === 'number' && Number.isFinite(input.confidence)
              ? input.confidence
              : null,
          durationMs: Math.max(0, Math.round(input.durationMs)),
        });
      } catch {
        // Sink errors must never disrupt runtime request handling.
      }
    }
  }

  getSnapshot(now: Date = new Date()) {
    this.rollDayIfNeeded(now);
    const avgConfidence =
      this.state.confidenceCount > 0
        ? Math.round((this.state.confidenceSum / this.state.confidenceCount) * 1000) / 1000
        : null;
    const avgDurationMs =
      this.state.durationCount > 0
        ? Math.round(this.state.durationSumMs / this.state.durationCount)
        : null;

    return {
      sinceIso: this.state.sinceIso,
      persistenceMode: 'session_only_pending_stage2a7' as const,
      containsPromptContent: false as const,
      separateFromGenerationUsage: true as const,
      minBillableTokensPerRequest: BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
      daily: {
        dayKey: this.state.daily.dayKey,
        requestsAttempted: this.state.daily.requestsAttempted,
        requestsReserved: this.state.daily.requestsReserved,
        billableTokensEffective: this.state.daily.billableTokensEffective,
        billableTokensReserved: this.state.daily.billableTokensReserved,
        inputTokensReported: this.state.daily.inputTokensReported,
        billableTokensReported: this.state.daily.billableTokensReported,
        unknownTokenCount: this.state.daily.unknownTokenCount,
        usageSource:
          this.state.daily.billableTokensReported !== null
            ? ('provider_reported_with_1000_floor' as const)
            : ('estimated_with_1000_floor' as const),
      },
      byDecisionType: { ...this.state.byDecisionType },
      byOutcome: { ...this.state.byOutcome },
      byFailureCategory: { ...this.state.byFailureCategory },
      abstentionCount: this.state.abstentionCount,
      lowConfidenceCount: this.state.lowConfidenceCount,
      avgConfidence,
      avgDurationMs,
      lastOutcome: this.state.lastOutcome,
      lastFailureCategory: this.state.lastFailureCategory,
      lastDecisionAtIso: this.state.lastDecisionAtIso,
    };
  }

  resetForTests(): void {
    this.state = createInitialState();
    this.sink = null;
  }
}

export const defaultBiviaMetrics = new BiviaMetricsCollector();

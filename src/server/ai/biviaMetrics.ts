// Restart-safe, privacy-safe usage accounting for Articul8 BIVIA (Stage 2A.6.4 + 2A.7B).
// STRICT INVARIANTS:
// - Kept strictly separate from Cloudflare/Groq generative refinement usage and customer allowances.
// - Never stores prompt text, decision context, raw provider responses, or credentials.
// - Never treats 0 output tokens as 0 consumption; enforces documented 1,000 billable-token floor.
// - Persists strictly numeric counters & reservations atomically to disk when configured,
//   so reservations and limits survive process restarts pending Stage 2A.7 PostgreSQL migration.

import fs from 'node:fs';
import path from 'node:path';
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
 * Integration contract for Stage 2A.7 persistent PostgreSQL accounting.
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

interface BiviaConfidenceBuckets {
  high: number; // >= 0.85
  medium: number; // 0.70 .. <0.85
  low: number; // < 0.70
  unknown: number;
}

interface BiviaMetricsState {
  schemaVersion: 2;
  sinceIso: string;
  daily: BiviaDailyBucket;
  cumulative: {
    requestsAttempted: number;
    requestsReserved: number;
    billableTokensReserved: number;
    billableTokensEffective: number;
    inputTokensReported: number | null;
    billableTokensReported: number | null;
    reconciledProviderCalls: number;
    reconciledFloorAdjustments: number;
    lastReconciledDeltaTokens: number | null;
  };
  byDecisionType: Record<BiviaDecisionType, number>;
  byOutcome: Record<BiviaOutcomeKind, number>;
  byFailureCategory: Record<Exclude<BiviaFailureCategory, 'none'>, number>;
  abstentionCount: number;
  lowConfidenceCount: number;
  confidenceSum: number;
  confidenceCount: number;
  confidenceBuckets: BiviaConfidenceBuckets;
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
    schemaVersion: 2,
    sinceIso: now.toISOString(),
    daily: createEmptyDailyBucket(getUtcDayKey(now)),
    cumulative: {
      requestsAttempted: 0,
      requestsReserved: 0,
      billableTokensReserved: 0,
      billableTokensEffective: 0,
      inputTokensReported: null,
      billableTokensReported: null,
      reconciledProviderCalls: 0,
      reconciledFloorAdjustments: 0,
      lastReconciledDeltaTokens: null,
    },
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
    confidenceBuckets: {
      high: 0,
      medium: 0,
      low: 0,
      unknown: 0,
    },
    durationSumMs: 0,
    durationCount: 0,
    lastOutcome: null,
    lastFailureCategory: null,
    lastDecisionAtIso: null,
  };
}

function isNonNegNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function hydrateState(raw: unknown): BiviaMetricsState | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Partial<BiviaMetricsState>;
  if (parsed.schemaVersion !== 2 || !parsed.daily || !parsed.cumulative) return null;
  if (typeof parsed.daily.dayKey !== 'string' || !isNonNegNum(parsed.daily.requestsAttempted)) {
    return null;
  }
  const base = createInitialState();
  return {
    ...base,
    ...parsed,
    daily: { ...base.daily, ...parsed.daily },
    cumulative: { ...base.cumulative, ...parsed.cumulative },
    byDecisionType: { ...base.byDecisionType, ...(parsed.byDecisionType ?? {}) },
    byOutcome: { ...base.byOutcome, ...(parsed.byOutcome ?? {}) },
    byFailureCategory: { ...base.byFailureCategory, ...(parsed.byFailureCategory ?? {}) },
    confidenceBuckets: { ...base.confidenceBuckets, ...(parsed.confidenceBuckets ?? {}) },
  };
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

export interface BiviaMetricsCollectorOptions {
  /** Optional file path for restart-safe numeric state persistence (zero prompt content). */
  stateFilePath?: string | null;
}

export class BiviaMetricsCollector {
  private state: BiviaMetricsState = createInitialState();
  private sink: BiviaPersistentAccountingSink | null = null;
  private readonly stateFilePath: string | null;

  constructor(options: BiviaMetricsCollectorOptions = {}) {
    this.stateFilePath = options.stateFilePath ?? null;
    if (this.stateFilePath) {
      this.loadFromDisk();
    }
  }

  private loadFromDisk(): void {
    if (!this.stateFilePath) return;
    try {
      if (!fs.existsSync(this.stateFilePath)) return;
      const content = fs.readFileSync(this.stateFilePath, 'utf8');
      const hydrated = hydrateState(JSON.parse(content));
      if (hydrated) {
        this.state = hydrated;
      }
    } catch {
      // Fail safely to fresh in-memory state if snapshot file is unreadable/corrupt.
    }
  }

  private persistToDisk(): void {
    if (!this.stateFilePath) return;
    try {
      atomicWriteJson(this.stateFilePath, this.state);
    } catch {
      // Never crash request handling on disk write error.
    }
  }

  /** Hook for Stage 2A.7 persistent DB sink without altering callers. */
  setPersistentSink(sink: BiviaPersistentAccountingSink | null): void {
    this.sink = sink;
  }

  private rollDayIfNeeded(now: Date = new Date()): void {
    const key = getUtcDayKey(now);
    if (this.state.daily.dayKey !== key) {
      this.state.daily = createEmptyDailyBucket(key);
      this.persistToDisk();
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
    this.state.cumulative.requestsReserved += 1;
    this.state.cumulative.billableTokensReserved += reservationTokens;
    this.persistToDisk();
    return { reservationTokens, dayKey: this.state.daily.dayKey };
  }

  /**
   * Reconciles a reservation against provider-reported usage and persists atomically.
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
      this.state.cumulative.requestsReserved = Math.max(
        0,
        this.state.cumulative.requestsReserved - 1
      );
      this.state.cumulative.billableTokensReserved = Math.max(
        0,
        this.state.cumulative.billableTokensReserved - reservationTokens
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

    const rawProviderCount = hasReportedBillable
      ? Math.ceil(input.billableTokensReported!)
      : hasReportedInput
        ? Math.ceil(input.inputTokensReported!)
        : null;

    // Effective billable tokens for an executed request: never < 1,000 floor.
    const effectiveBillable = input.consumedRequestAttempt
      ? Math.max(
          BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
          rawProviderCount ?? Math.ceil(reservationTokens || BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST)
        )
      : 0;

    if (input.consumedRequestAttempt) {
      this.state.daily.requestsAttempted += 1;
      this.state.daily.billableTokensEffective += effectiveBillable;
      this.state.cumulative.requestsAttempted += 1;
      this.state.cumulative.billableTokensEffective += effectiveBillable;

      if (hasReportedInput) {
        const roundedIn = Math.ceil(input.inputTokensReported!);
        this.state.daily.inputTokensReported = addNullable(
          this.state.daily.inputTokensReported,
          roundedIn
        );
        this.state.cumulative.inputTokensReported = addNullable(
          this.state.cumulative.inputTokensReported,
          roundedIn
        );
      }
      if (hasReportedBillable) {
        const roundedBillable = Math.ceil(input.billableTokensReported!);
        this.state.daily.billableTokensReported = addNullable(
          this.state.daily.billableTokensReported,
          roundedBillable
        );
        this.state.cumulative.billableTokensReported = addNullable(
          this.state.cumulative.billableTokensReported,
          roundedBillable
        );
      }
      if (!hasReportedInput && !hasReportedBillable) {
        this.state.daily.unknownTokenCount += 1;
      } else {
        this.state.cumulative.reconciledProviderCalls += 1;
      }
      if (rawProviderCount !== null && rawProviderCount < BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST) {
        this.state.cumulative.reconciledFloorAdjustments += 1;
      }
      if (reservationTokens > 0) {
        this.state.cumulative.lastReconciledDeltaTokens = effectiveBillable - reservationTokens;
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
      if (input.confidence >= 0.85) this.state.confidenceBuckets.high += 1;
      else if (input.confidence >= 0.7) this.state.confidenceBuckets.medium += 1;
      else this.state.confidenceBuckets.low += 1;
    } else if (input.consumedRequestAttempt) {
      this.state.confidenceBuckets.unknown += 1;
    }

    if (Number.isFinite(input.durationMs) && input.durationMs >= 0) {
      this.state.durationSumMs += input.durationMs;
      this.state.durationCount += 1;
    }

    this.state.lastOutcome = input.outcome;
    this.state.lastFailureCategory = failureCategory;
    this.state.lastDecisionAtIso = now.toISOString();

    this.persistToDisk();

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

  getSnapshot(
    now: Date = new Date(),
    allocationConfig?: { totalAllocationTokens?: number | null; allocationExpiresAtIso?: string | null }
  ) {
    this.rollDayIfNeeded(now);
    const avgConfidence =
      this.state.confidenceCount > 0
        ? Math.round((this.state.confidenceSum / this.state.confidenceCount) * 1000) / 1000
        : null;
    const avgDurationMs =
      this.state.durationCount > 0
        ? Math.round(this.state.durationSumMs / this.state.durationCount)
        : null;

    const configuredTotal = allocationConfig?.totalAllocationTokens ?? null;
    const committedOrReservedTotal =
      this.state.cumulative.billableTokensEffective + this.state.cumulative.billableTokensReserved;
    const allocationRemainingTokens =
      typeof configuredTotal === 'number' && Number.isFinite(configuredTotal)
        ? Math.max(0, configuredTotal - committedOrReservedTotal)
        : null;

    return {
      sinceIso: this.state.sinceIso,
      persistenceMode: this.stateFilePath
        ? ('file_backed_pending_pg_migration' as const)
        : ('session_only_pending_stage2a7' as const),
      survivesRestart: Boolean(this.stateFilePath),
      containsPromptContent: false as const,
      separateFromGenerationUsage: true as const,
      minBillableTokensPerRequest: BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
      allocation: {
        source: 'project1_server_config_and_ledger' as const,
        configuredTotalTokens: configuredTotal,
        consumedTokensEffective: this.state.cumulative.billableTokensEffective,
        reservedTokens: this.state.cumulative.billableTokensReserved,
        remainingTokens: allocationRemainingTokens,
        expiresAtIso: allocationConfig?.allocationExpiresAtIso ?? null,
      },
      reconciliation: {
        reconciledProviderCalls: this.state.cumulative.reconciledProviderCalls,
        reconciledFloorAdjustments: this.state.cumulative.reconciledFloorAdjustments,
        lastReconciledDeltaTokens: this.state.cumulative.lastReconciledDeltaTokens,
      },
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
      cumulative: {
        requestsAttempted: this.state.cumulative.requestsAttempted,
        requestsReserved: this.state.cumulative.requestsReserved,
        billableTokensEffective: this.state.cumulative.billableTokensEffective,
        billableTokensReserved: this.state.cumulative.billableTokensReserved,
        inputTokensReported: this.state.cumulative.inputTokensReported,
        billableTokensReported: this.state.cumulative.billableTokensReported,
      },
      byDecisionType: { ...this.state.byDecisionType },
      byOutcome: { ...this.state.byOutcome },
      byFailureCategory: { ...this.state.byFailureCategory },
      abstentionCount: this.state.abstentionCount,
      lowConfidenceCount: this.state.lowConfidenceCount,
      avgConfidence,
      confidenceBuckets: { ...this.state.confidenceBuckets },
      avgDurationMs,
      lastOutcome: this.state.lastOutcome,
      lastFailureCategory: this.state.lastFailureCategory,
      lastDecisionAtIso: this.state.lastDecisionAtIso,
    };
  }

  resetForTests(): void {
    this.state = createInitialState();
    this.sink = null;
    if (this.stateFilePath && fs.existsSync(this.stateFilePath)) {
      try {
        fs.unlinkSync(this.stateFilePath);
      } catch {
        // Ignore cleanup errors in tests.
      }
    }
  }
}

const defaultBiviaStateFile =
  process.env.NODE_ENV === 'test'
    ? null
    : (process.env.ACCOUNTING_BIVIA_STATE_FILE || '').trim() ||
      path.resolve(process.cwd(), '.runtime', 'bivia-accounting.json');

export const defaultBiviaMetrics = new BiviaMetricsCollector({
  stateFilePath: defaultBiviaStateFile,
});

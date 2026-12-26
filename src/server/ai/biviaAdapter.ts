// Server-side Articul8 BIVIA decision engine adapter (Stage 2A.6.4).
// Base URL: https://api.articul8.ai/bivia
// Auth: Authorization: Bearer ${A8_API_KEY}
//
// Contract notes:
// - Official docs confirm typed decision endpoints (`POST /boolean`, `POST /choice`,
//   `POST /score`, `POST /set`, and shared-context batching `POST /batch`).
// - Zero generated text output tokens; billed on input_tokens / billable_tokens with
//   a documented 1,000 billable-token minimum floor per request.
// - Strict Zod validation rejects malformed responses safely.
// - Bounded timeout via AbortController. ZERO automatic retries.
// - Redacts A8_API_KEY, Bearer tokens, and raw upstream bodies from all errors/metadata.

import { z } from 'zod';
import {
  BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
  evaluateBiviaEligibility,
  getBiviaConfig,
  type BiviaConfig,
  type BiviaGuardrailReason,
} from './biviaConfig.ts';
import {
  defaultBiviaMetrics,
  type BiviaDecisionType,
  type BiviaFailureCategory,
  type BiviaMetricsCollector,
} from './biviaMetrics.ts';
import {
  getUtcDayKey,
  getUtcPeriodKey,
  isPostgresDurableAccountingFlagEnabled,
  resolveBiviaAllocationKey,
  type DurableAccountingStore,
} from './durableAccounting.ts';

export type BiviaFetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

const BIVIA_USAGE_SCHEMA = z
  .object({
    input_tokens: z.number().finite().nonnegative().optional(),
    billable_tokens: z.number().finite().nonnegative().optional(),
    output_tokens: z.number().finite().nonnegative().optional(),
  })
  .partial();

const BIVIA_BASE_RESPONSE_FIELDS = {
  status: z.enum(['answered', 'abstained']),
  model: z.string().min(1).max(120).optional(),
  probability: z.number().finite().min(0).max(1).nullable().optional(),
  confidence: z.number().finite().min(0).max(1).nullable().optional(),
  distribution: z.record(z.string(), z.number().finite().min(0).max(1)).optional(),
  abstain_reason: z.string().max(400).nullable().optional(),
  usage: BIVIA_USAGE_SCHEMA.optional(),
  input_tokens: z.number().finite().nonnegative().optional(),
  billable_tokens: z.number().finite().nonnegative().optional(),
};

const BIVIA_BOOLEAN_RESPONSE_SCHEMA = z.object({
  ...BIVIA_BASE_RESPONSE_FIELDS,
  type: z.literal('boolean').optional(),
  value: z.union([z.enum(['yes', 'no']), z.boolean(), z.null()]),
});

const BIVIA_CHOICE_RESPONSE_SCHEMA = z.object({
  ...BIVIA_BASE_RESPONSE_FIELDS,
  type: z.literal('choice').optional(),
  value: z.string().nullable(),
});

const BIVIA_SCORE_RESPONSE_SCHEMA = z.object({
  ...BIVIA_BASE_RESPONSE_FIELDS,
  type: z.literal('score').optional(),
  value: z.number().finite().nullable(),
});

const BIVIA_MULTI_SELECT_RESPONSE_SCHEMA = z.object({
  ...BIVIA_BASE_RESPONSE_FIELDS,
  type: z.enum(['set', 'multi_select']).optional(),
  value: z.array(z.string()).nullable(),
});

const BIVIA_BATCH_ITEM_RESPONSE_SCHEMA = z.object({
  id: z.string().min(1).max(120).optional(),
  type: z.enum(['boolean', 'choice', 'score', 'set', 'multi_select']),
  status: z.enum(['answered', 'abstained']),
  value: z.union([z.boolean(), z.string(), z.number().finite(), z.array(z.string()), z.null()]),
  probability: z.number().finite().min(0).max(1).nullable().optional(),
  confidence: z.number().finite().min(0).max(1).nullable().optional(),
  distribution: z.record(z.string(), z.number().finite().min(0).max(1)).optional(),
  abstain_reason: z.string().max(400).nullable().optional(),
});

const BIVIA_BATCH_RESPONSE_SCHEMA = z.object({
  model: z.string().min(1).max(120).optional(),
  decisions: z.array(BIVIA_BATCH_ITEM_RESPONSE_SCHEMA).min(1).optional(),
  results: z.array(BIVIA_BATCH_ITEM_RESPONSE_SCHEMA).min(1).optional(),
  usage: BIVIA_USAGE_SCHEMA.optional(),
  input_tokens: z.number().finite().nonnegative().optional(),
  billable_tokens: z.number().finite().nonnegative().optional(),
});

export interface BiviaBatchQuestion {
  id: string;
  type: 'boolean' | 'choice' | 'score' | 'multi_select';
  question: string;
  options?: string[];
  min?: number;
  max?: number;
  allowAbstain?: boolean;
}

export interface BiviaNormalizedDecision<T = boolean | string | number | string[] | null> {
  id?: string;
  type: 'boolean' | 'choice' | 'score' | 'multi_select';
  status: 'answered' | 'abstained' | 'low_confidence';
  value: T | null;
  confidence: number | null;
  distribution?: Record<string, number>;
  abstainReason?: string | null;
  rawModel?: string;
}

export interface BiviaCallContext {
  isAdmin: boolean;
  explicitBiviaConsent: boolean;
  isCustomerTraffic?: boolean;
  localOnlyMode?: boolean;
  persistentAccountingReady?: boolean;
  requireDurablePostgres?: boolean;
  /** Optional explicit attempt ID for idempotent durable reservation/settlement. */
  attemptId?: string;
  /** Optional explicit allocation identity persisted across reserve/settle/recovery. */
  allocationKey?: string;
  /** Optional numeric user ID (null if omitted). */
  userId?: number | null;
  /** Optional abort signal checked strictly before outbound HTTP dispatch. */
  signal?: AbortSignal;
  /** Optional async cancellation recheck strictly before outbound HTTP dispatch. */
  isCancelled?: () => boolean | Promise<boolean>;
  /** Optional async consent recheck strictly before outbound HTTP dispatch. */
  recheckConsent?: () => boolean | Promise<boolean>;
  /** Optional async eligibility recheck strictly before outbound HTTP dispatch. */
  recheckEligible?: () => boolean | Promise<boolean>;
  now?: Date;
}

export interface BiviaCallResult<T> {
  ok: boolean;
  status: 'answered' | 'abstained' | 'low_confidence' | 'blocked_guardrail' | 'error';
  data: T | null;
  model: string | null;
  confidence: number | null;
  durationMs: number;
  inputTokensReported: number | null;
  billableTokensReported: number | null;
  billableTokensEffective: number;
  /** Clearly notes 0 output tokens never implies 0 billable consumption. */
  outputTokensGenerated: 0;
  guardrailReason?: BiviaGuardrailReason;
  failureCategory?: BiviaFailureCategory;
  errorMessage?: string;
}

/**
 * Removes API keys, Bearer headers, and sensitive tokens from any error string.
 */
export function sanitizeBiviaError(raw: unknown, apiKey?: string): string {
  let msg = raw instanceof Error ? raw.message : String(raw ?? 'Unknown BIVIA error');
  if (apiKey && apiKey.trim().length > 0) {
    msg = msg.split(apiKey.trim()).join('[REDACTED]');
  }
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  msg = msg.replace(/A8_API_KEY\s*=\s*\S+/gi, 'A8_API_KEY=[REDACTED]');
  msg = msg.replace(/BIVIA_TOKENS\s*=\s*\S+/gi, 'BIVIA_TOKENS=[REDACTED]');
  return msg.slice(0, 240);
}

function estimateInputTokensConservative(state: string, extraText: string): number {
  // Conservative Unicode-aware estimate (~1 token per 2.5 chars for mixed English/Tamil)
  const combinedLen = state.length + extraText.length;
  return Math.max(BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST, Math.ceil(combinedLen / 2.5));
}

function extractUsage(payload: {
  usage?: { input_tokens?: number; billable_tokens?: number };
  input_tokens?: number;
  billable_tokens?: number;
}): { inputTokensReported: number | null; billableTokensReported: number | null } {
  const inputRaw = payload.usage?.input_tokens ?? payload.input_tokens;
  const billableRaw = payload.usage?.billable_tokens ?? payload.billable_tokens;
  return {
    inputTokensReported:
      typeof inputRaw === 'number' && Number.isFinite(inputRaw) && inputRaw >= 0
        ? Math.ceil(inputRaw)
        : null,
    billableTokensReported:
      typeof billableRaw === 'number' && Number.isFinite(billableRaw) && billableRaw >= 0
        ? Math.ceil(billableRaw)
        : null,
  };
}

function extractConfidence(payload: {
  confidence?: number | null;
  probability?: number | null;
}): number | null {
  if (typeof payload.confidence === 'number' && Number.isFinite(payload.confidence)) {
    return payload.confidence;
  }
  if (typeof payload.probability === 'number' && Number.isFinite(payload.probability)) {
    return payload.probability;
  }
  return null;
}

export interface BiviaAdapterOptions {
  config?: BiviaConfig;
  metrics?: BiviaMetricsCollector;
  fetchImpl?: BiviaFetchLike;
  durableStore?: DurableAccountingStore;
  /** Optional explicit override for unit tests; defaults strictly to DURABLE_ACCOUNTING_ENABLED === 'true'. */
  durableAccountingEnabled?: boolean;
}

export class BiviaAdapter {
  private readonly getConfig: () => BiviaConfig;
  private readonly metrics: BiviaMetricsCollector;
  private readonly fetchImpl: BiviaFetchLike;
  private readonly durableStore?: DurableAccountingStore;
  private readonly durableAccountingEnabled?: boolean;

  constructor(options: BiviaAdapterOptions = {}) {
    this.getConfig = options.config ? () => options.config! : () => getBiviaConfig();
    this.metrics = options.metrics ?? defaultBiviaMetrics;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.durableStore = options.durableStore;
    this.durableAccountingEnabled = options.durableAccountingEnabled;
  }

  private async executePost<T>(params: {
    endpointPath: string;
    decisionType: BiviaDecisionType;
    body: Record<string, unknown>;
    estimatedInputTokens: number;
    context: BiviaCallContext;
    parseAndNormalize: (
      rawJson: unknown,
      minConfidence: number
    ) =>
      | {
          ok: true;
          outcome: 'succeeded' | 'abstained' | 'low_confidence';
          data: T;
          model: string | null;
          confidence: number | null;
          inputTokensReported: number | null;
          billableTokensReported: number | null;
        }
      | { ok: false; error: string };
  }): Promise<BiviaCallResult<T>> {
    const startedAt = Date.now();
    const config = this.getConfig();
    const now = params.context.now ?? new Date();
    const daily = this.metrics.getDailyUsage(now);

    const eligibility = evaluateBiviaEligibility({
      config,
      isAdmin: params.context.isAdmin,
      explicitBiviaConsent: params.context.explicitBiviaConsent,
      isCustomerTraffic: params.context.isCustomerTraffic,
      localOnlyMode: params.context.localOnlyMode,
      persistentAccountingReady: params.context.persistentAccountingReady,
      requireDurablePostgres: params.context.requireDurablePostgres,
      currentDayRequestsUsed: daily.requestsUsed,
      currentDayBillableTokensUsed: daily.billableTokensUsed,
      estimatedRequestBillableTokens: params.estimatedInputTokens,
      now,
    });

    if (!eligibility.allowed) {
      this.metrics.record({
        decisionType: params.decisionType,
        outcome: 'blocked_guardrail',
        failureCategory: 'guardrail_blocked',
        inputTokensReported: null,
        billableTokensReported: null,
        consumedRequestAttempt: false,
        confidence: null,
        durationMs: Date.now() - startedAt,
        now,
      });
      return {
        ok: false,
        status: 'blocked_guardrail',
        data: null,
        model: null,
        confidence: null,
        durationMs: Date.now() - startedAt,
        inputTokensReported: null,
        billableTokensReported: null,
        billableTokensEffective: 0,
        outputTokensGenerated: 0,
        guardrailReason: eligibility.reason,
        failureCategory: 'guardrail_blocked',
        errorMessage: eligibility.detail,
      };
    }

    // Stage 2A.7F UNCONDITIONAL BIVIA DISPATCH GATE:
    // Requires explicit flag enabled + durable store + verified readiness + committed reservation.
    const durableFlagEnabled =
      this.durableAccountingEnabled !== undefined
        ? this.durableAccountingEnabled
        : isPostgresDurableAccountingFlagEnabled();
    const effectiveStore = this.durableStore;
    const allocKey = resolveBiviaAllocationKey(
      params.context.allocationKey,
      config.allocationExpiresAtIso
    );
    const attemptId =
      params.context.attemptId ??
      `bivia_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const dayKey = getUtcDayKey(now);
    const periodKey = getUtcPeriodKey(now);
    const reserveTokens = Math.max(
      BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
      Math.ceil(params.estimatedInputTokens)
    );
    let durableReserved = false;

    if (!durableFlagEnabled) {
      return {
        ok: false,
        status: 'blocked_guardrail',
        data: null,
        model: null,
        confidence: null,
        durationMs: Date.now() - startedAt,
        inputTokensReported: null,
        billableTokensReported: null,
        billableTokensEffective: 0,
        outputTokensGenerated: 0,
        guardrailReason: 'durable_accounting_unavailable',
        failureCategory: 'guardrail_blocked',
        errorMessage: 'DURABLE_ACCOUNTING_ENABLED is not true — BIVIA dispatch blocked.',
      };
    }

    if (!effectiveStore) {
      return {
        ok: false,
        status: 'blocked_guardrail',
        data: null,
        model: null,
        confidence: null,
        durationMs: Date.now() - startedAt,
        inputTokensReported: null,
        billableTokensReported: null,
        billableTokensEffective: 0,
        outputTokensGenerated: 0,
        guardrailReason: 'durable_accounting_unavailable',
        failureCategory: 'guardrail_blocked',
        errorMessage: 'Durable PostgreSQL accounting store is required before BIVIA dispatch.',
      };
    }

    const readiness = await effectiveStore.checkReadiness();
    if (!readiness.ready || !readiness.flagEnabled) {
      return {
        ok: false,
        status: 'blocked_guardrail',
        data: null,
        model: null,
        confidence: null,
        durationMs: Date.now() - startedAt,
        inputTokensReported: null,
        billableTokensReported: null,
        billableTokensEffective: 0,
        outputTokensGenerated: 0,
        guardrailReason: 'durable_accounting_unavailable',
        failureCategory: 'guardrail_blocked',
        errorMessage: readiness.reason,
      };
    }

    {
      const durRes = await effectiveStore.reserveCall({
        requestId: attemptId,
        provider: 'bivia',
        model: 'bivia',
        userId: params.context.userId ?? null,
        isAdminDiagnostic: params.context.isAdmin && !params.context.isCustomerTraffic,
        dayKey,
        periodKey,
        estimatedInputTokens: params.estimatedInputTokens,
        reservedUnits: reserveTokens,
        dailyRequestCap: config.maxRequestsPerDay,
        dailyUnitCap: config.maxBillableTokensPerDay,
        allocationKey: allocKey,
        allocationTotalTokens: config.totalAllocationTokens,
        allocationExpiresAtIso: config.allocationExpiresAtIso,
        now,
      });
      if (!durRes.ok) {
        return {
          ok: false,
          status: 'blocked_guardrail',
          data: null,
          model: null,
          confidence: null,
          durationMs: Date.now() - startedAt,
          inputTokensReported: null,
          billableTokensReported: null,
          billableTokensEffective: 0,
          outputTokensGenerated: 0,
          guardrailReason:
            durRes.reason === 'allocation_expired'
              ? 'allocation_expired'
              : durRes.reason === 'allocation_unconfigured'
                ? 'total_allocation_unconfigured'
                : durRes.reason === 'allocation_exhausted'
                  ? 'daily_billable_token_budget_exhausted'
                  : 'durable_accounting_unavailable',
          failureCategory: 'guardrail_blocked',
          errorMessage: durRes.detail,
        };
      }
      durableReserved = true;
    }

    const settleDurable = async (settleArgs: {
      outcome: 'settled_success' | 'settled_failed';
      inputTokensReported: number | null;
      billableTokensReported: number | null;
      effectiveBillable: number;
      outcomeKind: string;
      failureCategory: string;
      abstained?: boolean;
      lowConfidence?: boolean;
      confidence?: number | null;
    }) => {
      if (!effectiveStore || !durableReserved) return;
      durableReserved = false;
      const res = await effectiveStore.settleCall({
        requestId: attemptId,
        outcome: settleArgs.outcome,
        reportedInputTokens: settleArgs.inputTokensReported,
        reportedOutputTokens: 0,
        reportedBillableTokens: settleArgs.billableTokensReported,
        settledUnits: settleArgs.effectiveBillable,
        outcomeKind: settleArgs.outcomeKind,
        failureCategory: settleArgs.failureCategory,
        abstained: settleArgs.abstained,
        lowConfidence: settleArgs.lowConfidence,
        confidence: settleArgs.confidence,
        now,
      });
      if (!res.ok) {
        // Never swallow durable settlement errors silently.
        console.error('[BIVIA_DURABLE_SETTLE_ERROR]', {
          attemptId,
          allocationKey: allocKey,
          error: res.error ?? 'settlement_failed',
        });
      }
    };

    // Stage 2A.7H PRE-DISPATCH CANCELLATION, CONSENT & ELIGIBILITY GATE
    // Immediately after durable reservation commits and strictly BEFORE outbound HTTP send.
    // Releases reservation as 'released_before_send' (0 billable tokens consumed).
    const preCancelled =
      Boolean(params.context.signal?.aborted) ||
      (params.context.isCancelled ? Boolean(await params.context.isCancelled()) : false);
    const preConsentOk = params.context.recheckConsent
      ? Boolean(await params.context.recheckConsent())
      : Boolean(params.context.explicitBiviaConsent);
    const preEligible = params.context.recheckEligible
      ? Boolean(await params.context.recheckEligible())
      : true;

    if (preCancelled || !preConsentOk || !preEligible) {
      if (durableReserved) {
        durableReserved = false;
        const releaseKind = preCancelled
          ? 'cancelled_before_send'
          : !preConsentOk
            ? 'consent_revoked_before_send'
            : 'ineligible_before_send';
        const relRes = await effectiveStore.settleCall({
          requestId: attemptId,
          outcome: 'released_before_send',
          reportedInputTokens: null,
          reportedOutputTokens: 0,
          reportedBillableTokens: null,
          settledUnits: 0,
          outcomeKind: releaseKind,
          failureCategory: releaseKind,
          now,
        });
        if (!relRes.ok) {
          console.error('[BIVIA_PRE_DISPATCH_RELEASE_ERROR]', {
            attemptId,
            allocationKey: allocKey,
            error: relRes.error ?? 'release_failed',
          });
        }
      }
      return {
        ok: false,
        status: 'blocked_guardrail',
        data: null,
        model: null,
        confidence: null,
        durationMs: Date.now() - startedAt,
        inputTokensReported: null,
        billableTokensReported: null,
        billableTokensEffective: 0,
        outputTokensGenerated: 0,
        guardrailReason: !preConsentOk ? 'missing_bivia_consent' : 'durable_accounting_unavailable',
        failureCategory: 'guardrail_blocked',
        errorMessage: preCancelled
          ? 'BIVIA request cancelled before dispatch (reservation released).'
          : !preConsentOk
            ? 'BIVIA consent revoked before dispatch (reservation released).'
            : 'BIVIA request no longer eligible before dispatch (reservation released).',
      };
    }

    const reservation = this.metrics.reserve(params.estimatedInputTokens, now);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.timeoutMs);

    try {
      // Zero automatic retries — single bounded request only.
      const response = await this.fetchImpl(`${config.baseUrl}${params.endpointPath}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(params.body),
        signal: controller.signal,
      });

      const durationMs = Date.now() - startedAt;

      if (!response.ok) {
        const failureCategory: BiviaFailureCategory =
          response.status === 401 || response.status === 403
            ? 'auth_error'
            : response.status === 429
              ? 'rate_limited'
              : 'http_error';
        const effectiveBillable = Math.max(
          BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
          reservation.reservationTokens
        );
        this.metrics.record(
          {
            decisionType: params.decisionType,
            outcome: 'failed',
            failureCategory,
            inputTokensReported: null,
            billableTokensReported: null,
            consumedRequestAttempt: true,
            confidence: null,
            durationMs,
            now,
          },
          reservation.reservationTokens
        );
        await settleDurable({
          outcome: 'settled_failed',
          inputTokensReported: null,
          billableTokensReported: null,
          effectiveBillable,
          outcomeKind: 'http_error',
          failureCategory,
        });
        const safeMsg =
          failureCategory === 'auth_error'
            ? 'BIVIA authentication failed. Verify A8_API_KEY or BIVIA_TOKENS in AI Studio Secrets.'
            : failureCategory === 'rate_limited'
              ? 'BIVIA rate limit or allocation quota reached.'
              : `BIVIA returned HTTP ${response.status}.`;
        return {
          ok: false,
          status: 'error',
          data: null,
          model: null,
          confidence: null,
          durationMs,
          inputTokensReported: null,
          billableTokensReported: null,
          billableTokensEffective: effectiveBillable,
          outputTokensGenerated: 0,
          failureCategory,
          errorMessage: safeMsg,
        };
      }

      let rawJson: unknown;
      try {
        rawJson = await response.json();
      } catch {
        const effectiveBillable = Math.max(
          BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
          reservation.reservationTokens
        );
        this.metrics.record(
          {
            decisionType: params.decisionType,
            outcome: 'failed',
            failureCategory: 'malformed_response',
            inputTokensReported: null,
            billableTokensReported: null,
            consumedRequestAttempt: true,
            confidence: null,
            durationMs,
            now,
          },
          reservation.reservationTokens
        );
        await settleDurable({
          outcome: 'settled_failed',
          inputTokensReported: null,
          billableTokensReported: null,
          effectiveBillable,
          outcomeKind: 'malformed_response',
          failureCategory: 'malformed_response',
        });
        return {
          ok: false,
          status: 'error',
          data: null,
          model: null,
          confidence: null,
          durationMs,
          inputTokensReported: null,
          billableTokensReported: null,
          billableTokensEffective: effectiveBillable,
          outputTokensGenerated: 0,
          failureCategory: 'malformed_response',
          errorMessage: 'BIVIA returned a non-JSON response.',
        };
      }

      const normalized = params.parseAndNormalize(rawJson, config.minConfidence);
      if (!normalized.ok) {
        const effectiveBillable = Math.max(
          BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
          reservation.reservationTokens
        );
        this.metrics.record(
          {
            decisionType: params.decisionType,
            outcome: 'failed',
            failureCategory: 'malformed_response',
            inputTokensReported: null,
            billableTokensReported: null,
            consumedRequestAttempt: true,
            confidence: null,
            durationMs,
            now,
          },
          reservation.reservationTokens
        );
        await settleDurable({
          outcome: 'settled_failed',
          inputTokensReported: null,
          billableTokensReported: null,
          effectiveBillable,
          outcomeKind: 'malformed_response',
          failureCategory: 'malformed_response',
        });
        return {
          ok: false,
          status: 'error',
          data: null,
          model: null,
          confidence: null,
          durationMs,
          inputTokensReported: null,
          billableTokensReported: null,
          billableTokensEffective: effectiveBillable,
          outputTokensGenerated: 0,
          failureCategory: 'malformed_response',
          errorMessage: sanitizeBiviaError(normalized.error, config.apiKey),
        };
      }

      const effectiveBillable = Math.max(
        BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
        normalized.billableTokensReported ??
          normalized.inputTokensReported ??
          reservation.reservationTokens
      );

      this.metrics.record(
        {
          decisionType: params.decisionType,
          outcome: normalized.outcome,
          failureCategory: 'none',
          inputTokensReported: normalized.inputTokensReported,
          billableTokensReported: normalized.billableTokensReported,
          consumedRequestAttempt: true,
          confidence: normalized.confidence,
          durationMs,
          now,
        },
        reservation.reservationTokens
      );

      await settleDurable({
        outcome: 'settled_success',
        inputTokensReported: normalized.inputTokensReported,
        billableTokensReported: normalized.billableTokensReported,
        effectiveBillable,
        outcomeKind: normalized.outcome,
        failureCategory: 'none',
        abstained: normalized.outcome === 'abstained',
        lowConfidence: normalized.outcome === 'low_confidence',
        confidence: normalized.confidence,
      });

      return {
        ok: true,
        status: normalized.outcome === 'succeeded' ? 'answered' : normalized.outcome,
        data: normalized.data,
        model: normalized.model,
        confidence: normalized.confidence,
        durationMs,
        inputTokensReported: normalized.inputTokensReported,
        billableTokensReported: normalized.billableTokensReported,
        billableTokensEffective: effectiveBillable,
        outputTokensGenerated: 0,
      };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const isAbort =
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');
      const failureCategory: BiviaFailureCategory = isAbort ? 'timeout' : 'network_error';
      const effectiveBillable = Math.max(
        BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST,
        reservation.reservationTokens
      );
      this.metrics.record(
        {
          decisionType: params.decisionType,
          outcome: 'failed',
          failureCategory,
          inputTokensReported: null,
          billableTokensReported: null,
          consumedRequestAttempt: true,
          confidence: null,
          durationMs,
          now,
        },
        reservation.reservationTokens
      );
      await settleDurable({
        outcome: 'settled_failed',
        inputTokensReported: null,
        billableTokensReported: null,
        effectiveBillable,
        outcomeKind: failureCategory,
        failureCategory,
      });
      return {
        ok: false,
        status: 'error',
        data: null,
        model: null,
        confidence: null,
        durationMs,
        inputTokensReported: null,
        billableTokensReported: null,
        billableTokensEffective: effectiveBillable,
        outputTokensGenerated: 0,
        failureCategory,
        errorMessage: isAbort
          ? 'BIVIA request timed out (no automatic retry performed).'
          : sanitizeBiviaError(err, config.apiKey),
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async decideBoolean(
    params: {
      state: string;
      question: string;
      allowAbstain?: boolean;
    },
    context: BiviaCallContext
  ): Promise<BiviaCallResult<BiviaNormalizedDecision<boolean>>> {
    return this.executePost<BiviaNormalizedDecision<boolean>>({
      endpointPath: '/boolean',
      decisionType: 'boolean',
      body: {
        state: params.state,
        question: params.question,
        allow_abstain: params.allowAbstain ?? true,
      },
      estimatedInputTokens: estimateInputTokensConservative(params.state, params.question),
      context,
      parseAndNormalize(rawJson, minConfidence) {
        const parsed = BIVIA_BOOLEAN_RESPONSE_SCHEMA.safeParse(rawJson);
        if (!parsed.success) {
          return { ok: false, error: 'Malformed BIVIA boolean decision payload.' };
        }
        const usage = extractUsage(parsed.data);
        const confidence = extractConfidence(parsed.data);
        if (parsed.data.status === 'abstained' || parsed.data.value === null) {
          return {
            ok: true,
            outcome: 'abstained',
            model: parsed.data.model ?? null,
            confidence,
            ...usage,
            data: {
              type: 'boolean',
              status: 'abstained',
              value: null,
              confidence,
              distribution: parsed.data.distribution,
              abstainReason: parsed.data.abstain_reason ?? 'Insufficient evidence to decide.',
              rawModel: parsed.data.model,
            },
          };
        }
        const boolValue =
          typeof parsed.data.value === 'boolean' ? parsed.data.value : parsed.data.value === 'yes';
        const isLow = confidence !== null && confidence < minConfidence;
        return {
          ok: true,
          outcome: isLow ? 'low_confidence' : 'succeeded',
          model: parsed.data.model ?? null,
          confidence,
          ...usage,
          data: {
            type: 'boolean',
            status: isLow ? 'low_confidence' : 'answered',
            value: boolValue,
            confidence,
            distribution: parsed.data.distribution,
            abstainReason: isLow ? `Confidence below threshold (${minConfidence}).` : null,
            rawModel: parsed.data.model,
          },
        };
      },
    });
  }

  async decideChoice(
    params: {
      state: string;
      question: string;
      options: string[];
      allowAbstain?: boolean;
    },
    context: BiviaCallContext
  ): Promise<BiviaCallResult<BiviaNormalizedDecision<string>>> {
    const allowedSet = new Set(params.options);
    return this.executePost<BiviaNormalizedDecision<string>>({
      endpointPath: '/choice',
      decisionType: 'choice',
      body: {
        state: params.state,
        question: params.question,
        options: params.options,
        allow_abstain: params.allowAbstain ?? true,
      },
      estimatedInputTokens: estimateInputTokensConservative(
        params.state,
        `${params.question} ${params.options.join(' ')}`
      ),
      context,
      parseAndNormalize(rawJson, minConfidence) {
        const parsed = BIVIA_CHOICE_RESPONSE_SCHEMA.safeParse(rawJson);
        if (!parsed.success) {
          return { ok: false, error: 'Malformed BIVIA choice decision payload.' };
        }
        const usage = extractUsage(parsed.data);
        const confidence = extractConfidence(parsed.data);
        if (parsed.data.status === 'abstained' || parsed.data.value === null) {
          return {
            ok: true,
            outcome: 'abstained',
            model: parsed.data.model ?? null,
            confidence,
            ...usage,
            data: {
              type: 'choice',
              status: 'abstained',
              value: null,
              confidence,
              distribution: parsed.data.distribution,
              abstainReason: parsed.data.abstain_reason ?? 'Insufficient evidence to select an option.',
              rawModel: parsed.data.model,
            },
          };
        }
        if (!allowedSet.has(parsed.data.value)) {
          return { ok: false, error: 'BIVIA returned a choice option outside the requested set.' };
        }
        const isLow = confidence !== null && confidence < minConfidence;
        return {
          ok: true,
          outcome: isLow ? 'low_confidence' : 'succeeded',
          model: parsed.data.model ?? null,
          confidence,
          ...usage,
          data: {
            type: 'choice',
            status: isLow ? 'low_confidence' : 'answered',
            value: parsed.data.value,
            confidence,
            distribution: parsed.data.distribution,
            abstainReason: isLow ? `Confidence below threshold (${minConfidence}).` : null,
            rawModel: parsed.data.model,
          },
        };
      },
    });
  }

  async decideScore(
    params: {
      state: string;
      question: string;
      min?: number;
      max?: number;
      allowAbstain?: boolean;
    },
    context: BiviaCallContext
  ): Promise<BiviaCallResult<BiviaNormalizedDecision<number>>> {
    const min = params.min ?? 0;
    const max = params.max ?? 1;
    return this.executePost<BiviaNormalizedDecision<number>>({
      endpointPath: '/score',
      decisionType: 'score',
      body: {
        state: params.state,
        question: params.question,
        min,
        max,
        allow_abstain: params.allowAbstain ?? true,
      },
      estimatedInputTokens: estimateInputTokensConservative(params.state, params.question),
      context,
      parseAndNormalize(rawJson, minConfidence) {
        const parsed = BIVIA_SCORE_RESPONSE_SCHEMA.safeParse(rawJson);
        if (!parsed.success) {
          return { ok: false, error: 'Malformed BIVIA score decision payload.' };
        }
        const usage = extractUsage(parsed.data);
        const confidence = extractConfidence(parsed.data);
        if (parsed.data.status === 'abstained' || parsed.data.value === null) {
          return {
            ok: true,
            outcome: 'abstained',
            model: parsed.data.model ?? null,
            confidence,
            ...usage,
            data: {
              type: 'score',
              status: 'abstained',
              value: null,
              confidence,
              distribution: parsed.data.distribution,
              abstainReason: parsed.data.abstain_reason ?? 'Insufficient evidence to score.',
              rawModel: parsed.data.model,
            },
          };
        }
        if (parsed.data.value < min || parsed.data.value > max) {
          return { ok: false, error: 'BIVIA returned a score outside the requested range.' };
        }
        const isLow = confidence !== null && confidence < minConfidence;
        return {
          ok: true,
          outcome: isLow ? 'low_confidence' : 'succeeded',
          model: parsed.data.model ?? null,
          confidence,
          ...usage,
          data: {
            type: 'score',
            status: isLow ? 'low_confidence' : 'answered',
            value: parsed.data.value,
            confidence,
            distribution: parsed.data.distribution,
            abstainReason: isLow ? `Confidence below threshold (${minConfidence}).` : null,
            rawModel: parsed.data.model,
          },
        };
      },
    });
  }

  async decideMultiSelect(
    params: {
      state: string;
      question: string;
      options: string[];
      allowAbstain?: boolean;
    },
    context: BiviaCallContext
  ): Promise<BiviaCallResult<BiviaNormalizedDecision<string[]>>> {
    const allowedSet = new Set(params.options);
    return this.executePost<BiviaNormalizedDecision<string[]>>({
      endpointPath: '/set',
      decisionType: 'multi_select',
      body: {
        state: params.state,
        question: params.question,
        options: params.options,
        allow_abstain: params.allowAbstain ?? true,
      },
      estimatedInputTokens: estimateInputTokensConservative(
        params.state,
        `${params.question} ${params.options.join(' ')}`
      ),
      context,
      parseAndNormalize(rawJson, minConfidence) {
        const parsed = BIVIA_MULTI_SELECT_RESPONSE_SCHEMA.safeParse(rawJson);
        if (!parsed.success) {
          return { ok: false, error: 'Malformed BIVIA multi-select decision payload.' };
        }
        const usage = extractUsage(parsed.data);
        const confidence = extractConfidence(parsed.data);
        if (parsed.data.status === 'abstained' || parsed.data.value === null) {
          return {
            ok: true,
            outcome: 'abstained',
            model: parsed.data.model ?? null,
            confidence,
            ...usage,
            data: {
              type: 'multi_select',
              status: 'abstained',
              value: null,
              confidence,
              distribution: parsed.data.distribution,
              abstainReason: parsed.data.abstain_reason ?? 'Insufficient evidence to select options.',
              rawModel: parsed.data.model,
            },
          };
        }
        if (parsed.data.value.some((item) => !allowedSet.has(item))) {
          return {
            ok: false,
            error: 'BIVIA returned a multi-select option outside the requested set.',
          };
        }
        const isLow = confidence !== null && confidence < minConfidence;
        return {
          ok: true,
          outcome: isLow ? 'low_confidence' : 'succeeded',
          model: parsed.data.model ?? null,
          confidence,
          ...usage,
          data: {
            type: 'multi_select',
            status: isLow ? 'low_confidence' : 'answered',
            value: parsed.data.value,
            confidence,
            distribution: parsed.data.distribution,
            abstainReason: isLow ? `Confidence below threshold (${minConfidence}).` : null,
            rawModel: parsed.data.model,
          },
        };
      },
    });
  }

  /**
   * Shared-context batching: sends ONE HTTP request with a single shared `state`
   * instead of N separate requests (critical due to the 1,000 billable-token floor/request).
   */
  async decideBatch(
    params: {
      state: string;
      questions: BiviaBatchQuestion[];
    },
    context: BiviaCallContext
  ): Promise<BiviaCallResult<Record<string, BiviaNormalizedDecision>>> {
    if (!params.questions.length) {
      return {
        ok: false,
        status: 'error',
        data: null,
        model: null,
        confidence: null,
        durationMs: 0,
        inputTokensReported: null,
        billableTokensReported: null,
        billableTokensEffective: 0,
        outputTokensGenerated: 0,
        failureCategory: 'malformed_response',
        errorMessage: 'Batch decision request must contain at least one question.',
      };
    }

    const questionMeta = new Map(params.questions.map((q) => [q.id, q]));
    const compactQuestionsText = params.questions
      .map((q) => `${q.id}:${q.question}:${q.options?.join(',') ?? ''}`)
      .join(' ');

    return this.executePost({
      endpointPath: '/batch',
      decisionType: 'batch',
      body: {
        state: params.state,
        questions: params.questions.map((q) => ({
          id: q.id,
          type: q.type === 'multi_select' ? 'set' : q.type,
          question: q.question,
          ...(q.options ? { options: q.options } : {}),
          ...(q.min !== undefined ? { min: q.min } : {}),
          ...(q.max !== undefined ? { max: q.max } : {}),
          allow_abstain: q.allowAbstain ?? true,
        })),
      },
      estimatedInputTokens: estimateInputTokensConservative(params.state, compactQuestionsText),
      context,
      parseAndNormalize(rawJson, minConfidence) {
        const parsed = BIVIA_BATCH_RESPONSE_SCHEMA.safeParse(rawJson);
        if (!parsed.success) {
          return { ok: false, error: 'Malformed BIVIA batch decision payload.' };
        }
        const items = parsed.data.decisions ?? parsed.data.results;
        if (!items || items.length === 0) {
          return { ok: false, error: 'BIVIA batch response contained no decisions.' };
        }

        const usage = extractUsage(parsed.data);
        const normalizedMap: Record<string, BiviaNormalizedDecision> = {};
        let answeredCount = 0;
        let abstainedCount = 0;
        let lowConfidenceCount = 0;
        const confidences: number[] = [];

        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          const id = item.id ?? params.questions[i]?.id;
          if (!id || !questionMeta.has(id)) {
            return { ok: false, error: 'BIVIA batch response returned an unknown question id.' };
          }
          const qDef = questionMeta.get(id)!;
          const conf = extractConfidence(item);
          if (conf !== null) confidences.push(conf);

          if (item.status === 'abstained' || item.value === null) {
            abstainedCount += 1;
            normalizedMap[id] = {
              id,
              type: qDef.type,
              status: 'abstained',
              value: null,
              confidence: conf,
              distribution: item.distribution,
              abstainReason: item.abstain_reason ?? 'Abstained due to insufficient evidence.',
              rawModel: parsed.data.model,
            };
            continue;
          }

          if (qDef.type === 'choice' && qDef.options) {
            if (typeof item.value !== 'string' || !qDef.options.includes(item.value)) {
              return { ok: false, error: `Invalid choice value for batch item "${id}".` };
            }
          } else if (qDef.type === 'multi_select' && qDef.options) {
            if (
              !Array.isArray(item.value) ||
              item.value.some((v) => !qDef.options!.includes(v))
            ) {
              return { ok: false, error: `Invalid multi-select value for batch item "${id}".` };
            }
          } else if (qDef.type === 'score') {
            const min = qDef.min ?? 0;
            const max = qDef.max ?? 1;
            if (typeof item.value !== 'number' || item.value < min || item.value > max) {
              return { ok: false, error: `Invalid score value for batch item "${id}".` };
            }
          }

          const isLow = conf !== null && conf < minConfidence;
          if (isLow) lowConfidenceCount += 1;
          else answeredCount += 1;

          normalizedMap[id] = {
            id,
            type: qDef.type,
            status: isLow ? 'low_confidence' : 'answered',
            value:
              qDef.type === 'boolean' && typeof item.value === 'string'
                ? item.value === 'yes'
                : item.value,
            confidence: conf,
            distribution: item.distribution,
            abstainReason: isLow ? `Confidence below threshold (${minConfidence}).` : null,
            rawModel: parsed.data.model,
          };
        }

        const avgConf =
          confidences.length > 0
            ? Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 1000) /
              1000
            : null;

        const outcome: 'succeeded' | 'abstained' | 'low_confidence' =
          answeredCount > 0
            ? 'succeeded'
            : abstainedCount >= lowConfidenceCount
              ? 'abstained'
              : 'low_confidence';

        return {
          ok: true,
          outcome,
          model: parsed.data.model ?? null,
          confidence: avgConf,
          ...usage,
          data: normalizedMap,
        };
      },
    });
  }
}

export const defaultBiviaAdapter = new BiviaAdapter();

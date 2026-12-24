// Per-provider zero-budget quota, neuron estimation, atomic reservation, and rate-limit manager.
// Separates provider capacity (Cloudflare daily neurons, Groq daily requests/RPM/TPM)
// from individual user allowance (managed via PostgreSQL managed_ai_monthly_usage).
//
// Zero external calls. Synchronous check-and-reserve prevents concurrent requests
// from exceeding caps in-process.
//
// NOTE: Local accounting is conservative protection — it cannot guarantee zero
// billing if an operator attaches a paid plan or uses the same account externally.

import {
  CLOUDFLARE_INPUT_NEURONS_PER_MILLION,
  CLOUDFLARE_OUTPUT_NEURONS_PER_MILLION,
} from './providerRegistry.ts';
import type { ExternalManagedProviderId } from './providerTypes.ts';

export interface CloudflareNeuronEstimateParams {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
}

/**
 * Estimates Cloudflare Workers AI neuron consumption using documented pricing rates
 * for @cf/google/gemma-4-26b-a4b-it. Rounds UP conservatively.
 */
export function estimateCloudflareNeurons(params: CloudflareNeuronEstimateParams): number {
  const safeIn = Math.max(0, Math.ceil(params.inputTokens));
  const safeOut = Math.max(0, Math.ceil(params.outputTokens + (params.reasoningTokens ?? 0)));
  const raw =
    (safeIn * CLOUDFLARE_INPUT_NEURONS_PER_MILLION) / 1_000_000 +
    (safeOut * CLOUDFLARE_OUTPUT_NEURONS_PER_MILLION) / 1_000_000;
  return Math.max(1, Math.ceil(raw));
}

export function getUtcDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getNextUtcDayResetIso(now: Date = new Date()): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  return next.toISOString();
}

export interface ProviderQuotaReservation {
  id: string;
  provider: ExternalManagedProviderId;
  dayKey: string;
  reservedUnits: number; // neurons for cloudflare, requests (1) for groq
  reservedTokens: number;
  ts: number;
  userId: string;
  settled: boolean;
}

interface SlidingWindowEntry {
  ts: number;
  tokens: number;
  userId: string;
  reserveId: string;
}

interface ProviderDailyState {
  dayKey: string;
  requestsUsed: number;
  requestsReserved: number;
  unitsUsed: number; // neurons for cloudflare, requests for groq
  unitsReserved: number;
  inputTokensUsed: number;
  outputTokensUsed: number;
  dailyExhausted: boolean;
  dailyExhaustedReason: string;
  exhaustedAtIso: string | null;
  lastErrorCode: string | null;
}

export interface ProviderQuotaSnapshot {
  provider: ExternalManagedProviderId;
  dayKey: string;
  resetAt: string;
  requestsUsed: number;
  requestsReserved: number;
  unitsUsed: number;
  unitsReserved: number;
  unitLabel: 'neurons' | 'requests';
  inputTokensUsed: number;
  outputTokensUsed: number;
  dailyExhausted: boolean;
  dailyExhaustedReason: string;
}

export type QuotaReserveResult =
  | { ok: true; reservation: ProviderQuotaReservation }
  | {
      ok: false;
      reason: 'daily_quota_exhausted' | 'rate_limited';
      message: string;
      retryAfterSeconds?: number;
      resetAt?: string;
    };

export class MultiProviderQuotaManager {
  private readonly dailyByProvider = new Map<ExternalManagedProviderId, ProviderDailyState>();
  private readonly windowByProvider = new Map<ExternalManagedProviderId, SlidingWindowEntry[]>();
  private seq = 0;

  private ensureDay(provider: ExternalManagedProviderId, now: Date): ProviderDailyState {
    const dayKey = getUtcDayKey(now);
    const existing = this.dailyByProvider.get(provider);
    if (!existing || existing.dayKey !== dayKey) {
      const fresh: ProviderDailyState = {
        dayKey,
        requestsUsed: 0,
        requestsReserved: 0,
        unitsUsed: 0,
        unitsReserved: 0,
        inputTokensUsed: 0,
        outputTokensUsed: 0,
        dailyExhausted: false,
        dailyExhaustedReason: '',
        exhaustedAtIso: null,
        lastErrorCode: null,
      };
      this.dailyByProvider.set(provider, fresh);
      return fresh;
    }
    return existing;
  }

  private pruneWindow(provider: ExternalManagedProviderId, nowMs: number): SlidingWindowEntry[] {
    const cutoff = nowMs - 60_000;
    const list = (this.windowByProvider.get(provider) ?? []).filter((e) => e.ts > cutoff);
    this.windowByProvider.set(provider, list);
    return list;
  }

  getSnapshot(provider: ExternalManagedProviderId, now: Date = new Date()): ProviderQuotaSnapshot {
    const state = this.ensureDay(provider, now);
    return {
      provider,
      dayKey: state.dayKey,
      resetAt: getNextUtcDayResetIso(now),
      requestsUsed: state.requestsUsed,
      requestsReserved: state.requestsReserved,
      unitsUsed: state.unitsUsed,
      unitsReserved: state.unitsReserved,
      unitLabel: provider === 'cloudflare' ? 'neurons' : 'requests',
      inputTokensUsed: state.inputTokensUsed,
      outputTokensUsed: state.outputTokensUsed,
      dailyExhausted: state.dailyExhausted,
      dailyExhaustedReason: state.dailyExhaustedReason,
    };
  }

  /**
   * Checks and atomically reserves per-provider quota BEFORE an external call.
   * Safe against concurrent in-process callers because no `await` happens inside.
   */
  reserve(params: {
    provider: ExternalManagedProviderId;
    userId: string;
    estimatedInputTokens: number;
    maxOutputTokens: number;
    dailyRequestCap: number;
    dailyUnitCap: number; // neurons for Cloudflare, requests for Groq
    rpm: number;
    tpm: number;
    perUserRpm: number;
    now?: Date;
  }): QuotaReserveResult {
    const now = params.now ?? new Date();
    const nowMs = now.getTime();
    const state = this.ensureDay(params.provider, now);
    const resetAt = getNextUtcDayResetIso(now);

    if (state.dailyExhausted) {
      return {
        ok: false,
        reason: 'daily_quota_exhausted',
        message: `${params.provider} daily free-tier quota is exhausted until ${resetAt}.`,
        resetAt,
      };
    }

    if (state.requestsUsed + state.requestsReserved + 1 > params.dailyRequestCap) {
      return {
        ok: false,
        reason: 'daily_quota_exhausted',
        message: `${params.provider} internal daily request cap (${params.dailyRequestCap}/day) reached until ${resetAt}.`,
        resetAt,
      };
    }

    const reservedUnits =
      params.provider === 'cloudflare'
        ? estimateCloudflareNeurons({
            inputTokens: params.estimatedInputTokens,
            outputTokens: params.maxOutputTokens,
          })
        : 1;

    if (state.unitsUsed + state.unitsReserved + reservedUnits > params.dailyUnitCap) {
      const unitName = params.provider === 'cloudflare' ? 'neurons' : 'requests';
      return {
        ok: false,
        reason: 'daily_quota_exhausted',
        message: `${params.provider} conservative daily ${unitName} cap (${params.dailyUnitCap}/${unitName}) reached until ${resetAt}.`,
        resetAt,
      };
    }

    const window = this.pruneWindow(params.provider, nowMs);
    const reservedTokens = Math.max(1, Math.ceil(params.estimatedInputTokens + params.maxOutputTokens));

    if (window.length >= params.rpm) {
      const oldest = window[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest.ts + 60_000 - nowMs) / 1000));
      return {
        ok: false,
        reason: 'rate_limited',
        message: `${params.provider} per-minute request limit reached (${params.rpm} RPM).`,
        retryAfterSeconds,
      };
    }

    const userCount = window.filter((e) => e.userId === params.userId).length;
    if (userCount >= params.perUserRpm) {
      return {
        ok: false,
        reason: 'rate_limited',
        message: `Per-user request rate limit reached (${params.perUserRpm} RPM).`,
        retryAfterSeconds: 15,
      };
    }

    const windowTokens = window.reduce((sum, e) => sum + e.tokens, 0);
    if (windowTokens + reservedTokens > params.tpm) {
      const oldest = window[0];
      const retryAfterSeconds = oldest
        ? Math.max(1, Math.ceil((oldest.ts + 60_000 - nowMs) / 1000))
        : 30;
      return {
        ok: false,
        reason: 'rate_limited',
        message: `${params.provider} per-minute token limit reached (${params.tpm} TPM).`,
        retryAfterSeconds,
      };
    }

    const reserveId = `${params.provider}-${++this.seq}-${nowMs}`;
    state.requestsReserved += 1;
    state.unitsReserved += reservedUnits;
    window.push({
      ts: nowMs,
      tokens: reservedTokens,
      userId: params.userId,
      reserveId,
    });

    return {
      ok: true,
      reservation: {
        id: reserveId,
        provider: params.provider,
        dayKey: state.dayKey,
        reservedUnits,
        reservedTokens,
        ts: nowMs,
        userId: params.userId,
        settled: false,
      },
    };
  }

  /**
   * Reconciles a completed or failed call against the reservation.
   * Failed/interrupted requests that reached upstream still count conservatively
   * (e.g. Cloudflare neurons are NOT refunded to zero on timeout or malformed output).
   */
  reconcile(params: {
    reservation: ProviderQuotaReservation;
    outcome: 'success' | 'failed_upstream' | 'failed_before_send' | 'daily_exhausted';
    actualInputTokens?: number | null;
    actualOutputTokens?: number | null;
    reasoningTokens?: number | null;
    exhaustionReason?: string;
    errorCode?: string | number;
    now?: Date;
  }): number {
    const res = params.reservation;
    if (res.settled) return 0;
    res.settled = true;

    const now = params.now ?? new Date();
    const state = this.dailyByProvider.get(res.provider);
    if (!state || state.dayKey !== res.dayKey) return 0;

    state.requestsReserved = Math.max(0, state.requestsReserved - 1);
    state.unitsReserved = Math.max(0, state.unitsReserved - res.reservedUnits);

    const window = this.windowByProvider.get(res.provider) ?? [];
    const entry = window.find((e) => e.reserveId === res.id);

    if (params.outcome === 'failed_before_send') {
      if (entry) {
        this.windowByProvider.set(
          res.provider,
          window.filter((e) => e.reserveId !== res.id)
        );
      }
      return 0;
    }

    if (params.outcome === 'daily_exhausted') {
      state.dailyExhausted = true;
      state.dailyExhaustedReason =
        params.exhaustionReason || 'Provider reported daily free allocation exhausted.';
      state.exhaustedAtIso = now.toISOString();
      state.lastErrorCode = params.errorCode ? String(params.errorCode) : '3036';
      // Conservatively record the attempted request
      state.requestsUsed += 1;
      state.unitsUsed += res.reservedUnits;
      return res.reservedUnits;
    }

    const inTok =
      typeof params.actualInputTokens === 'number' && params.actualInputTokens >= 0
        ? Math.ceil(params.actualInputTokens)
        : 0;
    const outTok =
      typeof params.actualOutputTokens === 'number' && params.actualOutputTokens >= 0
        ? Math.ceil(params.actualOutputTokens)
        : 0;
    const reasonTok =
      typeof params.reasoningTokens === 'number' && params.reasoningTokens >= 0
        ? Math.ceil(params.reasoningTokens)
        : 0;

    let actualUnits: number;
    if (res.provider === 'cloudflare') {
      actualUnits =
        params.outcome === 'success' && (inTok > 0 || outTok > 0)
          ? estimateCloudflareNeurons({
              inputTokens: inTok,
              outputTokens: outTok,
              reasoningTokens: reasonTok,
            })
          : res.reservedUnits; // Conservative worst-case on failure/timeout/interruption/missing usage
    } else {
      actualUnits = 1;
    }

    state.requestsUsed += 1;
    state.unitsUsed += actualUnits;
    state.inputTokensUsed += inTok;
    state.outputTokensUsed += outTok + reasonTok;

    if (entry && inTok + outTok + reasonTok > 0) {
      entry.tokens = inTok + outTok + reasonTok;
    }
    return actualUnits;
  }

  markDailyExhausted(
    provider: ExternalManagedProviderId,
    reason: string,
    errorCode?: string | number,
    now: Date = new Date()
  ): void {
    const state = this.ensureDay(provider, now);
    state.dailyExhausted = true;
    state.dailyExhaustedReason = reason;
    state.exhaustedAtIso = now.toISOString();
    state.lastErrorCode = errorCode ? String(errorCode) : null;
  }

  resetForTesting(): void {
    this.dailyByProvider.clear();
    this.windowByProvider.clear();
    this.seq = 0;
  }
}

export const defaultQuotaManager = new MultiProviderQuotaManager();

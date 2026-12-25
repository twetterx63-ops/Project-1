// Transactional durable reservation & idempotent settlement engine (Stage 2A.7C).
//
// Core invariants:
// - NEVER holds database locks during outbound HTTP calls.
// - Prevents duplicate provider dispatches via unique requestId reservations.
// - Prevents double-settlement via atomic status transitions (reserved -> terminal).
// - Isolates quotas strictly per provider (cloudflare | groq | bivia) and UTC dayKey.
// - Recovers orphaned/stale reservations via TTL sweep without silent quota leaks.
// - Fails CLOSED (blocks external calls) whenever durable accounting cannot be established.
// - Zero prompt text, zero refined output, zero API secrets stored here.

import { and, eq, lt, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  biviaAllocationLedger,
  providerCallReservations,
  providerDailyUsage,
} from '../../db/schema.ts';
import { BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST } from './biviaConfig.ts';

export type DurableProviderId = 'cloudflare' | 'groq' | 'bivia';

export type ReservationStatus =
  | 'reserved'
  | 'settled_success'
  | 'settled_failed'
  | 'released_before_send'
  | 'expired_reclaimed';

export interface ReserveCallInput {
  requestId: string;
  provider: DurableProviderId;
  model: string;
  userId?: number | null;
  dayKey: string;
  estimatedInputTokens: number;
  reservedUnits: number;
  dailyRequestCap: number;
  dailyUnitCap: number;
  /** Optional cumulative allocation constraints (required for BIVIA). */
  allocationKey?: string;
  allocationTotalTokens?: number | null;
  allocationExpiresAtIso?: string | null;
  staleTtlMs?: number;
  now?: Date;
}

export type ReserveCallFailureReason =
  | 'duplicate_request'
  | 'internal_safety_cap_exhausted'
  | 'allocation_exhausted'
  | 'allocation_expired'
  | 'allocation_unconfigured'
  | 'accounting_failure';

export type ReserveCallResult =
  | {
      ok: true;
      requestId: string;
      dayKey: string;
      provider: DurableProviderId;
      reservedUnits: number;
      expiresAtIso: string;
    }
  | {
      ok: false;
      reason: ReserveCallFailureReason;
      detail: string;
    };

export interface SettleCallInput {
  requestId: string;
  outcome: 'settled_success' | 'settled_failed' | 'released_before_send';
  reportedInputTokens?: number | null;
  reportedOutputTokens?: number | null;
  reportedReasoningTokens?: number | null;
  reportedBillableTokens?: number | null;
  settledUnits?: number | null;
  outcomeKind?: string;
  failureCategory?: string;
  allowanceCommitted?: boolean;
  abstained?: boolean;
  lowConfidence?: boolean;
  confidence?: number | null;
  now?: Date;
}

export interface SettleCallResult {
  ok: boolean;
  alreadySettled: boolean;
  notFound?: boolean;
  effectiveBillableTokens: number;
  status?: ReservationStatus;
  error?: string;
}

export interface DurableAccountingStore {
  readonly isDurablePostgres: boolean;
  reserveCall(input: ReserveCallInput): Promise<ReserveCallResult>;
  settleCall(input: SettleCallInput): Promise<SettleCallResult>;
  reclaimStaleReservations(now?: Date): Promise<number>;
  getProviderDayUsage(dayKey: string, provider: DurableProviderId): Promise<{
    attemptedRequests: number;
    succeededRequests: number;
    failedRequests: number;
    reservedRequests: number;
    billableTokensEffective: number;
    estimatedQuotaUnits: number;
    inputTokensReported: number | null;
    outputTokensReported: number | null;
    billableTokensReported: number | null;
  } | null>;
}

const DEFAULT_STALE_RESERVATION_TTL_MS = 90_000;

export function getUtcDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Checks whether durable PostgreSQL enforcement is enabled for BIVIA/production.
 * Never falls back silently to in-memory or file state for production quota enforcement.
 */
export function isPostgresDurableAccountingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.DURABLE_ACCOUNTING_ENABLED ?? '').trim().toLowerCase() === 'true';
}

function addNullable(current: number | null, delta: number | null | undefined): number | null {
  if (typeof delta !== 'number' || !Number.isFinite(delta) || delta < 0) return current;
  return (current ?? 0) + Math.ceil(delta);
}

function computeEffectiveBillable(
  provider: DurableProviderId,
  outcome: SettleCallInput['outcome'],
  reservedUnits: number,
  reportedBillable: number | null | undefined,
  reportedInput: number | null | undefined
): number {
  if (outcome === 'released_before_send') return 0;
  if (provider === 'bivia') {
    const raw =
      typeof reportedBillable === 'number' && Number.isFinite(reportedBillable) && reportedBillable >= 0
        ? Math.ceil(reportedBillable)
        : typeof reportedInput === 'number' && Number.isFinite(reportedInput) && reportedInput >= 0
          ? Math.ceil(reportedInput)
          : Math.ceil(reservedUnits || BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST);
    return Math.max(BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST, raw);
  }
  const raw =
    typeof reportedInput === 'number' && Number.isFinite(reportedInput) && reportedInput >= 0
      ? Math.ceil(reportedInput)
      : Math.ceil(reservedUnits);
  return Math.max(0, raw);
}

/**
 * PostgreSQL-backed durable accounting store using short Drizzle transactions.
 * Zero DB locks are held during external HTTP requests.
 */
export class PostgresDurableAccountingStore implements DurableAccountingStore {
  readonly isDurablePostgres = true;

  async reserveCall(input: ReserveCallInput): Promise<ReserveCallResult> {
    const now = input.now ?? new Date();
    const expiresAt = new Date(now.getTime() + (input.staleTtlMs ?? DEFAULT_STALE_RESERVATION_TTL_MS));
    const reservedUnits =
      input.provider === 'bivia'
        ? Math.max(BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST, Math.ceil(input.reservedUnits))
        : Math.max(0, input.reservedUnits);

    try {
      return await db.transaction(async (tx) => {
        // 1. Idempotency check: reject duplicate requestId BEFORE touching counters.
        const existing = await tx
          .select({ id: providerCallReservations.id })
          .from(providerCallReservations)
          .where(eq(providerCallReservations.requestId, input.requestId))
          .limit(1);
        if (existing.length > 0) {
          return {
            ok: false as const,
            reason: 'duplicate_request' as const,
            detail: `Request ${input.requestId} has already been reserved or processed.`,
          };
        }

        // 2. Ensure daily provider bucket exists (isolated per day/provider/model).
        await tx
          .insert(providerDailyUsage)
          .values({
            dayKey: input.dayKey,
            provider: input.provider,
            model: input.model,
          })
          .onConflictDoNothing();

        const dayRows = await tx
          .select()
          .from(providerDailyUsage)
          .where(
            and(
              eq(providerDailyUsage.dayKey, input.dayKey),
              eq(providerDailyUsage.provider, input.provider),
              eq(providerDailyUsage.model, input.model)
            )
          )
          .limit(1);
        const dayRow = dayRows[0];
        if (!dayRow) {
          return {
            ok: false as const,
            reason: 'accounting_failure' as const,
            detail: 'Failed to load durable provider daily bucket.',
          };
        }

        const projectedRequests = dayRow.attemptedRequests + dayRow.reservedRequests + 1;
        const projectedUnits =
          input.provider === 'bivia'
            ? dayRow.billableTokensEffective + reservedUnits
            : (dayRow.estimatedQuotaUnits ?? 0) + reservedUnits;

        if (input.dailyRequestCap <= 0 || projectedRequests > input.dailyRequestCap) {
          return {
            ok: false as const,
            reason: 'internal_safety_cap_exhausted' as const,
            detail: `${input.provider} internal daily request safety cap reached (${input.dailyRequestCap}/day).`,
          };
        }
        if (input.dailyUnitCap <= 0 || projectedUnits > input.dailyUnitCap) {
          return {
            ok: false as const,
            reason: 'internal_safety_cap_exhausted' as const,
            detail: `${input.provider} internal daily unit safety cap reached.`,
          };
        }

        // 3. BIVIA cumulative allocation protection inside the same short transaction.
        if (input.provider === 'bivia') {
          if (
            typeof input.allocationTotalTokens !== 'number' ||
            !Number.isFinite(input.allocationTotalTokens) ||
            input.allocationTotalTokens <= 0
          ) {
            return {
              ok: false as const,
              reason: 'allocation_unconfigured' as const,
              detail: 'Confirmed BIVIA total allocation is required before dispatch.',
            };
          }
          if (!input.allocationExpiresAtIso || Date.parse(input.allocationExpiresAtIso) <= now.getTime()) {
            return {
              ok: false as const,
              reason: 'allocation_expired' as const,
              detail: 'BIVIA allocation expiry date is missing or has passed.',
            };
          }
          const allocKey = input.allocationKey ?? 'default_bivia_allocation';
          await tx
            .insert(biviaAllocationLedger)
            .values({
              allocationKey: allocKey,
              configuredTotalTokens: input.allocationTotalTokens,
              expiresAtIso: input.allocationExpiresAtIso,
            })
            .onConflictDoNothing();
          const allocRows = await tx
            .select()
            .from(biviaAllocationLedger)
            .where(eq(biviaAllocationLedger.allocationKey, allocKey))
            .limit(1);
          const alloc = allocRows[0];
          if (!alloc) {
            return {
              ok: false as const,
              reason: 'accounting_failure' as const,
              detail: 'Failed to load durable BIVIA allocation ledger.',
            };
          }
          if (alloc.consumedTokensEffective + alloc.reservedTokens + reservedUnits > input.allocationTotalTokens) {
            return {
              ok: false as const,
              reason: 'allocation_exhausted' as const,
              detail: 'Remaining cumulative BIVIA allocation cannot cover the minimum 1,000 billable tokens.',
            };
          }
          await tx
            .update(biviaAllocationLedger)
            .set({
              reservedTokens: sql`${biviaAllocationLedger.reservedTokens} + ${reservedUnits}`,
              configuredTotalTokens: input.allocationTotalTokens,
              expiresAtIso: input.allocationExpiresAtIso,
              updatedAt: now,
            })
            .where(eq(biviaAllocationLedger.id, alloc.id));
        }

        // 4. Insert reservation row + increment reservedRequests atomically.
        await tx.insert(providerCallReservations).values({
          requestId: input.requestId,
          dayKey: input.dayKey,
          provider: input.provider,
          model: input.model,
          userId: input.userId ?? null,
          status: 'reserved',
          reservedUnits,
          reservedInputTokens: Math.max(0, Math.ceil(input.estimatedInputTokens)),
          expiresAt,
          createdAt: now,
          updatedAt: now,
        });

        await tx
          .update(providerDailyUsage)
          .set({
            reservedRequests: sql`${providerDailyUsage.reservedRequests} + 1`,
            estimatedQuotaUnits:
              input.provider === 'bivia'
                ? dayRow.estimatedQuotaUnits
                : (dayRow.estimatedQuotaUnits ?? 0) + reservedUnits,
            billableTokensEffective:
              input.provider === 'bivia'
                ? sql`${providerDailyUsage.billableTokensEffective} + ${reservedUnits}`
                : dayRow.billableTokensEffective,
            updatedAt: now,
          })
          .where(eq(providerDailyUsage.id, dayRow.id));

        return {
          ok: true as const,
          requestId: input.requestId,
          dayKey: input.dayKey,
          provider: input.provider,
          reservedUnits,
          expiresAtIso: expiresAt.toISOString(),
        };
      });
    } catch {
      return {
        ok: false,
        reason: 'accounting_failure',
        detail: 'Durable PostgreSQL accounting is unavailable — external call blocked fail-closed.',
      };
    }
  }

  async settleCall(input: SettleCallInput): Promise<SettleCallResult> {
    const now = input.now ?? new Date();
    try {
      return await db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(providerCallReservations)
          .where(eq(providerCallReservations.requestId, input.requestId))
          .limit(1);
        const row = rows[0];
        if (!row) {
          return { ok: false, alreadySettled: false, notFound: true, effectiveBillableTokens: 0 };
        }
        if (row.status !== 'reserved') {
          return {
            ok: true,
            alreadySettled: true,
            effectiveBillableTokens: row.effectiveBillableTokens ?? 0,
            status: row.status as ReservationStatus,
          };
        }

        const provider = row.provider as DurableProviderId;
        const effectiveBillable = computeEffectiveBillable(
          provider,
          input.outcome,
          row.reservedUnits,
          input.reportedBillableTokens,
          input.reportedInputTokens
        );
        const settledUnits =
          input.outcome === 'released_before_send'
            ? 0
            : input.settledUnits ?? (provider === 'bivia' ? effectiveBillable : row.reservedUnits);

        await tx
          .update(providerCallReservations)
          .set({
            status: input.outcome,
            settledUnits,
            reportedInputTokens: input.reportedInputTokens ?? null,
            reportedOutputTokens: input.reportedOutputTokens ?? null,
            reportedBillableTokens: input.reportedBillableTokens ?? null,
            effectiveBillableTokens: effectiveBillable,
            outcomeKind: input.outcomeKind ?? input.outcome,
            failureCategory: input.failureCategory ?? 'none',
            allowanceCommitted: Boolean(input.allowanceCommitted),
            settledAt: now,
            updatedAt: now,
          })
          .where(eq(providerCallReservations.id, row.id));

        const dayRows = await tx
          .select()
          .from(providerDailyUsage)
          .where(
            and(
              eq(providerDailyUsage.dayKey, row.dayKey),
              eq(providerDailyUsage.provider, row.provider),
              eq(providerDailyUsage.model, row.model)
            )
          )
          .limit(1);
        const dayRow = dayRows[0];
        if (dayRow) {
          const isAttempt = input.outcome !== 'released_before_send';
          const unitDelta = settledUnits - row.reservedUnits;
          await tx
            .update(providerDailyUsage)
            .set({
              reservedRequests: sql`GREATEST(0, ${providerDailyUsage.reservedRequests} - 1)`,
              attemptedRequests: isAttempt
                ? sql`${providerDailyUsage.attemptedRequests} + 1`
                : dayRow.attemptedRequests,
              succeededRequests:
                input.outcome === 'settled_success'
                  ? sql`${providerDailyUsage.succeededRequests} + 1`
                  : dayRow.succeededRequests,
              failedRequests:
                input.outcome === 'settled_failed'
                  ? sql`${providerDailyUsage.failedRequests} + 1`
                  : dayRow.failedRequests,
              inputTokensReported: addNullable(dayRow.inputTokensReported, input.reportedInputTokens),
              outputTokensReported: addNullable(dayRow.outputTokensReported, input.reportedOutputTokens),
              reasoningTokensReported: addNullable(
                dayRow.reasoningTokensReported,
                input.reportedReasoningTokens
              ),
              billableTokensReported: addNullable(
                dayRow.billableTokensReported,
                input.reportedBillableTokens
              ),
              billableTokensEffective:
                provider === 'bivia'
                  ? Math.max(0, dayRow.billableTokensEffective + (effectiveBillable - row.reservedUnits))
                  : dayRow.billableTokensEffective,
              estimatedQuotaUnits:
                provider === 'bivia'
                  ? dayRow.estimatedQuotaUnits
                  : Math.max(0, (dayRow.estimatedQuotaUnits ?? 0) + unitDelta),
              abstentionCount: input.abstained
                ? sql`${providerDailyUsage.abstentionCount} + 1`
                : dayRow.abstentionCount,
              lowConfidenceCount: input.lowConfidence
                ? sql`${providerDailyUsage.lowConfidenceCount} + 1`
                : dayRow.lowConfidenceCount,
              confidenceSum:
                typeof input.confidence === 'number' && Number.isFinite(input.confidence)
                  ? dayRow.confidenceSum + input.confidence
                  : dayRow.confidenceSum,
              confidenceCount:
                typeof input.confidence === 'number' && Number.isFinite(input.confidence)
                  ? dayRow.confidenceCount + 1
                  : dayRow.confidenceCount,
              updatedAt: now,
            })
            .where(eq(providerDailyUsage.id, dayRow.id));
        }

        if (provider === 'bivia') {
          await tx
            .update(biviaAllocationLedger)
            .set({
              reservedTokens: sql`GREATEST(0, ${biviaAllocationLedger.reservedTokens} - ${row.reservedUnits})`,
              consumedTokensEffective: sql`${biviaAllocationLedger.consumedTokensEffective} + ${effectiveBillable}`,
              updatedAt: now,
            })
            .where(eq(biviaAllocationLedger.allocationKey, 'default_bivia_allocation'));
        }

        return {
          ok: true,
          alreadySettled: false,
          effectiveBillableTokens: effectiveBillable,
          status: input.outcome,
        };
      });
    } catch (err) {
      return {
        ok: false,
        alreadySettled: false,
        effectiveBillableTokens: 0,
        error: err instanceof Error ? err.message : 'Settlement error',
      };
    }
  }

  async reclaimStaleReservations(now: Date = new Date()): Promise<number> {
    try {
      return await db.transaction(async (tx) => {
        const stale = await tx
          .select()
          .from(providerCallReservations)
          .where(
            and(
              eq(providerCallReservations.status, 'reserved'),
              lt(providerCallReservations.expiresAt, now)
            )
          );
        for (const row of stale) {
          await tx
            .update(providerCallReservations)
            .set({
              status: 'expired_reclaimed',
              outcomeKind: 'stale_timeout_reclaimed',
              effectiveBillableTokens: row.reservedUnits,
              settledAt: now,
              updatedAt: now,
            })
            .where(eq(providerCallReservations.id, row.id));
          await tx
            .update(providerDailyUsage)
            .set({
              reservedRequests: sql`GREATEST(0, ${providerDailyUsage.reservedRequests} - 1)`,
              attemptedRequests: sql`${providerDailyUsage.attemptedRequests} + 1`,
              failedRequests: sql`${providerDailyUsage.failedRequests} + 1`,
              updatedAt: now,
            })
            .where(
              and(
                eq(providerDailyUsage.dayKey, row.dayKey),
                eq(providerDailyUsage.provider, row.provider),
                eq(providerDailyUsage.model, row.model)
              )
            );
          if (row.provider === 'bivia') {
            await tx
              .update(biviaAllocationLedger)
              .set({
                reservedTokens: sql`GREATEST(0, ${biviaAllocationLedger.reservedTokens} - ${row.reservedUnits})`,
                consumedTokensEffective: sql`${biviaAllocationLedger.consumedTokensEffective} + ${row.reservedUnits}`,
                updatedAt: now,
              })
              .where(eq(biviaAllocationLedger.allocationKey, 'default_bivia_allocation'));
          }
        }
        return stale.length;
      });
    } catch {
      return 0;
    }
  }

  async getProviderDayUsage(dayKey: string, provider: DurableProviderId) {
    try {
      const rows = await db
        .select()
        .from(providerDailyUsage)
        .where(
          and(eq(providerDailyUsage.dayKey, dayKey), eq(providerDailyUsage.provider, provider))
        );
      if (!rows.length) return null;
      return rows.reduce(
        (acc, r) => ({
          attemptedRequests: acc.attemptedRequests + r.attemptedRequests,
          succeededRequests: acc.succeededRequests + r.succeededRequests,
          failedRequests: acc.failedRequests + r.failedRequests,
          reservedRequests: acc.reservedRequests + r.reservedRequests,
          billableTokensEffective: acc.billableTokensEffective + r.billableTokensEffective,
          estimatedQuotaUnits: acc.estimatedQuotaUnits + (r.estimatedQuotaUnits ?? 0),
          inputTokensReported: addNullable(acc.inputTokensReported, r.inputTokensReported),
          outputTokensReported: addNullable(acc.outputTokensReported, r.outputTokensReported),
          billableTokensReported: addNullable(acc.billableTokensReported, r.billableTokensReported),
        }),
        {
          attemptedRequests: 0,
          succeededRequests: 0,
          failedRequests: 0,
          reservedRequests: 0,
          billableTokensEffective: 0,
          estimatedQuotaUnits: 0,
          inputTokensReported: null as number | null,
          outputTokensReported: null as number | null,
          billableTokensReported: null as number | null,
        }
      );
    } catch {
      return null;
    }
  }
}

interface MemReservation {
  requestId: string;
  dayKey: string;
  provider: DurableProviderId;
  model: string;
  status: ReservationStatus;
  reservedUnits: number;
  effectiveBillableTokens: number;
  expiresAtMs: number;
  allocationKey?: string;
}

interface MemDayBucket {
  attemptedRequests: number;
  succeededRequests: number;
  failedRequests: number;
  reservedRequests: number;
  billableTokensEffective: number;
  estimatedQuotaUnits: number;
  inputTokensReported: number | null;
  outputTokensReported: number | null;
  billableTokensReported: number | null;
}

/**
 * Strictly for unit & concurrency tests — NEVER accepted for production BIVIA enforcement.
 */
export class InMemoryDurableAccountingStore implements DurableAccountingStore {
  readonly isDurablePostgres = false;
  private reservations = new Map<string, MemReservation>();
  private daily = new Map<string, MemDayBucket>();
  private allocations = new Map<string, { consumed: number; reserved: number; expiresAtIso: string }>();
  public simulateFailure = false;

  private getOrCreateBucket(dayKey: string, provider: DurableProviderId): MemDayBucket {
    const k = `${dayKey}:${provider}`;
    let b = this.daily.get(k);
    if (!b) {
      b = {
        attemptedRequests: 0,
        succeededRequests: 0,
        failedRequests: 0,
        reservedRequests: 0,
        billableTokensEffective: 0,
        estimatedQuotaUnits: 0,
        inputTokensReported: null,
        outputTokensReported: null,
        billableTokensReported: null,
      };
      this.daily.set(k, b);
    }
    return b;
  }

  async reserveCall(input: ReserveCallInput): Promise<ReserveCallResult> {
    if (this.simulateFailure) {
      return {
        ok: false,
        reason: 'accounting_failure',
        detail: 'Simulated accounting failure — external call blocked fail-closed.',
      };
    }
    const now = input.now ?? new Date();
    if (this.reservations.has(input.requestId)) {
      return {
        ok: false,
        reason: 'duplicate_request',
        detail: `Duplicate request ${input.requestId} blocked.`,
      };
    }

    const reservedUnits =
      input.provider === 'bivia'
        ? Math.max(BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST, Math.ceil(input.reservedUnits))
        : Math.max(0, input.reservedUnits);

    const bucket = this.getOrCreateBucket(input.dayKey, input.provider);
    if (
      input.dailyRequestCap <= 0 ||
      bucket.attemptedRequests + bucket.reservedRequests + 1 > input.dailyRequestCap
    ) {
      return {
        ok: false,
        reason: 'internal_safety_cap_exhausted',
        detail: `${input.provider} daily request safety cap reached.`,
      };
    }

    const projectedDayUnits =
      input.provider === 'bivia'
        ? bucket.billableTokensEffective + reservedUnits
        : bucket.estimatedQuotaUnits + reservedUnits;
    if (input.dailyUnitCap <= 0 || projectedDayUnits > input.dailyUnitCap) {
      return {
        ok: false,
        reason: 'internal_safety_cap_exhausted',
        detail: `${input.provider} daily unit safety cap reached.`,
      };
    }

    const allocKey = input.allocationKey ?? 'default_bivia_allocation';
    if (input.provider === 'bivia') {
      if (
        typeof input.allocationTotalTokens !== 'number' ||
        !Number.isFinite(input.allocationTotalTokens) ||
        input.allocationTotalTokens <= 0
      ) {
        return {
          ok: false,
          reason: 'allocation_unconfigured',
          detail: 'Confirmed BIVIA total allocation is required.',
        };
      }
      if (!input.allocationExpiresAtIso || Date.parse(input.allocationExpiresAtIso) <= now.getTime()) {
        return {
          ok: false,
          reason: 'allocation_expired',
          detail: 'BIVIA allocation expiry date is missing or expired.',
        };
      }
      const alloc = this.allocations.get(allocKey) ?? {
        consumed: 0,
        reserved: 0,
        expiresAtIso: input.allocationExpiresAtIso,
      };
      if (alloc.consumed + alloc.reserved + reservedUnits > input.allocationTotalTokens) {
        return {
          ok: false,
          reason: 'allocation_exhausted',
          detail: 'Remaining cumulative BIVIA allocation exhausted.',
        };
      }
      alloc.reserved += reservedUnits;
      alloc.expiresAtIso = input.allocationExpiresAtIso;
      this.allocations.set(allocKey, alloc);
    }

    const expiresAtMs = now.getTime() + (input.staleTtlMs ?? DEFAULT_STALE_RESERVATION_TTL_MS);
    this.reservations.set(input.requestId, {
      requestId: input.requestId,
      dayKey: input.dayKey,
      provider: input.provider,
      model: input.model,
      status: 'reserved',
      reservedUnits,
      effectiveBillableTokens: 0,
      expiresAtMs,
      allocationKey: allocKey,
    });
    bucket.reservedRequests += 1;
    if (input.provider === 'bivia') bucket.billableTokensEffective += reservedUnits;
    else bucket.estimatedQuotaUnits += reservedUnits;

    return {
      ok: true,
      requestId: input.requestId,
      dayKey: input.dayKey,
      provider: input.provider,
      reservedUnits,
      expiresAtIso: new Date(expiresAtMs).toISOString(),
    };
  }

  async settleCall(input: SettleCallInput): Promise<SettleCallResult> {
    if (this.simulateFailure) {
      return {
        ok: false,
        alreadySettled: false,
        effectiveBillableTokens: 0,
        error: 'Simulated accounting failure',
      };
    }
    const row = this.reservations.get(input.requestId);
    if (!row) {
      return { ok: false, alreadySettled: false, notFound: true, effectiveBillableTokens: 0 };
    }
    if (row.status !== 'reserved') {
      return {
        ok: true,
        alreadySettled: true,
        effectiveBillableTokens: row.effectiveBillableTokens,
        status: row.status,
      };
    }

    const effectiveBillable = computeEffectiveBillable(
      row.provider,
      input.outcome,
      row.reservedUnits,
      input.reportedBillableTokens,
      input.reportedInputTokens
    );
    row.status = input.outcome;
    row.effectiveBillableTokens = effectiveBillable;

    const bucket = this.getOrCreateBucket(row.dayKey, row.provider);
    bucket.reservedRequests = Math.max(0, bucket.reservedRequests - 1);
    if (input.outcome !== 'released_before_send') {
      bucket.attemptedRequests += 1;
      if (input.outcome === 'settled_success') bucket.succeededRequests += 1;
      else bucket.failedRequests += 1;
    }
    bucket.inputTokensReported = addNullable(bucket.inputTokensReported, input.reportedInputTokens);
    bucket.outputTokensReported = addNullable(bucket.outputTokensReported, input.reportedOutputTokens);
    bucket.billableTokensReported = addNullable(
      bucket.billableTokensReported,
      input.reportedBillableTokens
    );
    if (row.provider === 'bivia') {
      bucket.billableTokensEffective = Math.max(
        0,
        bucket.billableTokensEffective + (effectiveBillable - row.reservedUnits)
      );
      const alloc = this.allocations.get(row.allocationKey ?? 'default_bivia_allocation');
      if (alloc) {
        alloc.reserved = Math.max(0, alloc.reserved - row.reservedUnits);
        alloc.consumed += effectiveBillable;
      }
    } else {
      const settledUnits =
        input.outcome === 'released_before_send' ? 0 : input.settledUnits ?? row.reservedUnits;
      bucket.estimatedQuotaUnits = Math.max(
        0,
        bucket.estimatedQuotaUnits + (settledUnits - row.reservedUnits)
      );
    }

    return {
      ok: true,
      alreadySettled: false,
      effectiveBillableTokens: effectiveBillable,
      status: row.status,
    };
  }

  async reclaimStaleReservations(now: Date = new Date()): Promise<number> {
    let reclaimed = 0;
    for (const row of this.reservations.values()) {
      if (row.status === 'reserved' && row.expiresAtMs < now.getTime()) {
        row.status = 'expired_reclaimed';
        row.effectiveBillableTokens = row.reservedUnits;
        const bucket = this.getOrCreateBucket(row.dayKey, row.provider);
        bucket.reservedRequests = Math.max(0, bucket.reservedRequests - 1);
        bucket.attemptedRequests += 1;
        bucket.failedRequests += 1;
        if (row.provider === 'bivia') {
          const alloc = this.allocations.get(row.allocationKey ?? 'default_bivia_allocation');
          if (alloc) {
            alloc.reserved = Math.max(0, alloc.reserved - row.reservedUnits);
            alloc.consumed += row.reservedUnits;
          }
        }
        reclaimed += 1;
      }
    }
    return reclaimed;
  }

  async getProviderDayUsage(dayKey: string, provider: DurableProviderId) {
    const b = this.daily.get(`${dayKey}:${provider}`);
    return b ? { ...b } : null;
  }

  getAllocationState(allocationKey = 'default_bivia_allocation') {
    const a = this.allocations.get(allocationKey);
    return a ? { ...a } : null;
  }
}

export const defaultPostgresAccountingStore = new PostgresDurableAccountingStore();

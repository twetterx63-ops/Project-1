// Production Durable Accounting, Idempotency, Locking & Recovery Engine (Stage 2A.7D).
//
// Core invariants:
// - NEVER trusts DURABLE_ACCOUNTING_ENABLED alone; verifies DB connectivity & schema version.
// - NEVER holds database locks during outbound HTTP calls.
// - Enforces provider-wide quotas across ALL models sharing (day_key, provider) via SELECT ... FOR UPDATE.
// - Keeps model-specific rows in provider_daily_usage strictly for reporting.
// - Persists logical request idempotency scoped to (workspace_id, user_id, idempotency_key)
//   using only a SHA-256 fingerprint (zero prompt text, zero refined output, zero credentials).
// - Uses atomic conditional UPDATE ... WHERE status = 'reserved' RETURNING * for settlement
//   and FOR UPDATE SKIP LOCKED for multi-instance stale reservation recovery.
// - Persists explicit allocation_key on every BIVIA attempt and uses it on settlement/recovery.
// - Fails CLOSED (blocks external calls) whenever durable accounting cannot be verified.

import crypto from 'node:crypto';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  biviaAllocationLedger,
  managedAiDailyUsage,
  managedAiMonthlyUsage,
  providerCallReservations,
  providerDailyUsage,
  providerQuotaLocks,
  refinementRequests,
} from '../../db/schema.ts';
import { BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST } from './biviaConfig.ts';

export type DurableProviderId = 'cloudflare' | 'groq' | 'bivia';

export type ReservationStatus =
  | 'reserved'
  | 'settled_success'
  | 'settled_failed'
  | 'released_before_send'
  | 'expired_reclaimed';

export type LogicalRequestStatus =
  | 'claimed'
  | 'in_progress'
  | 'completed_external'
  | 'completed_local'
  | 'rejected_local'
  | 'failed'
  | 'cancelled'
  | 'expired_reclaimed';

export type AllowanceHoldStatus =
  | 'none'
  | 'held'
  | 'committed'
  | 'released'
  | 'pending_recovery';

export const STAGE2A7D_SCHEMA_VERSION = '20261225_0002_stage2a7d_production_accounting';
export const REQUIRED_ACCOUNTING_TABLES = [
  'accounting_schema_versions',
  'refinement_requests',
  'provider_quota_locks',
  'provider_daily_usage',
  'bivia_allocation_ledger',
  'admin_dev_allowance_usage',
  'refinement_efficiency_daily',
  'provider_call_reservations',
] as const;

export interface DurableAccountingReadiness {
  ready: boolean;
  flagEnabled: boolean;
  dbConnected: boolean;
  schemaVerified: boolean;
  schemaVersion: string | null;
  missingTables: string[];
  reason: string;
  checkedAtIso: string;
}

export interface ClaimLogicalRequestInput {
  logicalRequestId: string;
  workspaceId: number;
  userId: number;
  idempotencyKey: string;
  requestFingerprint: string;
  dayKey: string;
  periodKey: string;
  staleTtlMs?: number;
  now?: Date;
}

export type ClaimLogicalRequestResult =
  | {
      ok: true;
      logicalRequestId: string;
      dayKey: string;
      periodKey: string;
    }
  | {
      ok: false;
      reason: 'idempotency_conflict' | 'duplicate_in_progress' | 'duplicate_completed' | 'accounting_failure';
      existingStatus?: LogicalRequestStatus;
      existingLogicalRequestId?: string;
      detail: string;
    };

export interface UpdateLogicalRequestInput {
  logicalRequestId: string;
  status: LogicalRequestStatus;
  allowanceHoldStatus?: AllowanceHoldStatus;
  allowancePeriodKey?: string | null;
  allowanceDayKey?: string | null;
  allowanceIsAdminDev?: boolean;
  winningAttemptId?: string | null;
  winningProvider?: string | null;
  errorCategory?: string;
  completed?: boolean;
  now?: Date;
}

export interface ReserveCallInput {
  requestId: string; // Unique attempt ID (e.g. logicalRequestId:cloudflare)
  logicalRequestId?: string;
  workspaceId?: number | null;
  provider: DurableProviderId;
  model: string;
  userId?: number | null;
  isAdminDiagnostic?: boolean;
  dayKey: string;
  periodKey?: string;
  estimatedInputTokens: number;
  reservedUnits: number;
  dailyRequestCap: number;
  dailyUnitCap: number;
  /** Explicit cumulative allocation identity (persisted & used on settlement/recovery). */
  allocationKey?: string;
  allocationTotalTokens?: number | null;
  allocationExpiresAtIso?: string | null;
  allowanceHoldStatus?: AllowanceHoldStatus;
  staleTtlMs?: number;
  now?: Date;
}

export type ReserveCallFailureReason =
  | 'duplicate_request'
  | 'internal_safety_cap_exhausted'
  | 'upstream_daily_exhausted'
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
      model: string;
      allocationKey: string;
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
  validationRejected?: boolean;
  allowanceHoldStatus?: AllowanceHoldStatus;
  allowanceCommitted?: boolean;
  /** When true, marks the shared provider_quota_locks row exhausted for this UTC day. */
  markUpstreamDailyExhausted?: boolean;
  upstreamExhaustedReason?: string;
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

export interface ReclaimResult {
  reclaimedAttempts: number;
  reclaimedAllowanceHolds: number;
  errors: number;
}

export interface ProviderDayUsageSnapshot {
  attemptedRequests: number;
  succeededRequests: number;
  failedRequests: number;
  reservedRequests: number;
  billableTokensEffective: number;
  estimatedQuotaUnits: number;
  inputTokensReported: number | null;
  outputTokensReported: number | null;
  reasoningTokensReported?: number | null;
  billableTokensReported: number | null;
}

export interface DurableAccountingStore {
  readonly isDurablePostgres: boolean;
  checkReadiness(options?: { force?: boolean }): Promise<DurableAccountingReadiness>;
  claimLogicalRequest(input: ClaimLogicalRequestInput): Promise<ClaimLogicalRequestResult>;
  updateLogicalRequest(input: UpdateLogicalRequestInput): Promise<boolean>;
  reserveCall(input: ReserveCallInput): Promise<ReserveCallResult>;
  settleCall(input: SettleCallInput): Promise<SettleCallResult>;
  reclaimStaleReservations(now?: Date): Promise<number>;
  reclaimStaleWithAllowance(now?: Date): Promise<ReclaimResult>;
  getProviderDayUsage(dayKey: string, provider: DurableProviderId): Promise<ProviderDayUsageSnapshot | null>;
}

const DEFAULT_STALE_RESERVATION_TTL_MS = 90_000;
const READINESS_CACHE_TTL_MS = 30_000;
const RECOVERY_BATCH_LIMIT = 50;

export function getUtcDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getUtcPeriodKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/**
 * Generates a privacy-preserving SHA-256 request fingerprint for idempotency checks.
 * Never returns or persists raw prompt text.
 */
export function buildRequestFingerprint(parts: {
  mode: string;
  preference?: string;
  action?: string;
  style?: string;
  targetProvider?: string;
  targetModel?: string;
  prompt: string;
}): string {
  const canonical = JSON.stringify([
    parts.mode,
    parts.preference ?? '',
    parts.action ?? '',
    parts.style ?? '',
    parts.targetProvider ?? '',
    parts.targetModel ?? '',
    parts.prompt,
  ]);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Checks strictly whether the env flag is enabled.
 * NOTE: Do NOT treat this alone as readiness — always pair with store.checkReadiness()!
 */
export function isPostgresDurableAccountingFlagEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.DURABLE_ACCOUNTING_ENABLED ?? '').trim().toLowerCase() === 'true';
}

/** Backward-compatible alias (checks flag only; runtime dispatch uses checkReadiness()). */
export function isPostgresDurableAccountingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isPostgresDurableAccountingFlagEnabled(env);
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
 * Resolves a deterministic, non-empty allocation identity key for BIVIA calls.
 */
export function resolveBiviaAllocationKey(inputKey?: string | null, expiresAtIso?: string | null): string {
  const cleaned = (inputKey ?? '').trim();
  if (cleaned) return cleaned.slice(0, 120);
  if (expiresAtIso && expiresAtIso.trim()) {
    return `bivia_alloc_${expiresAtIso.trim().slice(0, 10)}`;
  }
  return 'default_bivia_allocation';
}

/**
 * PostgreSQL-backed durable accounting store using short Drizzle transactions,
 * provider-wide SELECT ... FOR UPDATE locking, atomic conditional settlements,
 * and FOR UPDATE SKIP LOCKED multi-instance stale reservation recovery.
 * Zero DB locks are ever held during external HTTP calls.
 */
export class PostgresDurableAccountingStore implements DurableAccountingStore {
  readonly isDurablePostgres = true;
  private cachedReadiness: DurableAccountingReadiness | null = null;
  private cachedAtMs = 0;

  async checkReadiness(options?: { force?: boolean }): Promise<DurableAccountingReadiness> {
    const now = new Date();
    const nowMs = now.getTime();
    const flagEnabled = isPostgresDurableAccountingFlagEnabled();

    if (!options?.force && this.cachedReadiness && nowMs - this.cachedAtMs < READINESS_CACHE_TTL_MS) {
      return { ...this.cachedReadiness, flagEnabled };
    }

    if (!flagEnabled) {
      const result: DurableAccountingReadiness = {
        ready: false,
        flagEnabled: false,
        dbConnected: false,
        schemaVerified: false,
        schemaVersion: null,
        missingTables: [],
        reason: 'DURABLE_ACCOUNTING_ENABLED is not true (safe default).',
        checkedAtIso: now.toISOString(),
      };
      this.cachedReadiness = result;
      this.cachedAtMs = nowMs;
      return result;
    }

    try {
      await db.execute(sql`SELECT 1`);
    } catch {
      const result: DurableAccountingReadiness = {
        ready: false,
        flagEnabled: true,
        dbConnected: false,
        schemaVerified: false,
        schemaVersion: null,
        missingTables: [],
        reason: 'PostgreSQL connectivity check failed.',
        checkedAtIso: now.toISOString(),
      };
      this.cachedReadiness = result;
      this.cachedAtMs = nowMs;
      return result;
    }

    try {
      const tableRes = await db.execute(sql`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN (${sql.join(
            REQUIRED_ACCOUNTING_TABLES.map((t) => sql`${t}`),
            sql`, `
          )})
      `);
      const present = new Set<string>(
        ((tableRes as { rows?: Array<{ table_name?: string }> }).rows ?? [])
          .map((r) => String(r.table_name ?? ''))
          .filter(Boolean)
      );
      const missingTables = REQUIRED_ACCOUNTING_TABLES.filter((t) => !present.has(t));
      if (missingTables.length > 0) {
        const result: DurableAccountingReadiness = {
          ready: false,
          flagEnabled: true,
          dbConnected: true,
          schemaVerified: false,
          schemaVersion: null,
          missingTables,
          reason: `Required accounting tables missing (${missingTables.length}). Apply drizzle/0002_stage2a7d_production_accounting.sql after review.`,
          checkedAtIso: now.toISOString(),
        };
        this.cachedReadiness = result;
        this.cachedAtMs = nowMs;
        return result;
      }

      const verRes = await db.execute(sql`
        SELECT version FROM accounting_schema_versions
        WHERE version = ${STAGE2A7D_SCHEMA_VERSION}
        LIMIT 1
      `);
      const verRows = (verRes as { rows?: Array<{ version?: string }> }).rows ?? [];
      const version = verRows[0]?.version ? String(verRows[0].version) : null;
      const schemaVerified = version === STAGE2A7D_SCHEMA_VERSION;

      const result: DurableAccountingReadiness = {
        ready: schemaVerified,
        flagEnabled: true,
        dbConnected: true,
        schemaVerified,
        schemaVersion: version,
        missingTables: [],
        reason: schemaVerified
          ? 'PostgreSQL durable accounting verified and ready.'
          : `Schema version ${STAGE2A7D_SCHEMA_VERSION} not recorded in accounting_schema_versions.`,
        checkedAtIso: now.toISOString(),
      };
      this.cachedReadiness = result;
      this.cachedAtMs = nowMs;
      return result;
    } catch {
      const result: DurableAccountingReadiness = {
        ready: false,
        flagEnabled: true,
        dbConnected: true,
        schemaVerified: false,
        schemaVersion: null,
        missingTables: [...REQUIRED_ACCOUNTING_TABLES],
        reason: 'Schema compatibility check failed.',
        checkedAtIso: now.toISOString(),
      };
      this.cachedReadiness = result;
      this.cachedAtMs = nowMs;
      return result;
    }
  }

  async claimLogicalRequest(input: ClaimLogicalRequestInput): Promise<ClaimLogicalRequestResult> {
    const now = input.now ?? new Date();
    const expiresAt = new Date(now.getTime() + (input.staleTtlMs ?? DEFAULT_STALE_RESERVATION_TTL_MS));
    try {
      return await db.transaction(async (tx) => {
        const inserted = await tx
          .insert(refinementRequests)
          .values({
            logicalRequestId: input.logicalRequestId,
            workspaceId: input.workspaceId,
            userId: input.userId,
            idempotencyKey: input.idempotencyKey,
            requestFingerprint: input.requestFingerprint,
            dayKey: input.dayKey,
            periodKey: input.periodKey,
            status: 'claimed',
            expiresAt,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({
            target: [
              refinementRequests.workspaceId,
              refinementRequests.userId,
              refinementRequests.idempotencyKey,
            ],
          })
          .returning({ logicalRequestId: refinementRequests.logicalRequestId });

        if (inserted.length > 0) {
          return {
            ok: true as const,
            logicalRequestId: inserted[0].logicalRequestId,
            dayKey: input.dayKey,
            periodKey: input.periodKey,
          };
        }

        const existingRows = await tx
          .select()
          .from(refinementRequests)
          .where(
            and(
              eq(refinementRequests.workspaceId, input.workspaceId),
              eq(refinementRequests.userId, input.userId),
              eq(refinementRequests.idempotencyKey, input.idempotencyKey)
            )
          )
          .limit(1);
        const existing = existingRows[0];
        if (!existing) {
          return {
            ok: false as const,
            reason: 'accounting_failure' as const,
            detail: 'Failed to inspect existing idempotency claim.',
          };
        }
        if (existing.requestFingerprint !== input.requestFingerprint) {
          return {
            ok: false as const,
            reason: 'idempotency_conflict' as const,
            existingStatus: existing.status as LogicalRequestStatus,
            existingLogicalRequestId: existing.logicalRequestId,
            detail: 'Idempotency key was already used for a different request payload.',
          };
        }
        if (existing.status === 'claimed' || existing.status === 'in_progress') {
          return {
            ok: false as const,
            reason: 'duplicate_in_progress' as const,
            existingStatus: existing.status as LogicalRequestStatus,
            existingLogicalRequestId: existing.logicalRequestId,
            detail: 'An identical request is already in progress.',
          };
        }
        return {
          ok: false as const,
          reason: 'duplicate_completed' as const,
          existingStatus: existing.status as LogicalRequestStatus,
          existingLogicalRequestId: existing.logicalRequestId,
          detail: 'This idempotency key has already been processed.',
        };
      });
    } catch {
      return {
        ok: false,
        reason: 'accounting_failure',
        detail: 'Durable idempotency claim failed — external dispatch blocked.',
      };
    }
  }

  async updateLogicalRequest(input: UpdateLogicalRequestInput): Promise<boolean> {
    const now = input.now ?? new Date();
    try {
      const patch: Record<string, unknown> = {
        status: input.status,
        updatedAt: now,
      };
      if (input.allowanceHoldStatus !== undefined) patch.allowanceHoldStatus = input.allowanceHoldStatus;
      if (input.allowancePeriodKey !== undefined) patch.allowancePeriodKey = input.allowancePeriodKey;
      if (input.allowanceDayKey !== undefined) patch.allowanceDayKey = input.allowanceDayKey;
      if (input.allowanceIsAdminDev !== undefined) patch.allowanceIsAdminDev = input.allowanceIsAdminDev;
      if (input.winningAttemptId !== undefined) patch.winningAttemptId = input.winningAttemptId;
      if (input.winningProvider !== undefined) patch.winningProvider = input.winningProvider;
      if (input.errorCategory !== undefined) patch.errorCategory = input.errorCategory;
      if (input.completed) patch.completedAt = now;

      await db
        .update(refinementRequests)
        .set(patch)
        .where(eq(refinementRequests.logicalRequestId, input.logicalRequestId));
      return true;
    } catch {
      return false;
    }
  }

  async reserveCall(input: ReserveCallInput): Promise<ReserveCallResult> {
    const now = input.now ?? new Date();
    const expiresAt = new Date(now.getTime() + (input.staleTtlMs ?? DEFAULT_STALE_RESERVATION_TTL_MS));
    const periodKey = input.periodKey ?? input.dayKey.slice(0, 7);
    const allocationKey =
      input.provider === 'bivia'
        ? resolveBiviaAllocationKey(input.allocationKey, input.allocationExpiresAtIso)
        : '';
    const reservedUnits =
      input.provider === 'bivia'
        ? Math.max(BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST, Math.ceil(input.reservedUnits))
        : Math.max(0, input.reservedUnits);

    try {
      return await db.transaction(async (tx) => {
        // 1. Unique attempt-level idempotency check
        const existing = await tx
          .select({ id: providerCallReservations.id })
          .from(providerCallReservations)
          .where(eq(providerCallReservations.requestId, input.requestId))
          .limit(1);
        if (existing.length > 0) {
          return {
            ok: false as const,
            reason: 'duplicate_request' as const,
            detail: `Attempt ${input.requestId} has already been reserved or processed.`,
          };
        }

        // 2. Lock provider-wide quota row across ALL models sharing (day_key, provider)
        await tx
          .insert(providerQuotaLocks)
          .values({
            dayKey: input.dayKey,
            provider: input.provider,
          })
          .onConflictDoNothing({
            target: [providerQuotaLocks.dayKey, providerQuotaLocks.provider],
          });

        const lockRows = await tx
          .select()
          .from(providerQuotaLocks)
          .where(
            and(
              eq(providerQuotaLocks.dayKey, input.dayKey),
              eq(providerQuotaLocks.provider, input.provider)
            )
          )
          .for('update');
        const lockRow = lockRows[0];
        if (!lockRow) {
          return {
            ok: false as const,
            reason: 'accounting_failure' as const,
            detail: 'Failed to acquire provider-wide quota lock row.',
          };
        }

        if (lockRow.upstreamDailyExhausted) {
          return {
            ok: false as const,
            reason: 'upstream_daily_exhausted' as const,
            detail:
              lockRow.upstreamExhaustedReason ||
              `${input.provider} confirmed upstream daily quota exhausted for ${input.dayKey}.`,
          };
        }

        // Provider-wide enforcement across ALL models + outstanding reservations
        const projectedRequests = lockRow.attemptedRequests + lockRow.reservedRequests + 1;
        const projectedUnits = lockRow.consumedUnits + lockRow.reservedUnits + reservedUnits;

        if (input.dailyRequestCap <= 0 || projectedRequests > input.dailyRequestCap) {
          return {
            ok: false as const,
            reason: 'internal_safety_cap_exhausted' as const,
            detail: `${input.provider} provider-wide daily request safety cap reached (${input.dailyRequestCap}/day).`,
          };
        }
        if (input.dailyUnitCap <= 0 || projectedUnits > input.dailyUnitCap) {
          return {
            ok: false as const,
            reason: 'internal_safety_cap_exhausted' as const,
            detail: `${input.provider} provider-wide daily unit safety cap reached.`,
          };
        }

        // 3. BIVIA cumulative allocation protection with row-level lock & persisted allocationKey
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
          await tx
            .insert(biviaAllocationLedger)
            .values({
              allocationKey,
              configuredTotalTokens: input.allocationTotalTokens,
              expiresAtIso: input.allocationExpiresAtIso,
            })
            .onConflictDoNothing({ target: biviaAllocationLedger.allocationKey });

          const allocRows = await tx
            .select()
            .from(biviaAllocationLedger)
            .where(eq(biviaAllocationLedger.allocationKey, allocationKey))
            .for('update');
          const alloc = allocRows[0];
          if (!alloc) {
            return {
              ok: false as const,
              reason: 'accounting_failure' as const,
              detail: 'Failed to lock durable BIVIA allocation ledger.',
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

        // 4. Ensure model-level reporting row exists
        await tx
          .insert(providerDailyUsage)
          .values({
            dayKey: input.dayKey,
            provider: input.provider,
            model: input.model,
          })
          .onConflictDoNothing({
            target: [
              providerDailyUsage.dayKey,
              providerDailyUsage.provider,
              providerDailyUsage.model,
            ],
          });

        // 5. Persist reservation row BEFORE returning (and BEFORE any HTTP call!)
        await tx.insert(providerCallReservations).values({
          requestId: input.requestId,
          logicalRequestId: input.logicalRequestId ?? '',
          workspaceId: input.workspaceId ?? null,
          dayKey: input.dayKey,
          periodKey,
          provider: input.provider,
          model: input.model,
          allocationKey,
          userId: input.userId ?? null,
          isAdminDiagnostic: Boolean(input.isAdminDiagnostic),
          status: 'reserved',
          reservedUnits,
          reservedInputTokens: Math.max(0, Math.ceil(input.estimatedInputTokens)),
          allowanceHoldStatus: input.allowanceHoldStatus ?? 'none',
          expiresAt,
          createdAt: now,
          updatedAt: now,
        });

        await tx
          .update(providerQuotaLocks)
          .set({
            reservedRequests: sql`${providerQuotaLocks.reservedRequests} + 1`,
            reservedUnits: sql`${providerQuotaLocks.reservedUnits} + ${reservedUnits}`,
            updatedAt: now,
          })
          .where(eq(providerQuotaLocks.id, lockRow.id));

        await tx
          .update(providerDailyUsage)
          .set({
            reservedRequests: sql`${providerDailyUsage.reservedRequests} + 1`,
            estimatedQuotaUnits:
              input.provider === 'bivia'
                ? sql`${providerDailyUsage.estimatedQuotaUnits}`
                : sql`COALESCE(${providerDailyUsage.estimatedQuotaUnits}, 0) + ${reservedUnits}`,
            billableTokensEffective:
              input.provider === 'bivia'
                ? sql`${providerDailyUsage.billableTokensEffective} + ${reservedUnits}`
                : sql`${providerDailyUsage.billableTokensEffective}`,
            updatedAt: now,
          })
          .where(
            and(
              eq(providerDailyUsage.dayKey, input.dayKey),
              eq(providerDailyUsage.provider, input.provider),
              eq(providerDailyUsage.model, input.model)
            )
          );

        return {
          ok: true as const,
          requestId: input.requestId,
          dayKey: input.dayKey,
          provider: input.provider,
          model: input.model,
          allocationKey,
          reservedUnits,
          expiresAtIso: expiresAt.toISOString(),
        };
      });
    } catch {
      return {
        ok: false,
        reason: 'accounting_failure',
        detail: 'Durable PostgreSQL accounting reservation failed — external call blocked fail-closed.',
      };
    }
  }

  async settleCall(input: SettleCallInput): Promise<SettleCallResult> {
    const now = input.now ?? new Date();
    try {
      return await db.transaction(async (tx) => {
        // Atomic conditional transition: ONLY ONE caller (settlement OR recovery) can win!
        const candidateRows = await tx
          .select()
          .from(providerCallReservations)
          .where(eq(providerCallReservations.requestId, input.requestId))
          .limit(1);
        const existing = candidateRows[0];
        if (!existing) {
          return { ok: false, alreadySettled: false, notFound: true, effectiveBillableTokens: 0 };
        }
        if (existing.status !== 'reserved') {
          return {
            ok: true,
            alreadySettled: true,
            effectiveBillableTokens: existing.effectiveBillableTokens ?? 0,
            status: existing.status as ReservationStatus,
          };
        }

        const provider = existing.provider as DurableProviderId;
        const effectiveBillable = computeEffectiveBillable(
          provider,
          input.outcome,
          existing.reservedUnits,
          input.reportedBillableTokens,
          input.reportedInputTokens
        );
        const settledUnits =
          input.outcome === 'released_before_send'
            ? 0
            : input.settledUnits ?? (provider === 'bivia' ? effectiveBillable : existing.reservedUnits);

        const claimedRows = await tx
          .update(providerCallReservations)
          .set({
            status: input.outcome,
            settledUnits,
            reportedInputTokens: input.reportedInputTokens ?? null,
            reportedOutputTokens: input.reportedOutputTokens ?? null,
            reportedReasoningTokens: input.reportedReasoningTokens ?? null,
            reportedBillableTokens: input.reportedBillableTokens ?? null,
            effectiveBillableTokens: effectiveBillable,
            outcomeKind: input.outcomeKind ?? input.outcome,
            failureCategory: input.failureCategory ?? 'none',
            validationRejected: Boolean(input.validationRejected),
            allowanceHoldStatus:
              input.allowanceHoldStatus ??
              (input.allowanceCommitted ? 'committed' : existing.allowanceHoldStatus),
            allowanceCommitted: Boolean(input.allowanceCommitted),
            settledAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(providerCallReservations.id, existing.id),
              eq(providerCallReservations.status, 'reserved')
            )
          )
          .returning();

        const row = claimedRows[0];
        if (!row) {
          // Lost race to stale recovery or concurrent settlement — do NOT double-update counters!
          const fresh = await tx
            .select()
            .from(providerCallReservations)
            .where(eq(providerCallReservations.id, existing.id))
            .limit(1);
          return {
            ok: true,
            alreadySettled: true,
            effectiveBillableTokens: fresh[0]?.effectiveBillableTokens ?? 0,
            status: (fresh[0]?.status ?? 'expired_reclaimed') as ReservationStatus,
          };
        }

        const isAttempt = input.outcome !== 'released_before_send';
        const consumedDelta =
          input.outcome === 'released_before_send'
            ? 0
            : provider === 'bivia'
              ? effectiveBillable
              : settledUnits;

        // Update provider-wide quota lock row atomically
        const lockSet: Record<string, unknown> = {
          reservedRequests: sql`GREATEST(0, ${providerQuotaLocks.reservedRequests} - 1)`,
          reservedUnits: sql`GREATEST(0, ${providerQuotaLocks.reservedUnits} - ${row.reservedUnits})`,
          attemptedRequests: isAttempt
            ? sql`${providerQuotaLocks.attemptedRequests} + 1`
            : sql`${providerQuotaLocks.attemptedRequests}`,
          consumedUnits: sql`GREATEST(0, ${providerQuotaLocks.consumedUnits} + ${consumedDelta})`,
          updatedAt: now,
        };
        if (input.markUpstreamDailyExhausted) {
          lockSet.upstreamDailyExhausted = true;
          lockSet.upstreamExhaustedReason = (input.upstreamExhaustedReason ?? 'Confirmed upstream daily quota exhausted.').slice(0, 220);
        }
        await tx
          .update(providerQuotaLocks)
          .set(lockSet)
          .where(
            and(
              eq(providerQuotaLocks.dayKey, row.dayKey),
              eq(providerQuotaLocks.provider, row.provider)
            )
          );

        // Update model-level reporting row using atomic SQL increments
        const inTok = typeof input.reportedInputTokens === 'number' && input.reportedInputTokens >= 0
          ? Math.ceil(input.reportedInputTokens)
          : null;
        const outTok = typeof input.reportedOutputTokens === 'number' && input.reportedOutputTokens >= 0
          ? Math.ceil(input.reportedOutputTokens)
          : null;
        const reasTok = typeof input.reportedReasoningTokens === 'number' && input.reportedReasoningTokens >= 0
          ? Math.ceil(input.reportedReasoningTokens)
          : null;
        const billTok = typeof input.reportedBillableTokens === 'number' && input.reportedBillableTokens >= 0
          ? Math.ceil(input.reportedBillableTokens)
          : null;

        await tx
          .update(providerDailyUsage)
          .set({
            reservedRequests: sql`GREATEST(0, ${providerDailyUsage.reservedRequests} - 1)`,
            attemptedRequests: isAttempt
              ? sql`${providerDailyUsage.attemptedRequests} + 1`
              : sql`${providerDailyUsage.attemptedRequests}`,
            succeededRequests:
              input.outcome === 'settled_success'
                ? sql`${providerDailyUsage.succeededRequests} + 1`
                : sql`${providerDailyUsage.succeededRequests}`,
            failedRequests:
              input.outcome === 'settled_failed'
                ? sql`${providerDailyUsage.failedRequests} + 1`
                : sql`${providerDailyUsage.failedRequests}`,
            inputTokensReported:
              inTok !== null
                ? sql`COALESCE(${providerDailyUsage.inputTokensReported}, 0) + ${inTok}`
                : sql`${providerDailyUsage.inputTokensReported}`,
            outputTokensReported:
              outTok !== null
                ? sql`COALESCE(${providerDailyUsage.outputTokensReported}, 0) + ${outTok}`
                : sql`${providerDailyUsage.outputTokensReported}`,
            reasoningTokensReported:
              reasTok !== null
                ? sql`COALESCE(${providerDailyUsage.reasoningTokensReported}, 0) + ${reasTok}`
                : sql`${providerDailyUsage.reasoningTokensReported}`,
            billableTokensReported:
              billTok !== null
                ? sql`COALESCE(${providerDailyUsage.billableTokensReported}, 0) + ${billTok}`
                : sql`${providerDailyUsage.billableTokensReported}`,
            billableTokensEffective:
              provider === 'bivia'
                ? sql`GREATEST(0, ${providerDailyUsage.billableTokensEffective} + ${effectiveBillable - row.reservedUnits})`
                : sql`${providerDailyUsage.billableTokensEffective}`,
            estimatedQuotaUnits:
              provider === 'bivia'
                ? sql`${providerDailyUsage.estimatedQuotaUnits}`
                : sql`GREATEST(0, COALESCE(${providerDailyUsage.estimatedQuotaUnits}, 0) + ${settledUnits - row.reservedUnits})`,
            abstentionCount: input.abstained
              ? sql`${providerDailyUsage.abstentionCount} + 1`
              : sql`${providerDailyUsage.abstentionCount}`,
            lowConfidenceCount: input.lowConfidence
              ? sql`${providerDailyUsage.lowConfidenceCount} + 1`
              : sql`${providerDailyUsage.lowConfidenceCount}`,
            confidenceSum:
              typeof input.confidence === 'number' && Number.isFinite(input.confidence)
                ? sql`${providerDailyUsage.confidenceSum} + ${input.confidence}`
                : sql`${providerDailyUsage.confidenceSum}`,
            confidenceCount:
              typeof input.confidence === 'number' && Number.isFinite(input.confidence)
                ? sql`${providerDailyUsage.confidenceCount} + 1`
                : sql`${providerDailyUsage.confidenceCount}`,
            updatedAt: now,
          })
          .where(
            and(
              eq(providerDailyUsage.dayKey, row.dayKey),
              eq(providerDailyUsage.provider, row.provider),
              eq(providerDailyUsage.model, row.model)
            )
          );

        // Use the persisted allocationKey from the reservation row — never hardcode!
        if (provider === 'bivia') {
          const allocKey = resolveBiviaAllocationKey(row.allocationKey, null);
          await tx
            .update(biviaAllocationLedger)
            .set({
              reservedTokens: sql`GREATEST(0, ${biviaAllocationLedger.reservedTokens} - ${row.reservedUnits})`,
              consumedTokensEffective: sql`${biviaAllocationLedger.consumedTokensEffective} + ${effectiveBillable}`,
              updatedAt: now,
            })
            .where(eq(biviaAllocationLedger.allocationKey, allocKey));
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
    const res = await this.reclaimStaleWithAllowance(now);
    return res.reclaimedAttempts;
  }

  async reclaimStaleWithAllowance(now: Date = new Date()): Promise<ReclaimResult> {
    const result: ReclaimResult = { reclaimedAttempts: 0, reclaimedAllowanceHolds: 0, errors: 0 };
    try {
      await db.transaction(async (tx) => {
        // FOR UPDATE SKIP LOCKED ensures multiple server instances never contend or double-reclaim.
        const staleRows = await tx
          .select()
          .from(providerCallReservations)
          .where(
            and(
              eq(providerCallReservations.status, 'reserved'),
              lt(providerCallReservations.expiresAt, now)
            )
          )
          .limit(RECOVERY_BATCH_LIMIT)
          .for('update', { skipLocked: true });

        for (const row of staleRows) {
          // Conservative accounting: uncertain dispatch outcomes count as attempted & consumed.
          const updated = await tx
            .update(providerCallReservations)
            .set({
              status: 'expired_reclaimed',
              outcomeKind: 'stale_timeout_reclaimed',
              failureCategory: 'stale_reservation',
              effectiveBillableTokens: Math.ceil(row.reservedUnits),
              settledUnits: row.reservedUnits,
              settledAt: now,
              updatedAt: now,
            })
            .where(
              and(
                eq(providerCallReservations.id, row.id),
                eq(providerCallReservations.status, 'reserved')
              )
            )
            .returning({ id: providerCallReservations.id });
          if (updated.length === 0) continue;

          await tx
            .update(providerQuotaLocks)
            .set({
              reservedRequests: sql`GREATEST(0, ${providerQuotaLocks.reservedRequests} - 1)`,
              reservedUnits: sql`GREATEST(0, ${providerQuotaLocks.reservedUnits} - ${row.reservedUnits})`,
              attemptedRequests: sql`${providerQuotaLocks.attemptedRequests} + 1`,
              consumedUnits: sql`${providerQuotaLocks.consumedUnits} + ${row.reservedUnits}`,
              updatedAt: now,
            })
            .where(
              and(
                eq(providerQuotaLocks.dayKey, row.dayKey),
                eq(providerQuotaLocks.provider, row.provider)
              )
            );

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
            const allocKey = resolveBiviaAllocationKey(row.allocationKey, null);
            await tx
              .update(biviaAllocationLedger)
              .set({
                reservedTokens: sql`GREATEST(0, ${biviaAllocationLedger.reservedTokens} - ${row.reservedUnits})`,
                consumedTokensEffective: sql`${biviaAllocationLedger.consumedTokensEffective} + ${Math.ceil(row.reservedUnits)}`,
                updatedAt: now,
              })
              .where(eq(biviaAllocationLedger.allocationKey, allocKey));
          }
          result.reclaimedAttempts += 1;
        }

        // Recover abandoned customer allowance holds atomically on their ORIGINAL period/day keys.
        const abandonedReqs = await tx
          .select()
          .from(refinementRequests)
          .where(
            and(
              inArray(refinementRequests.allowanceHoldStatus, ['held', 'pending_recovery']),
              lt(refinementRequests.expiresAt, now)
            )
          )
          .limit(RECOVERY_BATCH_LIMIT)
          .for('update', { skipLocked: true });

        for (const reqRow of abandonedReqs) {
          const claimedReq = await tx
            .update(refinementRequests)
            .set({
              allowanceHoldStatus: 'released',
              status:
                reqRow.status === 'claimed' || reqRow.status === 'in_progress'
                  ? 'expired_reclaimed'
                  : reqRow.status,
              updatedAt: now,
            })
            .where(
              and(
                eq(refinementRequests.id, reqRow.id),
                inArray(refinementRequests.allowanceHoldStatus, ['held', 'pending_recovery'])
              )
            )
            .returning({ id: refinementRequests.id });
          if (claimedReq.length === 0) continue;

          if (reqRow.allowancePeriodKey) {
            await tx
              .update(managedAiMonthlyUsage)
              .set({
                refinementsReserved: sql`GREATEST(0, ${managedAiMonthlyUsage.refinementsReserved} - 1)`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(managedAiMonthlyUsage.userId, reqRow.userId),
                  eq(managedAiMonthlyUsage.periodKey, reqRow.allowancePeriodKey)
                )
              );
          }
          if (reqRow.allowanceDayKey) {
            await tx
              .update(managedAiDailyUsage)
              .set({
                requestsReserved: sql`GREATEST(0, ${managedAiDailyUsage.requestsReserved} - 1)`,
                updatedAt: now,
              })
              .where(eq(managedAiDailyUsage.dayKey, reqRow.allowanceDayKey));
          }
          result.reclaimedAllowanceHolds += 1;
        }
      });
    } catch {
      result.errors += 1;
    }
    return result;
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
          reasoningTokensReported: addNullable(acc.reasoningTokensReported, r.reasoningTokensReported),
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
          reasoningTokensReported: null as number | null,
          billableTokensReported: null as number | null,
        }
      );
    } catch {
      return null;
    }
  }
}

interface MemLogicalRequest {
  logicalRequestId: string;
  workspaceId: number;
  userId: number;
  idempotencyKey: string;
  requestFingerprint: string;
  dayKey: string;
  periodKey: string;
  status: LogicalRequestStatus;
  allowanceHoldStatus: AllowanceHoldStatus;
  allowancePeriodKey?: string | null;
  allowanceDayKey?: string | null;
  expiresAtMs: number;
}

interface MemReservation {
  requestId: string;
  logicalRequestId: string;
  dayKey: string;
  provider: DurableProviderId;
  model: string;
  status: ReservationStatus;
  reservedUnits: number;
  effectiveBillableTokens: number;
  expiresAtMs: number;
  allocationKey: string;
  validationRejected: boolean;
  allowanceHoldStatus: AllowanceHoldStatus;
}

interface MemProviderLock {
  attemptedRequests: number;
  reservedRequests: number;
  consumedUnits: number;
  reservedUnits: number;
  upstreamDailyExhausted: boolean;
  upstreamExhaustedReason: string;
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
  reasoningTokensReported: number | null;
  billableTokensReported: number | null;
}

/**
 * Strictly for unit & logic tests — NEVER accepted for production PostgreSQL enforcement.
 */
export class InMemoryDurableAccountingStore implements DurableAccountingStore {
  readonly isDurablePostgres = false;
  private logicalRequests = new Map<string, MemLogicalRequest>();
  private logicalById = new Map<string, MemLogicalRequest>();
  private reservations = new Map<string, MemReservation>();
  private locks = new Map<string, MemProviderLock>();
  private daily = new Map<string, MemDayBucket>();
  private allocations = new Map<string, { consumed: number; reserved: number; expiresAtIso: string }>();
  public simulateFailure = false;
  public simulateSettlementFailure = false;
  public simulateReady = true;

  private getOrCreateLock(dayKey: string, provider: DurableProviderId): MemProviderLock {
    const k = `${dayKey}:${provider}`;
    let l = this.locks.get(k);
    if (!l) {
      l = {
        attemptedRequests: 0,
        reservedRequests: 0,
        consumedUnits: 0,
        reservedUnits: 0,
        upstreamDailyExhausted: false,
        upstreamExhaustedReason: '',
      };
      this.locks.set(k, l);
    }
    return l;
  }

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
        reasoningTokensReported: null,
        billableTokensReported: null,
      };
      this.daily.set(k, b);
    }
    return b;
  }

  async checkReadiness(): Promise<DurableAccountingReadiness> {
    const ready = !this.simulateFailure && this.simulateReady;
    return {
      ready,
      flagEnabled: this.simulateReady,
      dbConnected: !this.simulateFailure,
      schemaVerified: ready,
      schemaVersion: ready ? STAGE2A7D_SCHEMA_VERSION : null,
      missingTables: ready ? [] : [...REQUIRED_ACCOUNTING_TABLES],
      reason: ready
        ? 'In-memory test double ready (NOT real PostgreSQL).'
        : 'In-memory test double simulating unavailable accounting.',
      checkedAtIso: new Date().toISOString(),
    };
  }

  async claimLogicalRequest(input: ClaimLogicalRequestInput): Promise<ClaimLogicalRequestResult> {
    if (this.simulateFailure) {
      return {
        ok: false,
        reason: 'accounting_failure',
        detail: 'Simulated accounting failure.',
      };
    }
    const key = `${input.workspaceId}:${input.userId}:${input.idempotencyKey}`;
    const existing = this.logicalRequests.get(key);
    if (existing) {
      if (existing.requestFingerprint !== input.requestFingerprint) {
        return {
          ok: false,
          reason: 'idempotency_conflict',
          existingStatus: existing.status,
          existingLogicalRequestId: existing.logicalRequestId,
          detail: 'Idempotency key reused with incompatible request payload.',
        };
      }
      if (existing.status === 'claimed' || existing.status === 'in_progress') {
        return {
          ok: false,
          reason: 'duplicate_in_progress',
          existingStatus: existing.status,
          existingLogicalRequestId: existing.logicalRequestId,
          detail: 'An identical request is already in progress.',
        };
      }
      return {
        ok: false,
        reason: 'duplicate_completed',
        existingStatus: existing.status,
        existingLogicalRequestId: existing.logicalRequestId,
        detail: 'This idempotency key has already been processed.',
      };
    }
    const now = input.now ?? new Date();
    const rec: MemLogicalRequest = {
      logicalRequestId: input.logicalRequestId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: input.requestFingerprint,
      dayKey: input.dayKey,
      periodKey: input.periodKey,
      status: 'claimed',
      allowanceHoldStatus: 'none',
      expiresAtMs: now.getTime() + (input.staleTtlMs ?? DEFAULT_STALE_RESERVATION_TTL_MS),
    };
    this.logicalRequests.set(key, rec);
    this.logicalById.set(input.logicalRequestId, rec);
    return {
      ok: true,
      logicalRequestId: input.logicalRequestId,
      dayKey: input.dayKey,
      periodKey: input.periodKey,
    };
  }

  async updateLogicalRequest(input: UpdateLogicalRequestInput): Promise<boolean> {
    if (this.simulateFailure) return false;
    const rec = this.logicalById.get(input.logicalRequestId);
    if (!rec) return false;
    rec.status = input.status;
    if (input.allowanceHoldStatus !== undefined) rec.allowanceHoldStatus = input.allowanceHoldStatus;
    if (input.allowancePeriodKey !== undefined) rec.allowancePeriodKey = input.allowancePeriodKey;
    if (input.allowanceDayKey !== undefined) rec.allowanceDayKey = input.allowanceDayKey;
    return true;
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
        detail: `Duplicate attempt ${input.requestId} blocked.`,
      };
    }

    const reservedUnits =
      input.provider === 'bivia'
        ? Math.max(BIVIA_MIN_BILLABLE_TOKENS_PER_REQUEST, Math.ceil(input.reservedUnits))
        : Math.max(0, input.reservedUnits);

    // Enforced provider-wide across ALL models sharing (dayKey, provider)
    const lock = this.getOrCreateLock(input.dayKey, input.provider);
    if (lock.upstreamDailyExhausted) {
      return {
        ok: false,
        reason: 'upstream_daily_exhausted',
        detail: lock.upstreamExhaustedReason || `${input.provider} upstream daily quota exhausted.`,
      };
    }
    if (
      input.dailyRequestCap <= 0 ||
      lock.attemptedRequests + lock.reservedRequests + 1 > input.dailyRequestCap
    ) {
      return {
        ok: false,
        reason: 'internal_safety_cap_exhausted',
        detail: `${input.provider} provider-wide daily request safety cap reached.`,
      };
    }
    if (
      input.dailyUnitCap <= 0 ||
      lock.consumedUnits + lock.reservedUnits + reservedUnits > input.dailyUnitCap
    ) {
      return {
        ok: false,
        reason: 'internal_safety_cap_exhausted',
        detail: `${input.provider} provider-wide daily unit safety cap reached.`,
      };
    }

    const allocKey =
      input.provider === 'bivia'
        ? resolveBiviaAllocationKey(input.allocationKey, input.allocationExpiresAtIso)
        : '';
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
      logicalRequestId: input.logicalRequestId ?? '',
      dayKey: input.dayKey,
      provider: input.provider,
      model: input.model,
      status: 'reserved',
      reservedUnits,
      effectiveBillableTokens: 0,
      expiresAtMs,
      allocationKey: allocKey,
      validationRejected: false,
      allowanceHoldStatus: input.allowanceHoldStatus ?? 'none',
    });
    lock.reservedRequests += 1;
    lock.reservedUnits += reservedUnits;

    const bucket = this.getOrCreateBucket(input.dayKey, input.provider);
    bucket.reservedRequests += 1;
    if (input.provider === 'bivia') bucket.billableTokensEffective += reservedUnits;
    else bucket.estimatedQuotaUnits += reservedUnits;

    return {
      ok: true,
      requestId: input.requestId,
      dayKey: input.dayKey,
      provider: input.provider,
      model: input.model,
      allocationKey: allocKey,
      reservedUnits,
      expiresAtIso: new Date(expiresAtMs).toISOString(),
    };
  }

  async settleCall(input: SettleCallInput): Promise<SettleCallResult> {
    if (this.simulateFailure || this.simulateSettlementFailure) {
      return {
        ok: false,
        alreadySettled: false,
        effectiveBillableTokens: 0,
        error: 'Simulated settlement failure',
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
    const settledUnits =
      input.outcome === 'released_before_send'
        ? 0
        : input.settledUnits ?? (row.provider === 'bivia' ? effectiveBillable : row.reservedUnits);

    row.status = input.outcome;
    row.effectiveBillableTokens = effectiveBillable;
    row.validationRejected = Boolean(input.validationRejected);
    if (input.allowanceHoldStatus) row.allowanceHoldStatus = input.allowanceHoldStatus;

    const lock = this.getOrCreateLock(row.dayKey, row.provider);
    lock.reservedRequests = Math.max(0, lock.reservedRequests - 1);
    lock.reservedUnits = Math.max(0, lock.reservedUnits - row.reservedUnits);
    if (input.outcome !== 'released_before_send') {
      lock.attemptedRequests += 1;
      lock.consumedUnits += row.provider === 'bivia' ? effectiveBillable : settledUnits;
    }
    if (input.markUpstreamDailyExhausted) {
      lock.upstreamDailyExhausted = true;
      lock.upstreamExhaustedReason = input.upstreamExhaustedReason ?? 'Upstream daily exhausted.';
    }

    const bucket = this.getOrCreateBucket(row.dayKey, row.provider);
    bucket.reservedRequests = Math.max(0, bucket.reservedRequests - 1);
    if (input.outcome !== 'released_before_send') {
      bucket.attemptedRequests += 1;
      if (input.outcome === 'settled_success') bucket.succeededRequests += 1;
      else bucket.failedRequests += 1;
    }
    bucket.inputTokensReported = addNullable(bucket.inputTokensReported, input.reportedInputTokens);
    bucket.outputTokensReported = addNullable(bucket.outputTokensReported, input.reportedOutputTokens);
    bucket.reasoningTokensReported = addNullable(bucket.reasoningTokensReported, input.reportedReasoningTokens);
    bucket.billableTokensReported = addNullable(bucket.billableTokensReported, input.reportedBillableTokens);

    if (row.provider === 'bivia') {
      bucket.billableTokensEffective = Math.max(
        0,
        bucket.billableTokensEffective + (effectiveBillable - row.reservedUnits)
      );
      const alloc = this.allocations.get(row.allocationKey);
      if (alloc) {
        alloc.reserved = Math.max(0, alloc.reserved - row.reservedUnits);
        alloc.consumed += effectiveBillable;
      }
    } else {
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
    const res = await this.reclaimStaleWithAllowance(now);
    return res.reclaimedAttempts;
  }

  async reclaimStaleWithAllowance(now: Date = new Date()): Promise<ReclaimResult> {
    const result: ReclaimResult = { reclaimedAttempts: 0, reclaimedAllowanceHolds: 0, errors: 0 };
    if (this.simulateFailure) {
      result.errors += 1;
      return result;
    }
    for (const row of this.reservations.values()) {
      if (row.status === 'reserved' && row.expiresAtMs < now.getTime()) {
        row.status = 'expired_reclaimed';
        row.effectiveBillableTokens = Math.ceil(row.reservedUnits);
        const lock = this.getOrCreateLock(row.dayKey, row.provider);
        lock.reservedRequests = Math.max(0, lock.reservedRequests - 1);
        lock.reservedUnits = Math.max(0, lock.reservedUnits - row.reservedUnits);
        lock.attemptedRequests += 1;
        lock.consumedUnits += row.reservedUnits;

        const bucket = this.getOrCreateBucket(row.dayKey, row.provider);
        bucket.reservedRequests = Math.max(0, bucket.reservedRequests - 1);
        bucket.attemptedRequests += 1;
        bucket.failedRequests += 1;
        if (row.provider === 'bivia') {
          const alloc = this.allocations.get(row.allocationKey);
          if (alloc) {
            alloc.reserved = Math.max(0, alloc.reserved - row.reservedUnits);
            alloc.consumed += Math.ceil(row.reservedUnits);
          }
        }
        result.reclaimedAttempts += 1;
      }
    }
    for (const reqRow of this.logicalById.values()) {
      if (
        (reqRow.allowanceHoldStatus === 'held' || reqRow.allowanceHoldStatus === 'pending_recovery') &&
        reqRow.expiresAtMs < now.getTime()
      ) {
        reqRow.allowanceHoldStatus = 'released';
        if (reqRow.status === 'claimed' || reqRow.status === 'in_progress') {
          reqRow.status = 'expired_reclaimed';
        }
        result.reclaimedAllowanceHolds += 1;
      }
    }
    return result;
  }

  async getProviderDayUsage(dayKey: string, provider: DurableProviderId) {
    const b = this.daily.get(`${dayKey}:${provider}`);
    return b ? { ...b } : null;
  }

  getAllocationState(allocationKey: string) {
    const a = this.allocations.get(allocationKey);
    return a ? { ...a } : null;
  }

  getLogicalRequest(logicalRequestId: string) {
    const r = this.logicalById.get(logicalRequestId);
    return r ? { ...r } : null;
  }
}

export const defaultPostgresAccountingStore = new PostgresDurableAccountingStore();

let recoveryTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Bounded startup + periodic stale reservation and allowance-hold recovery loop.
 * Safe across multiple server instances (uses FOR UPDATE SKIP LOCKED in PostgreSQL).
 * Only runs when durable accounting readiness verifies PostgreSQL schema compatibility.
 */
export function startDurableAccountingRecoveryLoop(options?: {
  store?: DurableAccountingStore;
  intervalMs?: number;
  onRecovered?: (res: ReclaimResult) => void;
}): () => void {
  const store = options?.store ?? defaultPostgresAccountingStore;
  const intervalMs = Math.max(30_000, options?.intervalMs ?? 60_000);

  const tick = async () => {
    const readiness = await store.checkReadiness();
    if (!readiness.ready) return;
    const res = await store.reclaimStaleWithAllowance(new Date());
    if (res.reclaimedAttempts > 0 || res.reclaimedAllowanceHolds > 0 || res.errors > 0) {
      options?.onRecovered?.(res);
    }
  };

  // Run one bounded startup pass asynchronously without blocking server listen()
  void tick();
  if (recoveryTimer) clearInterval(recoveryTimer);
  recoveryTimer = setInterval(() => {
    void tick();
  }, intervalMs);
  if (typeof recoveryTimer.unref === 'function') {
    recoveryTimer.unref();
  }

  return () => {
    if (recoveryTimer) {
      clearInterval(recoveryTimer);
      recoveryTimer = null;
    }
  };
}

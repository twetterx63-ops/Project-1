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
  adminDevAllowanceUsage,
  biviaAllocationLedger,
  customerAllowanceHolds,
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
export const STAGE2A7F_SCHEMA_VERSION = '20261225_0003_stage2a7f_constraints_and_holds';
export const REQUIRED_ACCOUNTING_TABLES = [
  'accounting_schema_versions',
  'refinement_requests',
  'provider_quota_locks',
  'provider_daily_usage',
  'bivia_allocation_ledger',
  'admin_dev_allowance_usage',
  'refinement_efficiency_daily',
  'provider_call_reservations',
  'customer_allowance_holds',
] as const;

export const REQUIRED_ACCOUNTING_COLUMNS: ReadonlyArray<{ table: string; column: string }> = [
  { table: 'refinement_requests', column: 'request_fingerprint' },
  { table: 'refinement_requests', column: 'allowance_hold_status' },
  { table: 'provider_quota_locks', column: 'upstream_daily_exhausted' },
  { table: 'provider_call_reservations', column: 'allocation_key' },
  { table: 'provider_call_reservations', column: 'reported_input_source' },
  { table: 'provider_call_reservations', column: 'reported_output_source' },
  { table: 'provider_call_reservations', column: 'reported_reasoning_tokens' },
  { table: 'provider_call_reservations', column: 'validation_rejected' },
  { table: 'refinement_efficiency_daily', column: 'rejected_ai_output_count' },
  { table: 'refinement_efficiency_daily', column: 'admin_diagnostic_count' },
  { table: 'customer_allowance_holds', column: 'logical_request_id' },
  { table: 'customer_allowance_holds', column: 'period_key' },
  { table: 'customer_allowance_holds', column: 'day_key' },
  { table: 'customer_allowance_holds', column: 'status' },
];

export const REQUIRED_ACCOUNTING_CONSTRAINTS = [
  'refinement_requests_status_chk',
  'refinement_requests_allowance_hold_chk',
  'provider_quota_locks_provider_chk',
  'provider_quota_locks_nonneg_chk',
  'provider_daily_usage_provider_chk',
  'provider_daily_usage_nonneg_chk',
  'bivia_allocation_nonneg_chk',
  'admin_dev_allowance_nonneg_chk',
  'refinement_efficiency_nonneg_chk',
  'provider_call_res_provider_chk',
  'provider_call_res_status_chk',
  'provider_call_res_allowance_hold_chk',
  'provider_call_res_nonneg_chk',
  'provider_call_res_input_source_chk',
  'provider_call_res_output_source_chk',
  'customer_allowance_holds_status_chk',
  'customer_allowance_holds_nonneg_chk',
] as const;

export const REQUIRED_ACCOUNTING_COLUMN_SPECS: ReadonlyArray<{
  table: string;
  column: string;
  dataType: string;
  nullable: 'YES' | 'NO';
}> = [
  { table: 'refinement_requests', column: 'logical_request_id', dataType: 'text', nullable: 'NO' },
  { table: 'refinement_requests', column: 'request_fingerprint', dataType: 'text', nullable: 'NO' },
  { table: 'refinement_requests', column: 'allowance_hold_status', dataType: 'text', nullable: 'NO' },
  { table: 'provider_quota_locks', column: 'provider', dataType: 'text', nullable: 'NO' },
  { table: 'provider_quota_locks', column: 'upstream_daily_exhausted', dataType: 'boolean', nullable: 'NO' },
  { table: 'provider_call_reservations', column: 'request_id', dataType: 'text', nullable: 'NO' },
  { table: 'provider_call_reservations', column: 'allocation_key', dataType: 'text', nullable: 'NO' },
  { table: 'provider_call_reservations', column: 'reported_input_source', dataType: 'text', nullable: 'NO' },
  { table: 'provider_call_reservations', column: 'reported_output_source', dataType: 'text', nullable: 'NO' },
  { table: 'provider_call_reservations', column: 'reported_reasoning_tokens', dataType: 'integer', nullable: 'YES' },
  { table: 'provider_call_reservations', column: 'validation_rejected', dataType: 'boolean', nullable: 'NO' },
  { table: 'refinement_efficiency_daily', column: 'rejected_ai_output_count', dataType: 'integer', nullable: 'NO' },
  { table: 'refinement_efficiency_daily', column: 'admin_diagnostic_count', dataType: 'integer', nullable: 'NO' },
  { table: 'customer_allowance_holds', column: 'logical_request_id', dataType: 'text', nullable: 'NO' },
  { table: 'customer_allowance_holds', column: 'period_key', dataType: 'text', nullable: 'NO' },
  { table: 'customer_allowance_holds', column: 'day_key', dataType: 'text', nullable: 'NO' },
  { table: 'customer_allowance_holds', column: 'status', dataType: 'text', nullable: 'NO' },
  { table: 'customer_allowance_holds', column: 'is_admin_dev', dataType: 'boolean', nullable: 'NO' },
];

export const REQUIRED_ACCOUNTING_CONSTRAINT_SPECS: ReadonlyArray<{
  table: string;
  name: string;
  mustContain: readonly string[];
}> = [
  { table: 'refinement_requests', name: 'refinement_requests_status_chk', mustContain: ['expired_reclaimed', 'completed_external'] },
  { table: 'refinement_requests', name: 'refinement_requests_allowance_hold_chk', mustContain: ['held', 'pending_recovery'] },
  { table: 'provider_quota_locks', name: 'provider_quota_locks_provider_chk', mustContain: ['cloudflare', 'groq', 'bivia'] },
  { table: 'provider_quota_locks', name: 'provider_quota_locks_nonneg_chk', mustContain: ['attempted_requests', 'reserved_requests', 'consumed_units'] },
  { table: 'provider_daily_usage', name: 'provider_daily_usage_provider_chk', mustContain: ['cloudflare', 'groq', 'bivia'] },
  { table: 'provider_daily_usage', name: 'provider_daily_usage_nonneg_chk', mustContain: ['attempted_requests', 'billable_tokens_effective'] },
  { table: 'bivia_allocation_ledger', name: 'bivia_allocation_nonneg_chk', mustContain: ['consumed_tokens_effective', 'reserved_tokens'] },
  { table: 'admin_dev_allowance_usage', name: 'admin_dev_allowance_nonneg_chk', mustContain: ['dev_refinements_used', 'dev_refinements_reserved'] },
  { table: 'refinement_efficiency_daily', name: 'refinement_efficiency_nonneg_chk', mustContain: ['rejected_ai_output_count', 'admin_diagnostic_count'] },
  { table: 'provider_call_reservations', name: 'provider_call_res_provider_chk', mustContain: ['cloudflare', 'groq', 'bivia'] },
  { table: 'provider_call_reservations', name: 'provider_call_res_status_chk', mustContain: ['released_before_send', 'expired_reclaimed'] },
  { table: 'provider_call_reservations', name: 'provider_call_res_allowance_hold_chk', mustContain: ['held', 'pending_recovery'] },
  { table: 'provider_call_reservations', name: 'provider_call_res_nonneg_chk', mustContain: ['reserved_units', 'settlement_retry_count'] },
  { table: 'provider_call_reservations', name: 'provider_call_res_input_source_chk', mustContain: ['provider_reported', 'estimated', 'none'] },
  { table: 'provider_call_reservations', name: 'provider_call_res_output_source_chk', mustContain: ['provider_reported', 'estimated', 'none'] },
  { table: 'customer_allowance_holds', name: 'customer_allowance_holds_status_chk', mustContain: ['held', 'committed', 'released', 'expired_released'] },
  { table: 'customer_allowance_holds', name: 'customer_allowance_holds_nonneg_chk', mustContain: ['monthly_limit', 'daily_limit'] },
];

export const REQUIRED_ACCOUNTING_INDEX_SPECS: ReadonlyArray<{
  table: string;
  name: string;
  unique: boolean;
  mustContain: readonly string[];
}> = [
  { table: 'refinement_requests', name: 'refinement_requests_ws_user_idem_idx', unique: true, mustContain: ['workspace_id', 'user_id', 'idempotency_key'] },
  { table: 'refinement_requests', name: 'refinement_requests_logical_id_idx', unique: true, mustContain: ['logical_request_id'] },
  { table: 'refinement_requests', name: 'refinement_requests_recovery_idx', unique: false, mustContain: ['status', 'expires_at'] },
  { table: 'provider_quota_locks', name: 'provider_quota_locks_day_provider_idx', unique: true, mustContain: ['day_key', 'provider'] },
  { table: 'provider_daily_usage', name: 'provider_daily_usage_day_provider_model_idx', unique: true, mustContain: ['day_key', 'provider', 'model'] },
  { table: 'admin_dev_allowance_usage', name: 'admin_dev_allowance_user_period_idx', unique: true, mustContain: ['user_id', 'period_key'] },
  { table: 'provider_call_reservations', name: 'provider_call_reservations_request_id_idx', unique: true, mustContain: ['request_id'] },
  { table: 'provider_call_reservations', name: 'provider_call_reservations_status_expires_idx', unique: false, mustContain: ['status', 'expires_at'] },
  { table: 'provider_call_reservations', name: 'provider_call_reservations_alloc_status_idx', unique: false, mustContain: ['allocation_key', 'status'] },
  { table: 'customer_allowance_holds', name: 'customer_allowance_holds_logical_id_idx', unique: true, mustContain: ['logical_request_id'] },
  { table: 'customer_allowance_holds', name: 'customer_allowance_holds_recovery_idx', unique: false, mustContain: ['status', 'expires_at'] },
];

export const REQUIRED_SERIAL_TABLES = [
  'refinement_requests',
  'provider_quota_locks',
  'provider_daily_usage',
  'bivia_allocation_ledger',
  'admin_dev_allowance_usage',
  'refinement_efficiency_daily',
  'provider_call_reservations',
  'customer_allowance_holds',
] as const;

export const REQUIRED_ACCOUNTING_INDEXES = [
  'refinement_requests_ws_user_idem_idx',
  'refinement_requests_logical_id_idx',
  'refinement_requests_recovery_idx',
  'provider_quota_locks_day_provider_idx',
  'provider_daily_usage_day_provider_model_idx',
  'admin_dev_allowance_user_period_idx',
  'provider_call_reservations_request_id_idx',
  'provider_call_reservations_status_expires_idx',
  'provider_call_reservations_alloc_status_idx',
  'customer_allowance_holds_logical_id_idx',
  'customer_allowance_holds_recovery_idx',
] as const;

export interface DurableAccountingReadiness {
  ready: boolean;
  flagEnabled: boolean;
  dbConnected: boolean;
  schemaVerified: boolean;
  schemaVersion: string | null;
  missingTables: string[];
  missingColumns?: string[];
  columnMismatches?: string[];
  missingConstraints?: string[];
  invalidConstraints?: string[];
  missingIndexes?: string[];
  invalidIndexes?: string[];
  missingPrivileges?: string[];
  missingSequencePrivileges?: string[];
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
  | 'accounting_disabled'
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

export interface ReserveCustomerAllowanceInput {
  logicalRequestId: string;
  workspaceId: number;
  userId: number;
  periodKey: string;
  dayKey: string;
  isAdminDev: boolean;
  monthlyLimit: number;
  dailyLimit: number;
  provider?: string;
  model?: string;
  staleTtlMs?: number;
  now?: Date;
}

export type ReserveCustomerAllowanceResult =
  | {
      ok: true;
      logicalRequestId: string;
      periodKey: string;
      dayKey: string;
      isAdminDev: boolean;
    }
  | {
      ok: false;
      reason: 'monthly_quota_reached' | 'daily_cap_reached' | 'provider_rate_limited' | 'duplicate_hold' | 'accounting_failure';
      retryAfterSeconds?: number;
      detail: string;
    };

export interface SettleCustomerAllowanceInput {
  logicalRequestId: string;
  action: 'commit' | 'release';
  provider?: string;
  model?: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  rateLimited?: boolean;
  rateLimitUntilIso?: string | null;
  now?: Date;
}

export interface SettleCustomerAllowanceResult {
  ok: boolean;
  alreadySettled: boolean;
  notFound?: boolean;
  status?: 'held' | 'committed' | 'released' | 'expired_released';
  error?: string;
}

export interface SettleCallInput {
  requestId: string;
  outcome: 'settled_success' | 'settled_failed' | 'released_before_send';
  reportedInputTokens?: number | null;
  reportedOutputTokens?: number | null;
  reportedReasoningTokens?: number | null;
  reportedBillableTokens?: number | null;
  reportedInputSource?: 'provider_reported' | 'estimated' | 'none';
  reportedOutputSource?: 'provider_reported' | 'estimated' | 'none';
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
  reserveCustomerAllowanceHold(input: ReserveCustomerAllowanceInput): Promise<ReserveCustomerAllowanceResult>;
  settleCustomerAllowanceHold(input: SettleCustomerAllowanceInput): Promise<SettleCustomerAllowanceResult>;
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
  refinementProvider?: string;
  refinementModel?: string;
  prompt: string;
}): string {
  const canonical = JSON.stringify([
    parts.mode,
    parts.preference ?? '',
    parts.action ?? '',
    parts.style ?? '',
    parts.targetProvider ?? '',
    parts.targetModel ?? '',
    parts.refinementProvider ?? '',
    parts.refinementModel ?? '',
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

  /** Immediately invalidates cached readiness (called on DB/schema errors). */
  invalidateReadiness(): void {
    this.cachedReadiness = null;
    this.cachedAtMs = 0;
  }

  async checkReadiness(options?: { force?: boolean }): Promise<DurableAccountingReadiness> {
    const now = new Date();
    const nowMs = now.getTime();
    const flagEnabled = isPostgresDurableAccountingFlagEnabled();

    // ALWAYS fail immediately when DURABLE_ACCOUNTING_ENABLED is not true — never serve stale ready=true!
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

    const ttlMs = this.cachedReadiness?.ready ? READINESS_CACHE_TTL_MS : 5_000;
    if (
      !options?.force &&
      this.cachedReadiness &&
      this.cachedReadiness.flagEnabled === flagEnabled &&
      nowMs - this.cachedAtMs < ttlMs
    ) {
      return { ...this.cachedReadiness };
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
      // 1. Verify required base tables exist in current_schema()
      const tableRes = await db.execute(sql`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = current_schema()
          AND table_type = 'BASE TABLE'
          AND table_name IN (${sql.join(
            REQUIRED_ACCOUNTING_TABLES.map((t) => sql`${t}`),
            sql`, `
          )})
      `);
      const presentTables = new Set<string>(
        ((tableRes as { rows?: Array<{ table_name?: string }> }).rows ?? [])
          .map((r) => String(r.table_name ?? ''))
          .filter(Boolean)
      );
      const missingTables = REQUIRED_ACCOUNTING_TABLES.filter((t) => !presentTables.has(t));
      if (missingTables.length > 0) {
        const result: DurableAccountingReadiness = {
          ready: false,
          flagEnabled: true,
          dbConnected: true,
          schemaVerified: false,
          schemaVersion: null,
          missingTables,
          reason: `Required accounting tables missing (${missingTables.length}). Review and apply drizzle/0003_stage2a7f_constraints_and_holds.sql.`,
          checkedAtIso: now.toISOString(),
        };
        this.cachedReadiness = result;
        this.cachedAtMs = nowMs;
        return result;
      }

      // 2. Verify required columns, owning tables, data types, and nullability
      const colTables = [...new Set(REQUIRED_ACCOUNTING_COLUMN_SPECS.map((c) => c.table))];
      const colRes = await db.execute(sql`
        SELECT table_name, column_name, data_type, is_nullable
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name IN (${sql.join(colTables.map((t) => sql`${t}`), sql`, `)})
      `);
      const colMap = new Map<string, { dataType: string; nullable: string }>();
      for (const r of (colRes as { rows?: Array<{ table_name?: string; column_name?: string; data_type?: string; is_nullable?: string }> }).rows ?? []) {
        colMap.set(`${String(r.table_name ?? '')}.${String(r.column_name ?? '')}`, {
          dataType: String(r.data_type ?? ''),
          nullable: String(r.is_nullable ?? ''),
        });
      }
      const missingColumns: string[] = [];
      const columnMismatches: string[] = [];
      for (const spec of REQUIRED_ACCOUNTING_COLUMN_SPECS) {
        const key = `${spec.table}.${spec.column}`;
        const actual = colMap.get(key);
        if (!actual) {
          missingColumns.push(key);
        } else if (actual.dataType !== spec.dataType || actual.nullable !== spec.nullable) {
          columnMismatches.push(`${key} (got ${actual.dataType} nullable=${actual.nullable})`);
        }
      }

      // 3. Verify constraints: owning table, validation status (convalidated), and definition contents
      const chkRes = await db.execute(sql`
        SELECT rel.relname AS table_name,
               c.conname,
               c.contype,
               c.convalidated,
               pg_get_constraintdef(c.oid) AS def
        FROM pg_constraint c
        JOIN pg_class rel ON rel.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = current_schema()
          AND c.conname IN (${sql.join(
            REQUIRED_ACCOUNTING_CONSTRAINT_SPECS.map((s) => sql`${s.name}`),
            sql`, `
          )})
      `);
      const chkMap = new Map<string, { table: string; validated: boolean; def: string }>();
      for (const r of (chkRes as { rows?: Array<{ table_name?: string; conname?: string; convalidated?: boolean; def?: string }> }).rows ?? []) {
        chkMap.set(String(r.conname ?? ''), {
          table: String(r.table_name ?? ''),
          validated: r.convalidated === true,
          def: String(r.def ?? '').toLowerCase(),
        });
      }
      const missingConstraints: string[] = [];
      const invalidConstraints: string[] = [];
      for (const spec of REQUIRED_ACCOUNTING_CONSTRAINT_SPECS) {
        const actual = chkMap.get(spec.name);
        if (!actual || actual.table !== spec.table) {
          missingConstraints.push(`${spec.table}.${spec.name}`);
        } else if (!actual.validated || spec.mustContain.some((tok) => !actual.def.includes(tok.toLowerCase()))) {
          invalidConstraints.push(`${spec.table}.${spec.name}`);
        }
      }

      // 4. Verify required indexes: owning table, indisvalid/indisready, uniqueness, and key columns
      const idxRes = await db.execute(sql`
        SELECT t.relname AS table_name,
               ix.relname AS index_name,
               i.indisunique,
               i.indisvalid,
               i.indisready,
               pg_get_indexdef(i.indexrelid) AS def
        FROM pg_index i
        JOIN pg_class ix ON ix.oid = i.indexrelid
        JOIN pg_class t ON t.oid = i.indrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = current_schema()
          AND ix.relname IN (${sql.join(
            REQUIRED_ACCOUNTING_INDEX_SPECS.map((s) => sql`${s.name}`),
            sql`, `
          )})
      `);
      const idxMap = new Map<string, { table: string; unique: boolean; valid: boolean; ready: boolean; def: string }>();
      for (const r of (idxRes as { rows?: Array<{ table_name?: string; index_name?: string; indisunique?: boolean; indisvalid?: boolean; indisready?: boolean; def?: string }> }).rows ?? []) {
        idxMap.set(String(r.index_name ?? ''), {
          table: String(r.table_name ?? ''),
          unique: r.indisunique === true,
          valid: r.indisvalid === true,
          ready: r.indisready === true,
          def: String(r.def ?? '').toLowerCase(),
        });
      }
      const missingIndexes: string[] = [];
      const invalidIndexes: string[] = [];
      for (const spec of REQUIRED_ACCOUNTING_INDEX_SPECS) {
        const actual = idxMap.get(spec.name);
        if (!actual || actual.table !== spec.table) {
          missingIndexes.push(`${spec.table}.${spec.name}`);
        } else if (
          !actual.valid ||
          !actual.ready ||
          (spec.unique && !actual.unique) ||
          spec.mustContain.some((tok) => !actual.def.includes(tok.toLowerCase()))
        ) {
          invalidIndexes.push(`${spec.table}.${spec.name}`);
        }
      }

      // 5. Verify runtime DML table privileges AND serial sequence privileges
      const privRes = await db.execute(sql`
        SELECT t.table_name,
               has_table_privilege(current_user, format('%I.%I', current_schema(), t.table_name), 'SELECT,INSERT,UPDATE') AS has_priv
        FROM (VALUES ${sql.join(
          REQUIRED_ACCOUNTING_TABLES.map((name) => sql`(${name})`),
          sql`, `
        )}) AS t(table_name)
      `);
      const missingPrivileges = ((privRes as { rows?: Array<{ table_name?: string; has_priv?: boolean }> }).rows ?? [])
        .filter((r) => r.has_priv !== true)
        .map((r) => String(r.table_name ?? ''));

      const seqRes = await db.execute(sql`
        SELECT t.table_name,
               pg_get_serial_sequence(format('%I.%I', current_schema(), t.table_name), 'id') AS seq_name,
               CASE
                 WHEN pg_get_serial_sequence(format('%I.%I', current_schema(), t.table_name), 'id') IS NULL THEN false
                 ELSE has_sequence_privilege(
                   current_user,
                   pg_get_serial_sequence(format('%I.%I', current_schema(), t.table_name), 'id'),
                   'USAGE,SELECT'
                 )
               END AS has_seq_priv
        FROM (VALUES ${sql.join(
          REQUIRED_SERIAL_TABLES.map((name) => sql`(${name})`),
          sql`, `
        )}) AS t(table_name)
      `);
      const missingSequencePrivileges = (
        (seqRes as { rows?: Array<{ table_name?: string; has_seq_priv?: boolean }> }).rows ?? []
      )
        .filter((r) => r.has_seq_priv !== true)
        .map((r) => String(r.table_name ?? ''));

      // 6. Verify Stage 2A.7F version marker
      const verRes = await db.execute(sql`
        SELECT version FROM accounting_schema_versions
        WHERE version = ${STAGE2A7F_SCHEMA_VERSION}
        LIMIT 1
      `);
      const verRows = (verRes as { rows?: Array<{ version?: string }> }).rows ?? [];
      const version = verRows[0]?.version ? String(verRows[0].version) : null;

      const schemaVerified =
        version === STAGE2A7F_SCHEMA_VERSION &&
        missingColumns.length === 0 &&
        columnMismatches.length === 0 &&
        missingConstraints.length === 0 &&
        invalidConstraints.length === 0 &&
        missingIndexes.length === 0 &&
        invalidIndexes.length === 0 &&
        missingPrivileges.length === 0 &&
        missingSequencePrivileges.length === 0;

      const issues: string[] = [];
      if (version !== STAGE2A7F_SCHEMA_VERSION) issues.push(`version ${STAGE2A7F_SCHEMA_VERSION} missing`);
      if (missingColumns.length > 0) issues.push(`missing columns: ${missingColumns.length}`);
      if (columnMismatches.length > 0) issues.push(`column mismatches: ${columnMismatches.length}`);
      if (missingConstraints.length > 0) issues.push(`missing constraints: ${missingConstraints.length}`);
      if (invalidConstraints.length > 0) issues.push(`invalid constraints: ${invalidConstraints.length}`);
      if (missingIndexes.length > 0) issues.push(`missing indexes: ${missingIndexes.length}`);
      if (invalidIndexes.length > 0) issues.push(`invalid indexes: ${invalidIndexes.length}`);
      if (missingPrivileges.length > 0) issues.push(`missing table grants: ${missingPrivileges.length}`);
      if (missingSequencePrivileges.length > 0) issues.push(`missing sequence grants: ${missingSequencePrivileges.length}`);

      const result: DurableAccountingReadiness = {
        ready: schemaVerified,
        flagEnabled: true,
        dbConnected: true,
        schemaVerified,
        schemaVersion: version,
        missingTables: [],
        missingColumns,
        columnMismatches,
        missingConstraints,
        invalidConstraints,
        missingIndexes,
        invalidIndexes,
        missingPrivileges,
        missingSequencePrivileges,
        reason: schemaVerified
          ? 'PostgreSQL schema, column types, constraint definitions/validity, indexes, table & sequence grants verified.'
          : `Schema verification failed (${issues.join('; ')}). Apply drizzle/0003_stage2a7f_constraints_and_holds.sql.`,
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
        reason: 'Schema compatibility catalog check failed.',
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

  async reserveCustomerAllowanceHold(
    input: ReserveCustomerAllowanceInput
  ): Promise<ReserveCustomerAllowanceResult> {
    if (!isPostgresDurableAccountingFlagEnabled()) {
      return {
        ok: false,
        reason: 'accounting_failure',
        detail: 'DURABLE_ACCOUNTING_ENABLED is not true — allowance hold blocked.',
      };
    }
    const now = input.now ?? new Date();
    const expiresAt = new Date(now.getTime() + (input.staleTtlMs ?? DEFAULT_STALE_RESERVATION_TTL_MS));
    try {
      return await db.transaction(async (tx) => {
        // Enforce 1:1 ownership per logicalRequestId
        const existingHold = await tx
          .select({ id: customerAllowanceHolds.id })
          .from(customerAllowanceHolds)
          .where(eq(customerAllowanceHolds.logicalRequestId, input.logicalRequestId))
          .limit(1);
        if (existingHold.length > 0) {
          return {
            ok: false as const,
            reason: 'duplicate_hold' as const,
            detail: 'An allowance hold already exists for this logical request.',
          };
        }

        // Canonical global lock order (Stage 2A.7H):
        // 1) Existing customer_allowance_holds row (none exists yet for a new hold)
        // 2) User period row (admin_dev_allowance_usage OR managed_ai_monthly_usage)
        // 3) Shared daily row (managed_ai_daily_usage)
        // 4) Insert new customer_allowance_holds row + update refinement_requests
        // Matches settlement and stale-hold recovery to eliminate AB-BA deadlocks!
        let userRowId = 0;
        if (input.isAdminDev) {
          await tx
            .insert(adminDevAllowanceUsage)
            .values({ userId: input.userId, periodKey: input.periodKey })
            .onConflictDoNothing({ target: [adminDevAllowanceUsage.userId, adminDevAllowanceUsage.periodKey] });
          const adminRows = await tx
            .select()
            .from(adminDevAllowanceUsage)
            .where(
              and(
                eq(adminDevAllowanceUsage.userId, input.userId),
                eq(adminDevAllowanceUsage.periodKey, input.periodKey)
              )
            )
            .for('update');
          const adminRow = adminRows[0];
          if (!adminRow || adminRow.devRefinementsUsed + adminRow.devRefinementsReserved >= input.monthlyLimit) {
            return {
              ok: false as const,
              reason: 'monthly_quota_reached' as const,
              detail: `Admin development allowance exhausted (${input.monthlyLimit}/month).`,
            };
          }
          userRowId = adminRow.id;
        } else {
          await tx
            .insert(managedAiMonthlyUsage)
            .values({ userId: input.userId, periodKey: input.periodKey })
            .onConflictDoNothing({ target: [managedAiMonthlyUsage.userId, managedAiMonthlyUsage.periodKey] });
          const monthlyRows = await tx
            .select()
            .from(managedAiMonthlyUsage)
            .where(
              and(
                eq(managedAiMonthlyUsage.userId, input.userId),
                eq(managedAiMonthlyUsage.periodKey, input.periodKey)
              )
            )
            .for('update');
          const monthly = monthlyRows[0];
          if (!monthly || monthly.refinementsUsed + monthly.refinementsReserved >= input.monthlyLimit) {
            return {
              ok: false as const,
              reason: 'monthly_quota_reached' as const,
              detail: `Monthly AI-assisted refinement allowance exhausted (${input.monthlyLimit}/month).`,
            };
          }
          userRowId = monthly.id;
        }

        // Level 3: Shared daily row locked AFTER user period row
        await tx
          .insert(managedAiDailyUsage)
          .values({
            dayKey: input.dayKey,
            provider: input.provider ?? 'cloudflare',
            model: input.model ?? '',
          })
          .onConflictDoNothing({ target: managedAiDailyUsage.dayKey });
        const dailyRows = await tx
          .select()
          .from(managedAiDailyUsage)
          .where(eq(managedAiDailyUsage.dayKey, input.dayKey))
          .for('update');
        const daily = dailyRows[0];
        if (!daily) {
          return { ok: false as const, reason: 'accounting_failure' as const, detail: 'Daily allowance row missing.' };
        }
        if (daily.rateLimitedUntil && daily.rateLimitedUntil > now) {
          const retryAfterSeconds = Math.max(1, Math.ceil((daily.rateLimitedUntil.getTime() - now.getTime()) / 1000));
          return {
            ok: false as const,
            reason: 'provider_rate_limited' as const,
            retryAfterSeconds,
            detail: `Usage paused (${retryAfterSeconds}s cooldown remaining).`,
          };
        }
        if (daily.requestsUsed + daily.requestsReserved >= input.dailyLimit) {
          return {
            ok: false as const,
            reason: 'daily_cap_reached' as const,
            detail: `Shared daily free-tier limit reached (${input.dailyLimit}/day).`,
          };
        }

        // Apply updates in the same canonical order (user period -> daily -> hold insert)
        if (input.isAdminDev) {
          await tx
            .update(adminDevAllowanceUsage)
            .set({ devRefinementsReserved: sql`${adminDevAllowanceUsage.devRefinementsReserved} + 1`, updatedAt: now })
            .where(eq(adminDevAllowanceUsage.id, userRowId));
        } else {
          await tx
            .update(managedAiMonthlyUsage)
            .set({ refinementsReserved: sql`${managedAiMonthlyUsage.refinementsReserved} + 1`, updatedAt: now })
            .where(eq(managedAiMonthlyUsage.id, userRowId));
        }

        await tx
          .update(managedAiDailyUsage)
          .set({ requestsReserved: sql`${managedAiDailyUsage.requestsReserved} + 1`, updatedAt: now })
          .where(eq(managedAiDailyUsage.id, daily.id));

        await tx.insert(customerAllowanceHolds).values({
          logicalRequestId: input.logicalRequestId,
          workspaceId: input.workspaceId,
          userId: input.userId,
          periodKey: input.periodKey,
          dayKey: input.dayKey,
          isAdminDev: input.isAdminDev,
          monthlyLimit: input.monthlyLimit,
          dailyLimit: input.dailyLimit,
          status: 'held',
          provider: input.provider ?? '',
          model: input.model ?? '',
          expiresAt,
          createdAt: now,
          updatedAt: now,
        });

        await tx
          .update(refinementRequests)
          .set({
            allowanceHoldStatus: 'held',
            allowancePeriodKey: input.periodKey,
            allowanceDayKey: input.dayKey,
            allowanceIsAdminDev: input.isAdminDev,
            updatedAt: now,
          })
          .where(eq(refinementRequests.logicalRequestId, input.logicalRequestId));

        return {
          ok: true as const,
          logicalRequestId: input.logicalRequestId,
          periodKey: input.periodKey,
          dayKey: input.dayKey,
          isAdminDev: input.isAdminDev,
        };
      });
    } catch {
      this.invalidateReadiness();
      return {
        ok: false,
        reason: 'accounting_failure',
        detail: 'Atomic customer allowance hold creation failed.',
      };
    }
  }

  async settleCustomerAllowanceHold(
    input: SettleCustomerAllowanceInput
  ): Promise<SettleCustomerAllowanceResult> {
    const now = input.now ?? new Date();
    const targetStatus = input.action === 'commit' ? 'committed' : 'released';
    try {
      return await db.transaction(async (tx) => {
        // Canonical global lock order (Stage 2A.7H):
        // 1) Existing customer_allowance_holds row (FOR UPDATE)
        // 2) User period row (admin_dev_allowance_usage OR managed_ai_monthly_usage)
        // 3) Shared daily row (managed_ai_daily_usage)
        const existingRows = await tx
          .select()
          .from(customerAllowanceHolds)
          .where(eq(customerAllowanceHolds.logicalRequestId, input.logicalRequestId))
          .limit(1)
          .for('update');
        const existing = existingRows[0];
        if (!existing) {
          return { ok: false, alreadySettled: false, notFound: true, error: 'Allowance hold not found.' };
        }
        if (existing.status !== 'held') {
          return {
            ok: true,
            alreadySettled: true,
            status: existing.status as 'committed' | 'released' | 'expired_released',
          };
        }

        // Atomic conditional transition — ONLY ONE caller (commit/release/recovery) can win!
        const claimed = await tx
          .update(customerAllowanceHolds)
          .set({
            status: targetStatus,
            provider: input.provider ?? existing.provider,
            model: input.model ?? existing.model,
            inputTokens: input.inputTokens ?? null,
            outputTokens: input.outputTokens ?? null,
            settledAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(customerAllowanceHolds.id, existing.id),
              eq(customerAllowanceHolds.status, 'held')
            )
          )
          .returning({ id: customerAllowanceHolds.id });
        if (claimed.length === 0) {
          return { ok: true, alreadySettled: true };
        }

        const inTok = Math.max(0, input.inputTokens ?? 0);
        const outTok = Math.max(0, input.outputTokens ?? 0);

        // Always settle on the hold's ORIGINAL period_key / day_key!
        if (input.action === 'commit') {
          if (existing.isAdminDev) {
            await tx
              .update(adminDevAllowanceUsage)
              .set({
                devRefinementsReserved: sql`GREATEST(0, ${adminDevAllowanceUsage.devRefinementsReserved} - 1)`,
                devRefinementsUsed: sql`${adminDevAllowanceUsage.devRefinementsUsed} + 1`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(adminDevAllowanceUsage.userId, existing.userId),
                  eq(adminDevAllowanceUsage.periodKey, existing.periodKey)
                )
              );
          } else {
            await tx
              .update(managedAiMonthlyUsage)
              .set({
                refinementsReserved: sql`GREATEST(0, ${managedAiMonthlyUsage.refinementsReserved} - 1)`,
                refinementsUsed: sql`${managedAiMonthlyUsage.refinementsUsed} + 1`,
                inputTokensTotal: sql`${managedAiMonthlyUsage.inputTokensTotal} + ${inTok}`,
                outputTokensTotal: sql`${managedAiMonthlyUsage.outputTokensTotal} + ${outTok}`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(managedAiMonthlyUsage.userId, existing.userId),
                  eq(managedAiMonthlyUsage.periodKey, existing.periodKey)
                )
              );
          }
          await tx
            .update(managedAiDailyUsage)
            .set({
              requestsReserved: sql`GREATEST(0, ${managedAiDailyUsage.requestsReserved} - 1)`,
              requestsUsed: sql`${managedAiDailyUsage.requestsUsed} + 1`,
              inputTokensTotal: sql`${managedAiDailyUsage.inputTokensTotal} + ${inTok}`,
              outputTokensTotal: sql`${managedAiDailyUsage.outputTokensTotal} + ${outTok}`,
              provider: input.provider ?? existing.provider,
              model: input.model ?? existing.model,
              updatedAt: now,
            })
            .where(eq(managedAiDailyUsage.dayKey, existing.dayKey));
        } else {
          if (existing.isAdminDev) {
            await tx
              .update(adminDevAllowanceUsage)
              .set({
                devRefinementsReserved: sql`GREATEST(0, ${adminDevAllowanceUsage.devRefinementsReserved} - 1)`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(adminDevAllowanceUsage.userId, existing.userId),
                  eq(adminDevAllowanceUsage.periodKey, existing.periodKey)
                )
              );
          } else {
            await tx
              .update(managedAiMonthlyUsage)
              .set({
                refinementsReserved: sql`GREATEST(0, ${managedAiMonthlyUsage.refinementsReserved} - 1)`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(managedAiMonthlyUsage.userId, existing.userId),
                  eq(managedAiMonthlyUsage.periodKey, existing.periodKey)
                )
              );
          }
          await tx
            .update(managedAiDailyUsage)
            .set({
              requestsReserved: sql`GREATEST(0, ${managedAiDailyUsage.requestsReserved} - 1)`,
              ...(input.rateLimited ? { rateLimitHits: sql`${managedAiDailyUsage.rateLimitHits} + 1` } : {}),
              ...(input.rateLimitUntilIso ? { rateLimitedUntil: new Date(input.rateLimitUntilIso) } : {}),
              updatedAt: now,
            })
            .where(eq(managedAiDailyUsage.dayKey, existing.dayKey));
        }

        await tx
          .update(refinementRequests)
          .set({ allowanceHoldStatus: targetStatus, updatedAt: now })
          .where(eq(refinementRequests.logicalRequestId, input.logicalRequestId));

        return { ok: true, alreadySettled: false, status: targetStatus };
      });
    } catch (err) {
      return {
        ok: false,
        alreadySettled: false,
        error: err instanceof Error ? err.message : 'Atomic allowance settlement failed.',
      };
    }
  }

  async reserveCall(input: ReserveCallInput): Promise<ReserveCallResult> {
    // Stage 2A.7F unconditional boundary check: never reserve/dispatch when flag is off!
    if (!isPostgresDurableAccountingFlagEnabled()) {
      return {
        ok: false,
        reason: 'accounting_disabled',
        detail: 'DURABLE_ACCOUNTING_ENABLED is not true — external dispatch blocked.',
      };
    }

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
            reportedInputSource: input.reportedInputSource ?? (input.reportedInputTokens != null ? 'provider_reported' : 'none'),
            reportedOutputSource: input.reportedOutputSource ?? (input.reportedOutputTokens != null ? 'provider_reported' : 'none'),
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

        // Recover abandoned 1:1 customer_allowance_holds atomically on their ORIGINAL period/day keys.
        // Only the exact owning hold transitions status='held' -> 'expired_released', guaranteeing
        // recovery can NEVER release another request's allowance!
        const staleHolds = await tx
          .select()
          .from(customerAllowanceHolds)
          .where(
            and(
              eq(customerAllowanceHolds.status, 'held'),
              lt(customerAllowanceHolds.expiresAt, now)
            )
          )
          .limit(RECOVERY_BATCH_LIMIT)
          .for('update', { skipLocked: true });

        // Sort deterministically by (isAdminDev, userId, periodKey, dayKey, id) so multi-row
        // batch recovery acquires user-period and shared-daily locks in canonical global order.
        const sortedStaleHolds = [...staleHolds].sort((a, b) => {
          if (a.isAdminDev !== b.isAdminDev) return a.isAdminDev ? -1 : 1;
          if (a.userId !== b.userId) return a.userId - b.userId;
          if (a.periodKey !== b.periodKey) return a.periodKey.localeCompare(b.periodKey);
          if (a.dayKey !== b.dayKey) return a.dayKey.localeCompare(b.dayKey);
          return a.id - b.id;
        });

        for (const hold of sortedStaleHolds) {
          const claimedHold = await tx
            .update(customerAllowanceHolds)
            .set({ status: 'expired_released', settledAt: now, updatedAt: now })
            .where(and(eq(customerAllowanceHolds.id, hold.id), eq(customerAllowanceHolds.status, 'held')))
            .returning({ id: customerAllowanceHolds.id });
          if (claimedHold.length === 0) continue;

          if (hold.isAdminDev) {
            await tx
              .update(adminDevAllowanceUsage)
              .set({
                devRefinementsReserved: sql`GREATEST(0, ${adminDevAllowanceUsage.devRefinementsReserved} - 1)`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(adminDevAllowanceUsage.userId, hold.userId),
                  eq(adminDevAllowanceUsage.periodKey, hold.periodKey)
                )
              );
          } else {
            await tx
              .update(managedAiMonthlyUsage)
              .set({
                refinementsReserved: sql`GREATEST(0, ${managedAiMonthlyUsage.refinementsReserved} - 1)`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(managedAiMonthlyUsage.userId, hold.userId),
                  eq(managedAiMonthlyUsage.periodKey, hold.periodKey)
                )
              );
          }
          await tx
            .update(managedAiDailyUsage)
            .set({
              requestsReserved: sql`GREATEST(0, ${managedAiDailyUsage.requestsReserved} - 1)`,
              updatedAt: now,
            })
            .where(eq(managedAiDailyUsage.dayKey, hold.dayKey));

          await tx
            .update(refinementRequests)
            .set({
              allowanceHoldStatus: 'released',
              status: sql`CASE WHEN ${refinementRequests.status} IN ('claimed', 'in_progress') THEN 'expired_reclaimed' ELSE ${refinementRequests.status} END`,
              updatedAt: now,
            })
            .where(eq(refinementRequests.logicalRequestId, hold.logicalRequestId));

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
  reportedInputTokens?: number | null;
  reportedOutputTokens?: number | null;
  reportedInputSource?: 'provider_reported' | 'estimated' | 'none';
  reportedOutputSource?: 'provider_reported' | 'estimated' | 'none';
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
  private allowanceHolds = new Map<
    string,
    {
      logicalRequestId: string;
      workspaceId: number;
      userId: number;
      periodKey: string;
      dayKey: string;
      isAdminDev: boolean;
      status: 'held' | 'committed' | 'released' | 'expired_released';
      expiresAtMs: number;
    }
  >();
  private monthlyCounters = new Map<string, { used: number; reserved: number; inTok: number; outTok: number }>();
  private dailyCounters = new Map<string, { used: number; reserved: number; inTok: number; outTok: number }>();
  public simulateFailure = false;
  public simulateSettlementFailure = false;
  public simulateReady = true;
  public simulateFlagDisabled = false;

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
    const flagEnabled = this.simulateReady && !this.simulateFlagDisabled;
    const ready = !this.simulateFailure && flagEnabled;
    return {
      ready,
      flagEnabled,
      dbConnected: !this.simulateFailure,
      schemaVerified: ready,
      schemaVersion: ready ? STAGE2A7F_SCHEMA_VERSION : null,
      missingTables: ready ? [] : this.simulateFlagDisabled ? [] : [...REQUIRED_ACCOUNTING_TABLES],
      missingColumns: [],
      missingConstraints: [],
      missingIndexes: [],
      missingPrivileges: [],
      reason: this.simulateFlagDisabled
        ? 'DURABLE_ACCOUNTING_ENABLED is not true (safe default).'
        : ready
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

  async reserveCustomerAllowanceHold(
    input: ReserveCustomerAllowanceInput
  ): Promise<ReserveCustomerAllowanceResult> {
    if (this.simulateFlagDisabled || this.simulateFailure) {
      return { ok: false, reason: 'accounting_failure', detail: 'Simulated allowance failure.' };
    }
    if (this.allowanceHolds.has(input.logicalRequestId)) {
      return { ok: false, reason: 'duplicate_hold', detail: 'Hold already exists for logical request.' };
    }
    const now = input.now ?? new Date();
    const dKey = input.dayKey;
    const mKey = `${input.isAdminDev ? 'admin' : 'cust'}:${input.userId}:${input.periodKey}`;
    const daily = this.dailyCounters.get(dKey) ?? { used: 0, reserved: 0, inTok: 0, outTok: 0 };
    if (daily.used + daily.reserved >= input.dailyLimit) {
      return { ok: false, reason: 'daily_cap_reached', detail: 'Daily limit reached.' };
    }
    const monthly = this.monthlyCounters.get(mKey) ?? { used: 0, reserved: 0, inTok: 0, outTok: 0 };
    if (monthly.used + monthly.reserved >= input.monthlyLimit) {
      return { ok: false, reason: 'monthly_quota_reached', detail: 'Monthly limit reached.' };
    }
    daily.reserved += 1;
    monthly.reserved += 1;
    this.dailyCounters.set(dKey, daily);
    this.monthlyCounters.set(mKey, monthly);
    this.allowanceHolds.set(input.logicalRequestId, {
      logicalRequestId: input.logicalRequestId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      periodKey: input.periodKey,
      dayKey: input.dayKey,
      isAdminDev: input.isAdminDev,
      status: 'held',
      expiresAtMs: now.getTime() + (input.staleTtlMs ?? DEFAULT_STALE_RESERVATION_TTL_MS),
    });
    const req = this.logicalById.get(input.logicalRequestId);
    if (req) req.allowanceHoldStatus = 'held';
    return {
      ok: true,
      logicalRequestId: input.logicalRequestId,
      periodKey: input.periodKey,
      dayKey: input.dayKey,
      isAdminDev: input.isAdminDev,
    };
  }

  async settleCustomerAllowanceHold(
    input: SettleCustomerAllowanceInput
  ): Promise<SettleCustomerAllowanceResult> {
    if (this.simulateSettlementFailure) {
      return { ok: false, alreadySettled: false, error: 'Simulated allowance settlement failure.' };
    }
    const hold = this.allowanceHolds.get(input.logicalRequestId);
    if (!hold) return { ok: false, alreadySettled: false, notFound: true, error: 'Hold not found.' };
    if (hold.status !== 'held') return { ok: true, alreadySettled: true, status: hold.status };

    const target = input.action === 'commit' ? 'committed' : 'released';
    hold.status = target;
    const dKey = hold.dayKey;
    const mKey = `${hold.isAdminDev ? 'admin' : 'cust'}:${hold.userId}:${hold.periodKey}`;
    const daily = this.dailyCounters.get(dKey) ?? { used: 0, reserved: 0, inTok: 0, outTok: 0 };
    const monthly = this.monthlyCounters.get(mKey) ?? { used: 0, reserved: 0, inTok: 0, outTok: 0 };
    daily.reserved = Math.max(0, daily.reserved - 1);
    monthly.reserved = Math.max(0, monthly.reserved - 1);
    if (input.action === 'commit') {
      daily.used += 1;
      monthly.used += 1;
      daily.inTok += Math.max(0, input.inputTokens ?? 0);
      daily.outTok += Math.max(0, input.outputTokens ?? 0);
      monthly.inTok += Math.max(0, input.inputTokens ?? 0);
      monthly.outTok += Math.max(0, input.outputTokens ?? 0);
    }
    this.dailyCounters.set(dKey, daily);
    this.monthlyCounters.set(mKey, monthly);
    const req = this.logicalById.get(input.logicalRequestId);
    if (req) req.allowanceHoldStatus = target;
    return { ok: true, alreadySettled: false, status: target };
  }

  async reserveCall(input: ReserveCallInput): Promise<ReserveCallResult> {
    if (this.simulateFlagDisabled) {
      return {
        ok: false,
        reason: 'accounting_disabled',
        detail: 'DURABLE_ACCOUNTING_ENABLED is not true — external dispatch blocked.',
      };
    }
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
    row.reportedInputTokens = input.reportedInputTokens ?? null;
    row.reportedOutputTokens = input.reportedOutputTokens ?? null;
    row.reportedInputSource =
      input.reportedInputSource ?? (input.reportedInputTokens != null ? 'provider_reported' : 'none');
    row.reportedOutputSource =
      input.reportedOutputSource ?? (input.reportedOutputTokens != null ? 'provider_reported' : 'none');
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
    for (const hold of this.allowanceHolds.values()) {
      if (hold.status === 'held' && hold.expiresAtMs < now.getTime()) {
        hold.status = 'expired_released';
        const mKey = `${hold.isAdminDev ? 'admin' : 'cust'}:${hold.userId}:${hold.periodKey}`;
        const d = this.dailyCounters.get(hold.dayKey);
        if (d) d.reserved = Math.max(0, d.reserved - 1);
        const m = this.monthlyCounters.get(mKey);
        if (m) m.reserved = Math.max(0, m.reserved - 1);
        const req = this.logicalById.get(hold.logicalRequestId);
        if (req) {
          req.allowanceHoldStatus = 'released';
          if (req.status === 'claimed' || req.status === 'in_progress') req.status = 'expired_reclaimed';
        }
        result.reclaimedAllowanceHolds += 1;
      }
    }
    for (const reqRow of this.logicalById.values()) {
      if (
        !this.allowanceHolds.has(reqRow.logicalRequestId) &&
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

  getAllowanceHold(logicalRequestId: string) {
    const h = this.allowanceHolds.get(logicalRequestId);
    return h ? { ...h } : null;
  }

  getReservation(requestId: string) {
    const r = this.reservations.get(requestId);
    return r ? { ...r } : null;
  }

  getAllowanceCounters(userId: number, periodKey: string, dayKey: string, isAdminDev = false) {
    const mKey = `${isAdminDev ? 'admin' : 'cust'}:${userId}:${periodKey}`;
    return {
      monthly: { ...(this.monthlyCounters.get(mKey) ?? { used: 0, reserved: 0, inTok: 0, outTok: 0 }) },
      daily: { ...(this.dailyCounters.get(dayKey) ?? { used: 0, reserved: 0, inTok: 0, outTok: 0 }) },
    };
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

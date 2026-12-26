import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { authFetch } from '../../lib/firebase';

interface DispatchStatus {
  eligible: boolean;
  label: 'Dispatch eligible' | 'Dispatch blocked';
  decidingReason: string;
}

interface AdminApiManagementResponse {
  secretsGuide: {
    location: string;
    instructions: string;
    neverExposedToBrowser: boolean;
  };
  dispatchStatus?: DispatchStatus;
  durableAccounting?: {
    ready: boolean;
    flagEnabled: boolean;
    dbConnected: boolean;
    schemaVerified: boolean;
    schemaVersion: string | null;
    reason: string;
    migrationFile?: string;
  };
  sections: {
    bivia: {
      dispatchStatus?: DispatchStatus;
      provider: string;
      vendor: string;
      purpose: string;
      enabled: boolean;
      adminTestOnly: boolean;
      freeAllocationConfirmed: boolean;
      credentialsConfigured: boolean;
      a8ApiKeyConfigured: boolean;
      biviaTokensConfigured: boolean;
      activeSecretSource: 'A8_API_KEY' | 'BIVIA_TOKENS' | null;
      requiredSecretNames: string[];
      requiredConfigNames: string[];
      baseUrl: string;
      timeoutMs: number;
      maxRequestsPerDay: number;
      maxBillableTokensPerDay: number;
      minBillableTokensPerRequest: number;
      allocationExpiresAtIso: string | null;
      allocationSource: string;
      allowedScope: string;
      minConfidence: number;
      customerTrafficEnabled: boolean;
      persistentAccountingReady: boolean;
      verificationStatus: string;
      verificationDetail: string;
      usage: {
        persistenceMode: string;
        survivesRestart?: boolean;
        allocation?: {
          configuredTotalTokens: number | null;
          consumedTokensEffective: number;
          reservedTokens: number;
          remainingTokens: number | null;
          expiresAtIso: string | null;
        };
        reconciliation?: {
          reconciledProviderCalls: number;
          reconciledFloorAdjustments: number;
          lastReconciledDeltaTokens: number | null;
        };
        daily: {
          dayKey: string;
          requestsAttempted: number;
          requestsReserved: number;
          billableTokensEffective: number;
          inputTokensReported: number | null;
          billableTokensReported: number | null;
          usageSource: string;
        };
        abstentionCount: number;
        lowConfidenceCount: number;
        avgConfidence?: number | null;
        confidenceBuckets?: {
          high: number;
          medium: number;
          low: number;
          unknown: number;
        };
        lastOutcome: string | null;
        lastFailureCategory: string | null;
        avgDurationMs: number | null;
      };
    };
    cloudflare: {
      dispatchStatus?: DispatchStatus;
      provider: string;
      vendor: string;
      role: string;
      purpose: string;
      enabled: boolean;
      credentialsConfigured: boolean;
      tokenConfigured: boolean;
      accountIdConfigured: boolean;
      requiredSecretNames: string[];
      requiredConfigNames: string[];
      model: string;
      freePlanConfirmed: boolean;
      verificationStatus: string;
      verificationDetail: string;
      allocationInfo: {
        dayKey: string;
        requestsUsed: number;
        dailyRequestCap: number;
        estimatedUnitsUsed: number;
        dailyUnitCap: number;
        officialDailyFreeUnits: number | null;
        unitLabel: string;
      };
    };
    groq: {
      dispatchStatus?: DispatchStatus;
      provider: string;
      vendor: string;
      role: string;
      purpose: string;
      enabled: boolean;
      credentialsConfigured: boolean;
      requiredSecretNames: string[];
      requiredConfigNames: string[];
      model: string;
      verificationStatus: string;
      verificationDetail: string;
      allocationInfo: {
        dayKey: string;
        requestsUsed: number;
        dailyRequestCap: number;
        estimatedUnitsUsed: number;
        dailyUnitCap: number;
        officialDailyFreeUnits: number | null;
        unitLabel: string;
      };
    };
    geminiPolicy: {
      provider: string;
      vendor: string;
      role: string;
      purpose: string;
      enabled: boolean;
      credentialsConfigured: boolean;
      allowPaidPolicyAnalysis: boolean;
      freeOnlyMode: boolean;
      requiredSecretNames: string[];
      requiredConfigNames: string[];
      verificationStatus: string;
      verificationDetail: string;
    };
    personalConnections: {
      provider: string;
      vendor: string;
      role: string;
      purpose: string;
      enabled: boolean;
      credentialsConfigured: boolean;
      requiredSecretNames: string[];
      requiredConfigNames: string[];
      storagePolicy: string;
      verificationStatus: string;
      verificationDetail: string;
    };
  };
}

function StatusIndicator({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-[12.5px] font-medium ${
        ok ? 'text-emerald-300' : 'text-amber-300'
      }`}
    >
      {ok ? (
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      )}
      <span>{label}</span>
    </span>
  );
}

function SecretNamesList({ names, configured }: { names: string[]; configured: boolean }) {
  return (
    <div className="space-y-1">
      <p className="text-[12px] text-[#8690A2]">Required server secret{names.length > 1 ? 's' : ''}</p>
      <div className="flex flex-wrap gap-1.5">
        {names.map((name) => (
          <code
            key={name}
            className="px-2 py-0.5 rounded bg-[#101217] border border-[#2E3440] text-[11.5px] font-mono text-[#E8ECF3]"
          >
            {name}
          </code>
        ))}
        <span className="text-[12px] text-[#8690A2] self-center">
          ({configured ? 'configured' : 'missing'})
        </span>
      </div>
    </div>
  );
}

export function AdminApiManagementSection() {
  const [payload, setPayload] = useState<AdminApiManagementResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await authFetch('/api/admin/api-management');
      if (res.status === 401 || res.status === 403) {
        setError('Verified administrator access is required to view API management status.');
        setPayload(null);
        return;
      }
      if (!res.ok) {
        setError(`Could not load API management status (HTTP ${res.status}).`);
        return;
      }
      const json = (await res.json()) as AdminApiManagementResponse;
      setPayload(json);
    } catch {
      setError('Could not reach the server to load API management status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !payload) {
    return (
      <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 text-[14px] text-[#8690A2]">
        Loading server-side API management configuration...
      </section>
    );
  }

  if (error) {
    return (
      <section className="rounded-xl border border-amber-500/40 bg-amber-950/15 p-5 text-[14px] text-amber-200">
        {error}
      </section>
    );
  }

  if (!payload) return null;

  const { bivia, cloudflare, groq, geminiPolicy, personalConnections } = payload.sections;

  return (
    <div className="space-y-5">
      {/* Header + AI Studio Secrets Guide */}
      <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 max-w-3xl">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-[#5687ED]" aria-hidden="true" />
              <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
                Server-side provider &amp; credential management
              </h2>
            </div>
            <p className="text-[13.5px] text-[#A9B1C0] leading-relaxed">
              Verified administrator view of all five integration boundaries. Secret values are
              never returned to the browser, stored in local state, or exposed via VITE_ variables.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[#353B46] bg-[#20242D] hover:bg-[#282D38] text-[13px] font-medium text-[#E8ECF3] disabled:opacity-60 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh status</span>
          </button>
        </div>

        {/* Authoritative top-level dispatch decision */}
        {(() => {
          const overall = payload.dispatchStatus ?? {
            eligible: false,
            label: 'Dispatch blocked' as const,
            decidingReason: payload.durableAccounting?.reason ?? 'Accounting readiness not verified.',
          };
          return (
            <div
              className={`rounded-lg border px-4 py-3 flex flex-wrap items-start justify-between gap-3 ${
                overall.eligible
                  ? 'border-emerald-500/40 bg-emerald-950/20'
                  : 'border-amber-500/40 bg-amber-950/20'
              }`}
            >
              <div className="space-y-0.5">
                <StatusIndicator ok={overall.eligible} label={overall.label} />
                <p className="text-[13px] text-[#E8ECF3] leading-relaxed">
                  Deciding reason: <span className="text-[#A9B1C0]">{overall.decidingReason}</span>
                </p>
              </div>
              <span className="text-[12px] text-[#8690A2]">
                Credential presence never implies dispatch eligibility.
              </span>
            </div>
          );
        })()}

        {/* Separate system status checklist */}
        {payload.durableAccounting && (
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 rounded-lg bg-[#20242D] p-3.5 text-[12.5px]">
            <div>
              <dt className="text-[#8690A2]">Durable accounting</dt>
              <dd className="text-[#E8ECF3] font-medium mt-0.5">
                {payload.durableAccounting.ready
                  ? 'Ready'
                  : !payload.durableAccounting.flagEnabled
                    ? 'Disabled (safe default)'
                    : 'Not ready'}
              </dd>
            </div>
            <div>
              <dt className="text-[#8690A2]">Database compatibility</dt>
              <dd className="text-[#E8ECF3] font-medium mt-0.5">
                {!payload.durableAccounting.dbConnected
                  ? 'DB unavailable'
                  : payload.durableAccounting.schemaVerified
                    ? `Verified (${payload.durableAccounting.schemaVersion ?? 'current'})`
                    : 'Schema unverified'}
              </dd>
            </div>
            <div>
              <dt className="text-[#8690A2]">Internal safety caps</dt>
              <dd className="text-[#E8ECF3] font-medium mt-0.5 tabular-nums">
                CF {cloudflare.allocationInfo.requestsUsed}/{cloudflare.allocationInfo.dailyRequestCap} ·
                Groq {groq.allocationInfo.requestsUsed}/{groq.allocationInfo.dailyRequestCap}
              </dd>
            </div>
            <div>
              <dt className="text-[#8690A2]">BIVIA allocation</dt>
              <dd className="text-[#E8ECF3] font-medium mt-0.5 tabular-nums">
                {bivia.usage.allocation?.remainingTokens != null
                  ? `${bivia.usage.allocation.remainingTokens.toLocaleString()} left`
                  : 'Total cap unset'}
              </dd>
            </div>
          </dl>
        )}

        <div className="rounded-lg border border-[#353B46] bg-[#20242D] px-4 py-3 flex items-start gap-2.5 text-[13px] text-[#A9B1C0]">
          <Lock className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5" aria-hidden="true" />
          <p className="leading-relaxed">
            <strong className="font-semibold text-[#E8ECF3]">
              How to add or replace credentials ({payload.secretsGuide.location}):
            </strong>{' '}
            {payload.secretsGuide.instructions}
          </p>
        </div>
      </section>

      {/* 1. BIVIA Decision Intelligence */}
      <section className="rounded-xl border border-[#353B46] bg-[#171A21] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#2E3440] pb-3">
          <div className="space-y-1 max-w-3xl">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#5687ED]" aria-hidden="true" />
              <h3 className="text-[16.5px] font-semibold text-[#E8ECF3]">
                1. BIVIA decision intelligence ({bivia.vendor})
              </h3>
            </div>
            <p className="text-[13.5px] text-[#A9B1C0] leading-relaxed">{bivia.purpose}</p>
          </div>
          <div className="flex flex-col items-end gap-1 shrink-0">
            <StatusIndicator
              ok={Boolean(bivia.dispatchStatus?.eligible)}
              label={bivia.dispatchStatus?.label ?? 'Dispatch blocked'}
            />
            <span className="text-[12px] text-[#8690A2]">
              Credentials: {bivia.credentialsConfigured ? 'present' : 'missing'} ·{' '}
              {bivia.customerTrafficEnabled ? 'Customer live' : 'No customer traffic'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-[13px]">
          <div className="space-y-2">
            <SecretNamesList
              names={bivia.requiredSecretNames}
              configured={bivia.credentialsConfigured}
            />
            <p className="text-[12px] text-[#8690A2] leading-relaxed">
              Credential detection:{' '}
              <span className="font-mono text-[#E8ECF3]">A8_API_KEY</span>{' '}
              ({bivia.a8ApiKeyConfigured ? 'set' : 'missing'}) ·{' '}
              <span className="font-mono text-[#E8ECF3]">BIVIA_TOKENS</span>{' '}
              ({bivia.biviaTokensConfigured ? 'set' : 'missing'})
              {bivia.activeSecretSource ? (
                <>
                  {' '}· Active:{' '}
                  <span className="font-mono text-emerald-300">{bivia.activeSecretSource}</span>
                  {bivia.a8ApiKeyConfigured && bivia.biviaTokensConfigured
                    ? ' (preferred)'
                    : ''}
                </>
              ) : null}
            </p>
            <p className="text-[12px] text-[#8690A2] leading-relaxed">
              Status: <span className="text-[#E8ECF3]">{bivia.verificationDetail}</span>
            </p>
          </div>

          <div className="space-y-1.5 text-[#A9B1C0]">
            <p className="text-[12px] text-[#8690A2]">Project 1 server configuration (not provider-reported)</p>
            <p className="tabular-nums">
              Scope: <span className="text-[#E8ECF3] font-mono text-[12px]">{bivia.allowedScope}</span> ·
              Admin-only: <span className="text-[#E8ECF3]">{bivia.adminTestOnly ? 'yes' : 'no'}</span>
            </p>
            <p className="tabular-nums">
              Free allocation confirmed:{' '}
              <span className="text-[#E8ECF3]">{bivia.freeAllocationConfirmed ? 'yes' : 'no'}</span>
            </p>
            <p className="tabular-nums">
              Allocation expiry:{' '}
              <span className="text-[#E8ECF3]">
                {bivia.allocationExpiresAtIso
                  ? bivia.allocationExpiresAtIso.slice(0, 10)
                  : 'Not set (fails closed)'}
              </span>
            </p>
            <p className="tabular-nums">
              Configured daily caps: {bivia.maxRequestsPerDay} req /{' '}
              {bivia.maxBillableTokensPerDay.toLocaleString()} billable tokens
            </p>
          </div>

          <div className="space-y-1.5 text-[#A9B1C0]">
            <p className="text-[12px] text-[#8690A2]">
              {bivia.usage.survivesRestart
                ? 'Restart-safe ledger (pending PostgreSQL migration)'
                : 'Session-only usage (pending Stage 2A.7 persistent accounting)'}
            </p>
            <p className="tabular-nums">
              Today ({bivia.usage.daily.dayKey}):{' '}
              <span className="text-[#E8ECF3]">
                {bivia.usage.daily.requestsAttempted} req ·{' '}
                {bivia.usage.daily.billableTokensEffective.toLocaleString()} billable tokens (est./floor)
              </span>
            </p>
            <p className="tabular-nums">
              Allocation balance:{' '}
              <span className="text-[#E8ECF3]">
                {bivia.usage.allocation?.remainingTokens != null
                  ? `${bivia.usage.allocation.remainingTokens.toLocaleString()} / ${bivia.usage.allocation.configuredTotalTokens?.toLocaleString() ?? '—'}`
                  : 'Total cap not configured'}
              </span>
            </p>
            <p className="tabular-nums">
              Reported input / billable:{' '}
              <span className="text-[#E8ECF3]">
                {bivia.usage.daily.inputTokensReported ?? '—'} /{' '}
                {bivia.usage.daily.billableTokensReported ?? '—'}
              </span>
            </p>
            <p className="tabular-nums">
              Abstentions / low-conf / avg conf:{' '}
              <span className="text-[#E8ECF3]">
                {bivia.usage.abstentionCount} / {bivia.usage.lowConfidenceCount} /{' '}
                {bivia.usage.avgConfidence != null ? bivia.usage.avgConfidence.toFixed(2) : '—'}
              </span>
            </p>
            {bivia.usage.reconciliation && (
              <p className="text-[12px] text-[#8690A2] tabular-nums">
                Reconciled: {bivia.usage.reconciliation.reconciledProviderCalls} calls ·{' '}
                {bivia.usage.reconciliation.reconciledFloorAdjustments} floor-adjusted
              </p>
            )}
            <p className="text-[12px] text-[#8690A2]">
              Min {bivia.minBillableTokensPerRequest.toLocaleString()} billable tokens/request · 0 output
              tokens ≠ 0 consumption.
            </p>
          </div>
        </div>

        <div className="rounded-lg bg-[#20242D] px-3.5 py-2.5 flex items-start gap-2 text-[12.5px] text-amber-200/90">
          <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            Separate explicit BIVIA consent is required for every call. Existing Cloudflare/Groq
            consent never authorizes BIVIA. Customer routing stays disabled until commercial terms
            and Stage 2A.7 persistent quota accounting are verified.
          </span>
        </div>
      </section>

      {/* Grid for the remaining 4 dedicated sections */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        {/* 2. Cloudflare Managed Generation */}
        <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-3 flex flex-col">
          <div className="flex items-start justify-between gap-2 border-b border-[#2E3440] pb-3">
            <div>
              <h3 className="text-[15.5px] font-semibold text-[#E8ECF3]">
                2. {cloudflare.vendor}
              </h3>
              <p className="text-[12.5px] text-[#5687ED] mt-0.5">{cloudflare.role}</p>
            </div>
            <div className="flex flex-col items-end gap-1 shrink-0">
              <StatusIndicator
                ok={Boolean(cloudflare.dispatchStatus?.eligible)}
                label={cloudflare.dispatchStatus?.label ?? 'Dispatch blocked'}
              />
              <span className="text-[11.5px] text-[#8690A2]">
                Credentials: {cloudflare.credentialsConfigured ? 'present' : 'missing'}
              </span>
            </div>
          </div>
          <p className="text-[13px] text-[#A9B1C0] leading-relaxed">{cloudflare.purpose}</p>
          <SecretNamesList
            names={cloudflare.requiredSecretNames}
            configured={cloudflare.credentialsConfigured}
          />
          <div className="text-[12.5px] text-[#8690A2] space-y-1 mt-auto pt-2 border-t border-[#2E3440]">
            <p>
              Model: <span className="font-mono text-[#E8ECF3]">{cloudflare.model}</span> · Enabled:{' '}
              <span className="text-[#E8ECF3]">{cloudflare.enabled ? 'yes' : 'no'}</span>
            </p>
            <p className="tabular-nums">
              Session usage ({cloudflare.allocationInfo.dayKey}):{' '}
              {cloudflare.allocationInfo.requestsUsed}/{cloudflare.allocationInfo.dailyRequestCap} req ·{' '}
              {cloudflare.allocationInfo.estimatedUnitsUsed.toLocaleString()}/
              {cloudflare.allocationInfo.dailyUnitCap.toLocaleString()}{' '}
              {cloudflare.allocationInfo.unitLabel}
            </p>
            <p>Status: {cloudflare.verificationDetail}</p>
          </div>
        </section>

        {/* 3. Groq Managed Generation */}
        <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-3 flex flex-col">
          <div className="flex items-start justify-between gap-2 border-b border-[#2E3440] pb-3">
            <div>
              <h3 className="text-[15.5px] font-semibold text-[#E8ECF3]">3. {groq.vendor}</h3>
              <p className="text-[12.5px] text-[#5687ED] mt-0.5">{groq.role}</p>
            </div>
            <div className="flex flex-col items-end gap-1 shrink-0">
              <StatusIndicator
                ok={Boolean(groq.dispatchStatus?.eligible)}
                label={groq.dispatchStatus?.label ?? 'Dispatch blocked'}
              />
              <span className="text-[11.5px] text-[#8690A2]">
                Credentials: {groq.credentialsConfigured ? 'present' : 'missing'}
              </span>
            </div>
          </div>
          <p className="text-[13px] text-[#A9B1C0] leading-relaxed">{groq.purpose}</p>
          <SecretNamesList
            names={groq.requiredSecretNames}
            configured={groq.credentialsConfigured}
          />
          <div className="text-[12.5px] text-[#8690A2] space-y-1 mt-auto pt-2 border-t border-[#2E3440]">
            <p>
              Model: <span className="font-mono text-[#E8ECF3]">{groq.model}</span> · Enabled:{' '}
              <span className="text-[#E8ECF3]">{groq.enabled ? 'yes' : 'no'}</span>
            </p>
            <p className="tabular-nums">
              Session usage ({groq.allocationInfo.dayKey}): {groq.allocationInfo.requestsUsed}/
              {groq.allocationInfo.dailyRequestCap} {groq.allocationInfo.unitLabel}
            </p>
            <p>Status: {groq.verificationDetail}</p>
          </div>
        </section>

        {/* 4. Optional Gemini Policy Analysis */}
        <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-3 flex flex-col">
          <div className="flex items-start justify-between gap-2 border-b border-[#2E3440] pb-3">
            <div>
              <h3 className="text-[15.5px] font-semibold text-[#E8ECF3]">
                4. Optional Gemini policy analysis
              </h3>
              <p className="text-[12.5px] text-[#5687ED] mt-0.5">{geminiPolicy.role}</p>
            </div>
            <StatusIndicator
              ok={geminiPolicy.credentialsConfigured && geminiPolicy.enabled}
              label={
                !geminiPolicy.credentialsConfigured
                  ? 'Missing key'
                  : geminiPolicy.enabled
                    ? 'Enabled (policy)'
                    : 'Blocked (free-only)'
              }
            />
          </div>
          <p className="text-[13px] text-[#A9B1C0] leading-relaxed">{geminiPolicy.purpose}</p>
          <SecretNamesList
            names={geminiPolicy.requiredSecretNames}
            configured={geminiPolicy.credentialsConfigured}
          />
          <div className="text-[12.5px] text-[#8690A2] space-y-1 mt-auto pt-2 border-t border-[#2E3440]">
            <p>
              Free-only mode: <span className="text-[#E8ECF3]">{geminiPolicy.freeOnlyMode ? 'on' : 'off'}</span> ·
              Paid policy flag:{' '}
              <span className="text-[#E8ECF3]">
                {geminiPolicy.allowPaidPolicyAnalysis ? 'true' : 'false'}
              </span>
            </p>
            <p>Status: {geminiPolicy.verificationDetail}</p>
          </div>
        </section>

        {/* 5. Personal API Connections (BYOK) */}
        <section className="rounded-xl border border-[#2E3440] bg-[#171A21] p-5 space-y-3 flex flex-col">
          <div className="flex items-start justify-between gap-2 border-b border-[#2E3440] pb-3">
            <div className="flex items-start gap-2">
              <Cpu className="h-4 w-4 text-[#8690A2] shrink-0 mt-1" aria-hidden="true" />
              <div>
                <h3 className="text-[15.5px] font-semibold text-[#E8ECF3]">
                  5. Personal API connections (BYOK)
                </h3>
                <p className="text-[12.5px] text-[#8690A2] mt-0.5">{personalConnections.role}</p>
              </div>
            </div>
            <StatusIndicator
              ok={personalConnections.enabled && personalConnections.credentialsConfigured}
              label={personalConnections.enabled ? 'Enabled' : 'Disabled (MVP)'}
            />
          </div>
          <p className="text-[13px] text-[#A9B1C0] leading-relaxed">{personalConnections.purpose}</p>
          <SecretNamesList
            names={personalConnections.requiredSecretNames}
            configured={personalConnections.credentialsConfigured}
          />
          <div className="text-[12.5px] text-[#8690A2] space-y-1 mt-auto pt-2 border-t border-[#2E3440]">
            <p>{personalConnections.storagePolicy}</p>
            <p>Status: {personalConnections.verificationDetail}</p>
          </div>
        </section>
      </div>
    </div>
  );
}

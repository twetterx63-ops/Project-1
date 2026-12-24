import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Info,
  RefreshCw,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import { authFetch } from '../../lib/firebase';
import { SkeletonBlock } from '../ui/StateViews';
import type { MultiProviderStatusPayload } from '../../utils/providerStatus';

interface ConfigSummary {
  managedAiProvider: string;
  groqKeyConfigured: boolean;
  primaryModel: string;
  singleModelMode: boolean;
  primaryModelEligible: boolean;
  primaryModelIssue: string;
  allowlistMode: 'explicit_env' | 'backend_derived';
  fallbackModelsEnabled: boolean;
  automaticModelSwitching: boolean;
  byokEnabled: boolean;
  encryptionKeyConfigured: boolean;
  ollamaEnabled: boolean;
  defaults: {
    devMonthlyLimit: number;
    globalDailyRequestCap: number;
    globalRpm: number;
    globalTpm: number;
    perUserRpm: number;
    maxInputTokens: number;
    maxOutputTokens: number;
  };
}

interface ManagedStatusResponse {
  status: string;
  configured: boolean;
  configuredModel: string;
  resolvedModel?: string;
  resolutionSource?: 'explicit_env' | 'auto_discovered' | 'none';
  discoveryVerified?: boolean;
  inferenceVerified?: boolean;
  modelsDiscoveredAt?: string | null;
  readiness?: {
    cooldownActive: boolean;
    retryAfterAt: string | null;
    lastDiscoveryError: string | null;
    cacheExpiresAt: string | null;
  };
  configSummary?: ConfigSummary;
  multiProvider?: MultiProviderStatusPayload;
}

interface AiProviderConfigSectionProps {
  isAuthenticated: boolean;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

export function AiProviderConfigSection({
  isAuthenticated,
  onNotify,
}: AiProviderConfigSectionProps) {
  const [loading, setLoading] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [data, setData] = useState<ManagedStatusResponse | null>(null);
  const [devInfoOpen, setDevInfoOpen] = useState(false);

  const loadConfig = useCallback(async () => {
    if (!isAuthenticated) {
      setData(null);
      return;
    }
    setLoading(true);
    try {
      const res = await authFetch('/api/managed-ai/status');
      if (!res.ok) return;
      const json = (await res.json()) as ManagedStatusResponse;
      setData(json);
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleTroubleshootDiscover = async () => {
    if (!isAuthenticated || discovering) return;
    setDiscovering(true);
    try {
      const res = await authFetch('/api/managed-ai/discover-models', {
        method: 'POST',
        body: JSON.stringify({ provider: 'groq', force: false }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        status?: ManagedStatusResponse;
        models?: unknown[];
        fromCache?: boolean;
        cooldownSkipped?: boolean;
        error?: string;
      };
      if (!res.ok) {
        onNotify('Discovery failed', body.error || 'Could not query provider models.', 'warning');
        return;
      }
      if (body.status) setData(body.status);
      onNotify(
        body.cooldownSkipped
          ? 'Discovery paused (cooldown)'
          : body.fromCache
            ? 'Loaded cached model list'
            : 'Model discovery complete',
        `Found ${Array.isArray(body.models) ? body.models.length : 0} eligible allowlisted model(s).`,
        body.cooldownSkipped ? 'warning' : 'success'
      );
    } finally {
      setDiscovering(false);
    }
  };

  const summary = data?.configSummary;
  const mp = data?.multiProvider;
  const cfHealth = mp?.providers.cloudflare.health;
  const cfQuota = mp?.providers.cloudflare.quota;
  const groqHealth = mp?.providers.groq.health;
  const groqQuota = mp?.providers.groq.quota;

  const cfUsable =
    cfHealth?.state === 'Available' || cfHealth?.state === 'Configured but unverified';
  const groqUsable =
    Boolean(mp?.summary.fallbackEnabled) &&
    (groqHealth?.state === 'Available' || groqHealth?.state === 'Configured but unverified');

  const activeModel = mp
    ? cfUsable
      ? cfHealth?.model || ''
      : groqUsable
        ? groqHealth?.model || ''
        : cfHealth?.model || groqHealth?.model || ''
    : data?.resolvedModel || data?.configuredModel || '';

  const activeProviderName = mp
    ? cfUsable
      ? 'Cloudflare Workers AI'
      : groqUsable
        ? 'Groq (secondary fallback)'
        : 'Local Intelligence'
    : 'Managed provider';

  const isReady = mp
    ? cfUsable || groqUsable
    : data?.status === 'ready' && Boolean(activeModel);
  const isUnverified = mp
    ? (cfUsable && cfHealth?.state !== 'Available') ||
      (!cfUsable && groqUsable && groqHealth?.state !== 'Available')
    : data?.status === 'needs_model_discovery' ||
      (data?.status === 'ready' && !data.inferenceVerified);
  const isLimited = mp
    ? !cfUsable &&
      !groqUsable &&
      (cfHealth?.state === 'Daily quota exhausted' ||
        cfHealth?.state === 'Internal usage limit reached' ||
        groqHealth?.state === 'Internal usage limit reached')
    : data?.status === 'rate_limited' ||
      data?.status === 'daily_cap_reached' ||
      data?.status === 'monthly_quota_reached';

  const statusHeading = !data
    ? 'Checking status...'
    : isReady && !isUnverified
      ? `AI refinement is available (${activeProviderName})`
      : isUnverified
        ? `${activeProviderName} configured — availability unverified`
        : isLimited
          ? 'Usage limit reached'
          : data.status === 'invalid_primary_model'
            ? 'Selected model needs attention'
            : 'External AI refinement is not configured';

  const statusDescription = !data
    ? 'Reading server configuration without making any external AI call.'
    : isReady && !isUnverified
      ? `Primary routing is ready using ${activeProviderName}${activeModel ? ` (${activeModel})` : ''}. Requests only run when you give explicit consent.`
      : isUnverified
        ? activeModel
          ? `${activeProviderName} is configured with ${activeModel}; live availability is verified only when you submit an authorised request.`
          : 'Provider access is configured. Local refinement works immediately without consent.'
        : isLimited
          ? 'Free-tier usage or rate limits have been reached. Requests fall back to Local Intelligence without enabling billing.'
          : data.status === 'invalid_primary_model'
            ? 'The configured model is not eligible for the free tier. Local refinement remains available.'
            : 'No external refinement provider is active right now. Local Intelligence works without any API key.';

  return (
    <section
      aria-labelledby="ai-provider-config-heading"
      className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 space-y-4"
    >
      {/* Clean user-facing header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-[#2E3440]">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-lg border border-[#5687ED]/30 bg-[#5687ED]/10 flex items-center justify-center shrink-0">
            <Cpu className="h-4 w-4 text-[#5687ED]" aria-hidden="true" />
          </div>
          <div>
            <h2 id="ai-provider-config-heading" className="text-[16px] font-semibold text-[#E8ECF3]">
              AI Refinement Service
            </h2>
            <p className="text-[13px] text-[#A9B1C0] mt-0.5 leading-relaxed">
              Manage how Project 1 powers AI-assisted prompt refinement.
            </p>
          </div>
        </div>

        {isAuthenticated && (
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadConfig()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#252A35] text-xs font-medium text-[#E8ECF3] disabled:opacity-55 self-start sm:self-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        )}
      </div>

      {/* Simple user-facing summary */}
      {!isAuthenticated ? (
        <div className="rounded-lg border border-[#353B46] bg-[#171A21] p-4 text-[13px] text-[#A9B1C0] leading-relaxed flex items-start gap-2.5">
          <Info className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            Sign in to view your refinement service status. Local prompt analysis and Manual Mode
            work without signing in or connecting an API key.
          </span>
        </div>
      ) : loading && !data ? (
        <SkeletonBlock className="h-24 w-full" />
      ) : (
        <div className="space-y-4">
          <div className="rounded-lg border border-[#353B46] bg-[#171A21] p-4 space-y-2.5">
            <div className="flex items-start gap-2.5">
              {isReady && !isUnverified ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
              ) : (
                <AlertCircle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <div className="space-y-1 min-w-0">
                <p className="text-[14px] font-semibold text-[#E8ECF3]">{statusHeading}</p>
                <p className="text-[13px] text-[#A9B1C0] leading-relaxed">{statusDescription}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-2 border-t border-[#2E3440] text-[12px] text-[#A9B1C0]">
              <span>
                Refinement mode:{' '}
                <strong className="text-[#E8ECF3] font-medium">
                  {data?.configured ? 'Managed free tier' : 'Manual Mode'}
                </strong>
              </span>
              {activeModel && (
                <span>
                  Active model:{' '}
                  <strong className="text-[#E8ECF3] font-medium font-mono text-[11.5px]">{activeModel}</strong>
                </span>
              )}
              <span>
                Hierarchy:{' '}
                <strong className="text-[#E8ECF3] font-medium">
                  {mp
                    ? mp.summary.fallbackEnabled
                      ? 'Cloudflare → Groq → Local'
                      : 'Cloudflare → Local'
                    : 'Managed → Local'}
                </strong>
              </span>
              <span>
                Personal API keys (BYOK):{' '}
                <strong className="text-[#E8ECF3] font-medium">
                  {summary?.byokEnabled ? 'Enabled' : 'Disabled'}
                </strong>
              </span>
            </div>

            {mp && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-2">
                <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#E8ECF3]">Primary provider: Cloudflare</span>
                    <span
                      className={`text-[11px] font-medium ${
                        cfHealth?.state === 'Available'
                          ? 'text-emerald-300'
                          : cfHealth?.state === 'Configured but unverified'
                            ? 'text-amber-300'
                            : 'text-[#8690A2]'
                      }`}
                    >
                      {cfHealth?.state ?? 'Unknown'}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-[#A9B1C0] break-all">
                    {mp.summary.cloudflare.model}
                  </p>
                  <p className="text-[11px] text-[#8690A2]">
                    Quota: {cfQuota?.unitsUsed ?? 0} / {mp.summary.cloudflare.dailyNeuronCap.toLocaleString()} neurons (est.)
                  </p>
                  <p className="text-[11px] text-[#8690A2]">
                    Requests: {cfQuota?.requestsUsed ?? 0} / {mp.summary.cloudflare.dailyRequestCap}/day · Free plan:{' '}
                    {mp.summary.cloudflare.freePlanConfirmed ? 'Confirmed' : 'Required'}
                  </p>
                </div>

                <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#E8ECF3]">Secondary provider: Groq</span>
                    <span
                      className={`text-[11px] font-medium ${
                        groqHealth?.state === 'Available'
                          ? 'text-emerald-300'
                          : groqHealth?.state === 'Configured but unverified'
                            ? 'text-amber-300'
                            : 'text-[#8690A2]'
                      }`}
                    >
                      {groqHealth?.state ?? 'Unknown'}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-[#A9B1C0] break-all">
                    {mp.summary.groq.model || 'Not configured'}
                  </p>
                  <p className="text-[11px] text-[#8690A2]">
                    Quota: {groqQuota?.requestsUsed ?? 0} / {mp.summary.groq.dailyRequestCap} req/day
                  </p>
                  <p className="text-[11px] text-[#8690A2]">
                    Backup fallback: {mp.summary.fallbackEnabled ? 'Enabled' : 'Disabled'}
                  </p>
                </div>

                <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#E8ECF3]">Final fallback: Local Intelligence</span>
                    <span className="text-[11px] font-medium text-emerald-300">Available</span>
                  </div>
                  <p className="font-mono text-[11px] text-[#A9B1C0]">deterministic-local</p>
                  <p className="text-[11px] text-[#8690A2]">Quota: Unlimited (zero API cost)</p>
                  <p className="text-[11px] text-[#8690A2]">Used automatically when external AI is unavailable</p>
                </div>
              </div>
            )}
          </div>

          {summary?.primaryModel && !summary.primaryModelEligible && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-950/20 px-3.5 py-2.5 text-xs text-red-200">
              <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{summary.primaryModelIssue}</span>
            </div>
          )}

          {/* Expandable Developer Information */}
          <div className="rounded-lg border border-[#353B46] bg-[#171A21] overflow-hidden">
            <button
              type="button"
              onClick={() => {
                const next = !devInfoOpen;
                setDevInfoOpen(next);
                if (next) {
                  onNotify(
                    'Developer Information',
                    'Technical configuration details opened (no external requests made).',
                    'info'
                  );
                }
              }}
              aria-expanded={devInfoOpen}
              className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#20242D] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#5687ED]"
            >
              <div>
                <p className="text-[13px] font-semibold text-[#E8ECF3]">Developer Information</p>
                <p className="text-[12px] text-[#8690A2] mt-0.5">
                  Environment variables, rate limits, quotas, and provider diagnostics
                </p>
              </div>
              {devInfoOpen ? (
                <ChevronUp className="h-4 w-4 text-[#A9B1C0] shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#A9B1C0] shrink-0" aria-hidden="true" />
              )}
            </button>

            {devInfoOpen && (
              <div className="p-4 pt-3 border-t border-[#2E3440] space-y-4">
                {/* Stage 2A.5 Multi-Provider Hierarchy (non-secret) */}
                {data?.multiProvider && (
                  <div className="space-y-2.5 pb-3 border-b border-[#2E3440]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[#E8ECF3]">
                        Multi-Provider Hierarchy (Free-Only: {data.multiProvider.summary.freeOnly ? 'On' : 'Off'})
                      </p>
                      <span className="text-[11px] text-[#8690A2]">
                        UTC reset: {new Date(data.multiProvider.resetAtUtc).toUTCString()}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#E8ECF3]">1. Cloudflare Workers AI (Primary)</span>
                          <span className="text-[11px] text-[#A9B1C0]">
                            {data.multiProvider.providers.cloudflare.health.state}
                          </span>
                        </div>
                        <p className="font-mono text-[11px] text-[#A9B1C0] break-all">
                          {data.multiProvider.summary.cloudflare.model}
                        </p>
                        <p className="text-[11px] text-[#8690A2]">
                          Cap: {data.multiProvider.summary.cloudflare.dailyNeuronCap.toLocaleString()} /{' '}
                          {data.multiProvider.summary.cloudflare.officialDailyFreeNeurons.toLocaleString()} neurons/day · Used (est.):{' '}
                          {data.multiProvider.providers.cloudflare.quota.unitsUsed}
                        </p>
                        <p className="text-[11px] text-[#8690A2]">
                          Token: {data.multiProvider.summary.cloudflare.tokenConfigured ? 'Set' : 'Missing'} · Account ID:{' '}
                          {data.multiProvider.summary.cloudflare.accountIdConfigured
                            ? data.multiProvider.summary.cloudflare.accountIdFormatValid
                              ? 'Set (hidden)'
                              : 'Invalid format'
                            : 'Missing'}{' '}
                          · Free plan:{' '}
                          {data.multiProvider.summary.cloudflare.freePlanConfirmed ? 'Confirmed' : 'Unconfirmed'}
                        </p>
                      </div>

                      <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#E8ECF3]">2. Groq (Secondary Fallback)</span>
                          <span className="text-[11px] text-[#A9B1C0]">
                            {data.multiProvider.providers.groq.health.state}
                          </span>
                        </div>
                        <p className="font-mono text-[11px] text-[#A9B1C0] break-all">
                          {data.multiProvider.summary.groq.model || 'Auto-discovered'}
                        </p>
                        <p className="text-[11px] text-[#8690A2]">
                          Cap: {data.multiProvider.summary.groq.dailyRequestCap} req/day · Used:{' '}
                          {data.multiProvider.providers.groq.quota.requestsUsed} · Fallback:{' '}
                          {data.multiProvider.summary.fallbackEnabled ? 'Enabled' : 'Disabled'}
                        </p>
                        <p className="text-[11px] text-[#8690A2]">
                          Key: {data.multiProvider.summary.groq.keyConfigured ? 'Detected (hidden)' : 'Not detected'} · RPM:{' '}
                          {data.multiProvider.summary.groq.rpm}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* Technical env status */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1">
                    <p className="text-[11px] text-[#8690A2]">MANAGED_AI_PROVIDER</p>
                    <p className="text-sm font-semibold text-[#E8ECF3] font-mono">
                      {summary?.managedAiProvider ?? 'groq'}
                    </p>
                    <p className="text-[11px] text-[#8690A2]">Legacy fallback gate (Cloudflare is primary)</p>
                  </div>

                  <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1">
                    <p className="text-[11px] text-[#8690A2]">GROQ_API_KEY</p>
                    <p className="text-sm font-semibold flex items-center gap-1.5">
                      {summary?.groqKeyConfigured ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                          <span className="text-emerald-300">Detected</span>
                        </>
                      ) : (
                        <>
                          <AlertCircle className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                          <span className="text-amber-300">Not detected</span>
                        </>
                      )}
                    </p>
                    <p className="text-[11px] text-[#8690A2]">Server-only secret (hidden)</p>
                  </div>

                  <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1">
                    <p className="text-[11px] text-[#8690A2]">GROQ_MODEL</p>
                    <p className="text-xs font-semibold text-[#E8ECF3] font-mono break-all">
                      {summary?.primaryModel || 'Not set'}
                    </p>
                    <p className="text-[11px] text-[#8690A2]">
                      {summary?.singleModelMode
                        ? summary.primaryModelEligible
                          ? 'Locked secondary model'
                          : 'Ineligible model ID'
                        : 'Set server-side in Secrets'}
                    </p>
                  </div>

                  <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1">
                    <p className="text-[11px] text-[#8690A2]">Eligibility &amp; fallback</p>
                    <p className="text-xs font-semibold text-[#E8ECF3]">
                      {summary?.allowlistMode === 'explicit_env' ? 'Explicit env allowlist' : 'Backend-derived'}
                    </p>
                    <p className="text-[11px] text-[#8690A2]">
                      Backup fallback: {mp?.summary.fallbackEnabled ? 'On' : 'Off'} · Auto model switch: Off
                    </p>
                  </div>
                </div>

                {/* Built-in conservative defaults */}
                {summary && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                      <h3 className="text-xs font-semibold text-[#E8ECF3]">
                        Built-In Rate Limits &amp; Quotas (All Optional Env Vars)
                      </h3>
                    </div>
                    <p className="text-[11.5px] text-[#A9B1C0] leading-relaxed">
                      On HTTP 429 or limit exhaustion, requests stop immediately with zero retries,
                      model switching, or paid upgrades.
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
                      <div className="rounded-md border border-[#2E3440] bg-[#101217] px-3 py-2">
                        <span className="block text-[10.5px] text-[#8690A2]">Monthly / user</span>
                        <span className="font-mono font-medium text-[#E8ECF3]">{summary.defaults.devMonthlyLimit}</span>
                      </div>
                      <div className="rounded-md border border-[#2E3440] bg-[#101217] px-3 py-2">
                        <span className="block text-[10.5px] text-[#8690A2]">Global / day</span>
                        <span className="font-mono font-medium text-[#E8ECF3]">{summary.defaults.globalDailyRequestCap}</span>
                      </div>
                      <div className="rounded-md border border-[#2E3440] bg-[#101217] px-3 py-2">
                        <span className="block text-[10.5px] text-[#8690A2]">Global RPM</span>
                        <span className="font-mono font-medium text-[#E8ECF3]">{summary.defaults.globalRpm}</span>
                      </div>
                      <div className="rounded-md border border-[#2E3440] bg-[#101217] px-3 py-2">
                        <span className="block text-[10.5px] text-[#8690A2]">Global TPM</span>
                        <span className="font-mono font-medium text-[#E8ECF3]">{summary.defaults.globalTpm}</span>
                      </div>
                      <div className="rounded-md border border-[#2E3440] bg-[#101217] px-3 py-2">
                        <span className="block text-[10.5px] text-[#8690A2]">User RPM</span>
                        <span className="font-mono font-medium text-[#E8ECF3]">{summary.defaults.perUserRpm}</span>
                      </div>
                      <div className="rounded-md border border-[#2E3440] bg-[#101217] px-3 py-2">
                        <span className="block text-[10.5px] text-[#8690A2]">In / Out tok</span>
                        <span className="font-mono font-medium text-[#E8ECF3]">
                          {summary.defaults.maxInputTokens}/{summary.defaults.maxOutputTokens}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Optional future provider flags */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs pt-2 border-t border-[#2E3440]">
                  <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1">
                    <p className="font-semibold text-[#E8ECF3]">Additional Groq Models</p>
                    <p className="text-[#A9B1C0] leading-relaxed">
                      Optional <code className="text-[#E8ECF3]">GROQ_ALLOWED_MODELS</code> allowlist.
                    </p>
                    <p className="text-[11px] text-[#8690A2]">
                      Mode: {summary?.allowlistMode === 'explicit_env' ? 'Explicit' : 'Backend-derived'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1">
                    <p className="font-semibold text-[#E8ECF3]">BYOK Credentials</p>
                    <p className="text-[#A9B1C0] leading-relaxed">
                      Requires <code className="text-[#E8ECF3]">ENABLE_BYOK=true</code> and{' '}
                      <code className="text-[#E8ECF3]">CREDENTIALS_ENCRYPTION_KEY</code>.
                    </p>
                    <p className="text-[11px] text-[#8690A2]">
                      Status: {summary?.byokEnabled ? 'Enabled' : 'Disabled (default)'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-[#2E3440] bg-[#101217] p-3 space-y-1">
                    <p className="font-semibold text-[#E8ECF3]">Local Ollama (Dev Only)</p>
                    <p className="text-[#A9B1C0] leading-relaxed">
                      Set <code className="text-[#E8ECF3]">ENABLE_LOCAL_OLLAMA=true</code> in dev.
                    </p>
                    <p className="text-[11px] text-[#8690A2]">
                      Status: {summary?.ollamaEnabled ? 'Enabled (dev)' : 'Disabled (default)'}
                    </p>
                  </div>
                </div>

                {/* Troubleshooting-only manual model discovery (hidden when GROQ_MODEL is locked) */}
                <div className="pt-3 border-t border-[#2E3440] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5 text-xs">
                    <p className="font-semibold text-[#E8ECF3]">Model Locking &amp; Discovery</p>
                    <p className="text-[#8690A2] leading-relaxed">
                      {summary?.singleModelMode
                        ? `Both providers use locked free-tier models (Cloudflare: ${mp?.summary.cloudflare.model ?? '@cf/google/gemma-4-26b-a4b-it'}, Groq: ${summary.primaryModel}). Manual model discovery is not needed.`
                        : `Normally resolved automatically when needed with caching and cooldowns.${
                            data?.modelsDiscoveredAt
                              ? ` Last verified: ${new Date(data.modelsDiscoveredAt).toLocaleString()}.`
                              : ' Not queried yet.'
                          }${
                            data?.readiness?.lastDiscoveryError
                              ? ` Last error: ${data.readiness.lastDiscoveryError}`
                              : ''
                          }`}
                    </p>
                  </div>
                  {!summary?.singleModelMode && (
                    <button
                      type="button"
                      disabled={discovering || !data?.configured}
                      onClick={() => void handleTroubleshootDiscover()}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-[#353B46] bg-[#101217] hover:bg-[#252A35] text-xs font-medium text-[#E8ECF3] disabled:opacity-50 whitespace-nowrap shrink-0 self-start sm:self-auto"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${discovering ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>{discovering ? 'Checking...' : 'Discover Models'}</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

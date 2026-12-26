// Maps backend managed AI readiness payloads to clear consumer-friendly states.
// Does NOT perform external provider calls or invent availability.
// Distinguishes model discovery verification from actual inference availability.

export type CanonicalProviderState =
  | 'Manual Mode'
  | 'Provider not connected'
  | 'Provider configured, availability unverified'
  | 'Provider available'
  | 'Limit reached'
  | 'Temporarily unavailable';

export interface ProviderHealthSummaryPayload {
  provider: 'cloudflare' | 'groq';
  state:
    | 'Not configured'
    | 'Configured but unverified'
    | 'Available'
    | 'Temporarily unavailable'
    | 'Daily quota exhausted'
    | 'Internal usage limit reached'
    | 'Authentication error'
    | 'Disabled';
  detail: string;
  model: string;
  cooldownUntilIso: string | null;
  lastErrorKind: string | null;
  lastErrorSummary: string | null;
  lastVerifiedAtIso: string | null;
  resetAtIso: string | null;
}

export interface ProviderQuotaSummaryPayload {
  provider: 'cloudflare' | 'groq';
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

export interface MultiProviderStatusPayload {
  summary: {
    freeOnly: boolean;
    fallbackEnabled: boolean;
    hierarchy: readonly ('cloudflare' | 'groq' | 'local')[];
    cloudflare: {
      enabled: boolean;
      tokenConfigured: boolean;
      accountIdConfigured: boolean;
      accountIdFormatValid: boolean;
      model: string;
      modelAllowed: boolean;
      modelIssue: string;
      freePlanConfirmed: boolean;
      freePlanExplicitlyDenied: boolean;
      dailyNeuronCap: number;
      officialDailyFreeNeurons: number;
      inputNeuronsPerMillion: number;
      outputNeuronsPerMillion: number;
      dailyRequestCap: number;
      rpm: number;
      tpm: number;
      maxInputTokens: number;
      maxOutputTokens: number;
      allowlist: string[];
    };
    groq: {
      enabled: boolean;
      keyConfigured: boolean;
      model: string;
      dailyRequestCap: number;
      rpm: number;
      tpm: number;
      maxInputTokens: number;
      maxOutputTokens: number;
      allowlist: string[];
    };
    userLimits: {
      devMonthlyLimit: number;
      perUserRpm: number;
    };
  };
  providers: {
    cloudflare: {
      health: ProviderHealthSummaryPayload;
      quota: ProviderQuotaSummaryPayload;
    };
    groq: {
      health: ProviderHealthSummaryPayload;
      quota: ProviderQuotaSummaryPayload;
    };
  };
  resetAtUtc: string;
  primaryProvider: 'cloudflare';
  secondaryProvider: 'groq';
  finalFallback: 'local';
  applicationLimits?: {
    monthlyUserLimit: number;
    monthlyUserRemaining: number;
    monthlyResetAt: string;
    globalDailyCap: number;
    globalDailyRemaining: number;
    globalDailyResetAt: string;
  };
}

export type ProviderAvailabilityKind =
  | 'manual_mode'
  | 'checking'
  | 'available'
  | 'configured_unverified'
  | 'internal_monthly_exhausted'
  | 'global_daily_exhausted'
  | 'provider_daily_exhausted'
  | 'cloudflare_temp_unavailable'
  | 'groq_temp_unavailable'
  | 'config_or_auth_error'
  | 'all_temp_unavailable';

export interface ResolvedProviderStatus {
  state: CanonicalProviderState;
  statusKind: ProviderAvailabilityKind;
  label: string;
  detail: string;
  canCallExternal: boolean;
  resolvedModel: string;
  activeProviderLabel: string;
  authorizedProviders: ('cloudflare' | 'groq')[];
  nextRefreshAtIso: string | null;
}

export interface RawManagedAiStatus {
  status: string;
  configuredModel: string;
  resolvedModel?: string;
  resolutionSource?: 'explicit_env' | 'auto_discovered' | 'none';
  discoveryVerified?: boolean;
  inferenceVerified?: boolean;
  isGroqManagedProvider?: boolean;
  modelsDiscoveredAt?: string | null;
  multiProvider?: MultiProviderStatusPayload;
}

function isUsableHealthState(state: ProviderHealthSummaryPayload['state']): boolean {
  return state === 'Available' || state === 'Configured but unverified';
}

function earliestFutureIso(isos: (string | null | undefined)[]): string | null {
  const nowMs = Date.now();
  let bestMs = Infinity;
  let bestIso: string | null = null;
  for (const iso of isos) {
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > nowMs && ms < bestMs) {
      bestMs = ms;
      bestIso = iso;
    }
  }
  return bestIso;
}

export function resolveProviderStatus(params: {
  isLive: boolean;
  managedAi: RawManagedAiStatus | null;
  /** @deprecated Ignored in multi-provider mode; preserved only for legacy single-provider callers. */
  sessionRateLimited?: boolean;
}): ResolvedProviderStatus {
  const { isLive, managedAi, sessionRateLimited = false } = params;

  if (!isLive) {
    return {
      state: 'Manual Mode',
      statusKind: 'manual_mode',
      label: 'Manual Mode',
      detail: 'Sign in to use AI refinement. Local refinement works immediately without an account.',
      canCallExternal: false,
      resolvedModel: '',
      activeProviderLabel: 'Local',
      authorizedProviders: [],
      nextRefreshAtIso: null,
    };
  }

  if (!managedAi) {
    return {
      state: 'Temporarily unavailable',
      statusKind: 'checking',
      label: 'Temporarily unavailable',
      detail: 'Checking configured provider status with the server.',
      canCallExternal: false,
      resolvedModel: '',
      activeProviderLabel: 'Local',
      authorizedProviders: [],
      nextRefreshAtIso: null,
    };
  }

  // Stage 2A.5.1 multi-provider path (Cloudflare primary -> Groq secondary -> Local)
  // Never permanently latches on transient single-provider rate limits.
  if (managedAi.multiProvider) {
    const mp = managedAi.multiProvider;
    const cfHealth = mp.providers.cloudflare.health;
    const groqHealth = mp.providers.groq.health;
    const fallbackEnabled = mp.summary.fallbackEnabled;
    const appLimits = mp.applicationLimits;

    // 1. Genuine internal monthly user allowance exhaustion — blocks BOTH providers
    if (
      (appLimits && appLimits.monthlyUserRemaining <= 0) ||
      cfHealth.state === 'Internal usage limit reached' ||
      groqHealth.state === 'Internal usage limit reached'
    ) {
      return {
        state: 'Limit reached',
        statusKind: 'internal_monthly_exhausted',
        label: 'AI-assisted refinements exhausted',
        detail: appLimits?.monthlyResetAt
          ? `Your monthly AI-assisted refinements allowance is exhausted until ${new Date(appLimits.monthlyResetAt).toUTCString()}. Local refinement remains available.`
          : 'Your monthly AI-assisted refinements allowance is exhausted. Local refinement remains available.',
        canCallExternal: false,
        resolvedModel: cfHealth.model || groqHealth.model || '',
        activeProviderLabel: 'Local',
        authorizedProviders: [],
        nextRefreshAtIso: null,
      };
    }

    // 2. Genuine application-wide daily limit exhaustion — blocks BOTH providers
    if (appLimits && appLimits.globalDailyRemaining <= 0) {
      return {
        state: 'Limit reached',
        statusKind: 'global_daily_exhausted',
        label: 'Global daily limit reached',
        detail: `The application daily free-tier request limit (${appLimits.globalDailyCap}/day) is exhausted until ${new Date(appLimits.globalDailyResetAt).toUTCString()}. Local refinement remains available.`,
        canCallExternal: false,
        resolvedModel: cfHealth.model || groqHealth.model || '',
        activeProviderLabel: 'Local',
        authorizedProviders: [],
        nextRefreshAtIso: null,
      };
    }

    const cfUsable = isUsableHealthState(cfHealth.state);
    const groqUsable = isUsableHealthState(groqHealth.state) && fallbackEnabled;

    const authorizedProviders: ('cloudflare' | 'groq')[] = [];
    if (cfUsable) authorizedProviders.push('cloudflare');
    if (groqUsable) authorizedProviders.push('groq');

    const cooldownRefreshIso = earliestFutureIso([
      cfHealth.cooldownUntilIso,
      groqHealth.cooldownUntilIso,
    ]);

    if (cfUsable) {
      const verified = cfHealth.state === 'Available';
      const groqTempNote =
        fallbackEnabled && groqHealth.state === 'Temporarily unavailable'
          ? ' Backup Groq is temporarily cooling down.'
          : '';
      return {
        state: verified ? 'Provider available' : 'Provider configured, availability unverified',
        statusKind:
          !groqUsable && fallbackEnabled && groqHealth.state === 'Temporarily unavailable'
            ? 'groq_temp_unavailable'
            : verified
              ? 'available'
              : 'configured_unverified',
        label: verified ? 'Provider available' : 'Provider configured, availability unverified',
        detail: groqUsable
          ? `Primary: Cloudflare Workers AI (${cfHealth.model}). Backup: Groq (${groqHealth.model || 'auto'}). Requires explicit consent.`
          : `Primary: Cloudflare Workers AI (${cfHealth.model}).${groqTempNote} Requires explicit consent.`,
        canCallExternal: true,
        resolvedModel: cfHealth.model,
        activeProviderLabel: `Cloudflare · ${cfHealth.model}`,
        authorizedProviders,
        nextRefreshAtIso: cooldownRefreshIso,
      };
    }

    // 3. Cloudflare temporarily unavailable/exhausted while Groq backup IS usable
    if (groqUsable) {
      const verified = groqHealth.state === 'Available';
      return {
        state: verified ? 'Provider available' : 'Provider configured, availability unverified',
        statusKind:
          cfHealth.state === 'Temporarily unavailable'
            ? 'cloudflare_temp_unavailable'
            : verified
              ? 'available'
              : 'configured_unverified',
        label: verified ? 'Provider available' : 'Provider configured, availability unverified',
        detail: `Using Groq (${groqHealth.model || 'auto'}) while Cloudflare is ${cfHealth.state.toLowerCase()}. Requires explicit consent.`,
        canCallExternal: true,
        resolvedModel: groqHealth.model,
        activeProviderLabel: groqHealth.model ? `Groq · ${groqHealth.model}` : 'Groq',
        authorizedProviders,
        nextRefreshAtIso: cooldownRefreshIso,
      };
    }

    // 4. Provider daily quota exhausted (both exhausted, or primary exhausted with no usable backup)
    if (
      cfHealth.state === 'Daily quota exhausted' &&
      (groqHealth.state === 'Daily quota exhausted' || groqHealth.state === 'Not configured' || groqHealth.state === 'Disabled' || !fallbackEnabled)
    ) {
      return {
        state: 'Limit reached',
        statusKind: 'provider_daily_exhausted',
        label: 'Provider daily quota exhausted',
        detail: 'Daily free-tier provider quota is exhausted. Local refinement remains available until the UTC reset.',
        canCallExternal: false,
        resolvedModel: cfHealth.model || groqHealth.model || '',
        activeProviderLabel: 'Local',
        authorizedProviders: [],
        nextRefreshAtIso: null,
      };
    }

    // 5. Configuration or authentication error
    if (
      cfHealth.state === 'Authentication error' ||
      groqHealth.state === 'Authentication error' ||
      ((cfHealth.state === 'Not configured' || cfHealth.state === 'Disabled') &&
        (groqHealth.state === 'Not configured' || groqHealth.state === 'Disabled' || !fallbackEnabled))
    ) {
      const isAuthErr =
        cfHealth.state === 'Authentication error' || groqHealth.state === 'Authentication error';
      return {
        state: isAuthErr ? 'Temporarily unavailable' : 'Provider not connected',
        statusKind: 'config_or_auth_error',
        label: isAuthErr ? 'Authentication error' : 'Provider not connected',
        detail: isAuthErr
          ? 'Provider credentials were rejected. Check your server configuration. Local refinement works immediately.'
          : 'No external AI provider is configured right now. Local refinement works immediately.',
        canCallExternal: false,
        resolvedModel: '',
        activeProviderLabel: 'Local',
        authorizedProviders: [],
        nextRefreshAtIso: isAuthErr ? cooldownRefreshIso : null,
      };
    }

    // 6. Temporary operational cooldown on active provider(s)
    return {
      state: 'Temporarily unavailable',
      statusKind:
        cfHealth.state === 'Temporarily unavailable' && groqHealth.state !== 'Temporarily unavailable'
          ? 'cloudflare_temp_unavailable'
          : groqHealth.state === 'Temporarily unavailable' && cfHealth.state !== 'Temporarily unavailable'
            ? 'groq_temp_unavailable'
            : 'all_temp_unavailable',
      label: 'Temporarily unavailable',
      detail: 'External AI providers are temporarily cooling down. Availability refreshes automatically after cooldown. Local refinement works immediately.',
      canCallExternal: false,
      resolvedModel: cfHealth.model || groqHealth.model || '',
      activeProviderLabel: 'Local',
      authorizedProviders: [],
      nextRefreshAtIso: cooldownRefreshIso,
    };
  }

  // Legacy single-provider Groq fallback path
  const activeModel = (managedAi.resolvedModel || managedAi.configuredModel || '').trim();

  if (managedAi.isGroqManagedProvider === false) {
    return {
      state: 'Provider not connected',
      statusKind: 'config_or_auth_error',
      label: 'Provider not connected',
      detail: 'Managed external provider is turned off in server configuration. Local refinement remains available.',
      canCallExternal: false,
      resolvedModel: '',
      activeProviderLabel: 'Local',
      authorizedProviders: [],
      nextRefreshAtIso: null,
    };
  }

  if (
    sessionRateLimited ||
    managedAi.status === 'daily_cap_reached' ||
    managedAi.status === 'monthly_quota_reached' ||
    managedAi.status === 'rate_limited'
  ) {
    return {
      state: 'Limit reached',
      statusKind:
        managedAi.status === 'monthly_quota_reached'
          ? 'internal_monthly_exhausted'
          : managedAi.status === 'daily_cap_reached'
            ? 'global_daily_exhausted'
            : 'groq_temp_unavailable',
      label: 'Limit reached',
      detail: 'Usage or rate limit reached. Requests stop automatically without retries or model switching.',
      canCallExternal: false,
      resolvedModel: activeModel,
      activeProviderLabel: 'Local',
      authorizedProviders: [],
      nextRefreshAtIso: null,
    };
  }

  switch (managedAi.status) {
    case 'ready':
      if (!activeModel) {
        return {
          state: 'Provider not connected',
          statusKind: 'config_or_auth_error',
          label: 'Provider not connected',
          detail: 'No eligible model is resolved for this provider.',
          canCallExternal: false,
          resolvedModel: '',
          activeProviderLabel: 'Local',
          authorizedProviders: [],
          nextRefreshAtIso: null,
        };
      }
      if (managedAi.inferenceVerified === true) {
        return {
          state: 'Provider available',
          statusKind: 'available',
          label: 'Provider available',
          detail: `Ready via Groq (${activeModel}). External calls only run with your explicit permission.`,
          canCallExternal: true,
          resolvedModel: activeModel,
          activeProviderLabel: `Groq · ${activeModel}`,
          authorizedProviders: ['groq'],
          nextRefreshAtIso: null,
        };
      }
      return {
        state: 'Provider configured, availability unverified',
        statusKind: 'configured_unverified',
        label: 'Provider configured, availability unverified',
        detail:
          managedAi.discoveryVerified === true || Boolean(managedAi.modelsDiscoveredAt)
            ? `Model ${activeModel} verified by discovery; live inference quota is only checked when you run an authorised request.`
            : `Configured with ${activeModel}. Live availability is only checked when you run an authorised request with consent.`,
        canCallExternal: true,
        resolvedModel: activeModel,
        activeProviderLabel: `Groq · ${activeModel}`,
        authorizedProviders: ['groq'],
        nextRefreshAtIso: null,
      };
    case 'not_configured':
      return {
        state: 'Provider not connected',
        statusKind: 'config_or_auth_error',
        label: 'Provider not connected',
        detail: 'No external AI provider is connected on the server. Local refinement remains available.',
        canCallExternal: false,
        resolvedModel: '',
        activeProviderLabel: 'Local',
        authorizedProviders: [],
        nextRefreshAtIso: null,
      };
    case 'needs_model_discovery':
      return {
        state: 'Provider configured, availability unverified',
        statusKind: 'configured_unverified',
        label: 'Provider configured, availability unverified',
        detail: 'Provider key is configured. An eligible model will be resolved automatically when you submit an authorised request.',
        canCallExternal: true,
        resolvedModel: '',
        activeProviderLabel: 'Groq',
        authorizedProviders: ['groq'],
        nextRefreshAtIso: null,
      };
    case 'invalid_primary_model':
      return {
        state: 'Temporarily unavailable',
        statusKind: 'config_or_auth_error',
        label: 'Temporarily unavailable',
        detail: 'Configured primary model is not eligible or unavailable. Local refinement remains available.',
        canCallExternal: false,
        resolvedModel: '',
        activeProviderLabel: 'Local',
        authorizedProviders: [],
        nextRefreshAtIso: null,
      };
    default:
      return {
        state: 'Temporarily unavailable',
        statusKind: 'all_temp_unavailable',
        label: 'Temporarily unavailable',
        detail: 'Provider status could not be confirmed. Local refinement remains available.',
        canCallExternal: false,
        resolvedModel: activeModel,
        activeProviderLabel: 'Local',
        authorizedProviders: [],
        nextRefreshAtIso: null,
      };
  }
}

export function getCompactProviderLabel(state?: CanonicalProviderState): string {
  switch (state) {
    case 'Provider available':
      return 'Available';
    case 'Provider configured, availability unverified':
      return 'Configured';
    case 'Limit reached':
      return 'Limit reached';
    case 'Temporarily unavailable':
      return 'Unavailable';
    case 'Provider not connected':
      return 'Not connected';
    case 'Manual Mode':
    default:
      return 'Manual Mode';
  }
}

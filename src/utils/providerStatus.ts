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
    hierarchy: ('cloudflare' | 'groq' | 'local')[];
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
}

export interface ResolvedProviderStatus {
  state: CanonicalProviderState;
  label: string;
  detail: string;
  canCallExternal: boolean;
  resolvedModel: string;
  activeProviderLabel: string;
  authorizedProviders: ('cloudflare' | 'groq')[];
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

export function resolveProviderStatus(params: {
  isLive: boolean;
  managedAi: RawManagedAiStatus | null;
  sessionRateLimited: boolean;
}): ResolvedProviderStatus {
  const { isLive, managedAi, sessionRateLimited } = params;

  if (!isLive) {
    return {
      state: 'Manual Mode',
      label: 'Manual Mode',
      detail: 'Sign in to use AI refinement. Local refinement works immediately without an account.',
      canCallExternal: false,
      resolvedModel: '',
      activeProviderLabel: 'Local',
      authorizedProviders: [],
    };
  }

  if (!managedAi) {
    return {
      state: 'Temporarily unavailable',
      label: 'Temporarily unavailable',
      detail: 'Checking configured provider status with the server.',
      canCallExternal: false,
      resolvedModel: '',
      activeProviderLabel: 'Local',
      authorizedProviders: [],
    };
  }

  // Stage 2A.5 multi-provider path (Cloudflare primary -> Groq secondary -> Local)
  if (managedAi.multiProvider) {
    const mp = managedAi.multiProvider;
    const cfHealth = mp.providers.cloudflare.health;
    const groqHealth = mp.providers.groq.health;
    const fallbackEnabled = mp.summary.fallbackEnabled;

    const cfUsable = isUsableHealthState(cfHealth.state);
    const groqUsable = isUsableHealthState(groqHealth.state) && fallbackEnabled;

    const authorizedProviders: ('cloudflare' | 'groq')[] = [];
    if (cfUsable) authorizedProviders.push('cloudflare');
    if (groqUsable) authorizedProviders.push('groq');

    if (
      sessionRateLimited ||
      cfHealth.state === 'Internal usage limit reached' ||
      groqHealth.state === 'Internal usage limit reached'
    ) {
      return {
        state: 'Limit reached',
        label: 'Limit reached',
        detail: 'Your usage limit has been reached. Local refinement remains available.',
        canCallExternal: false,
        resolvedModel: cfHealth.model || groqHealth.model || '',
        activeProviderLabel: 'Local',
        authorizedProviders: [],
      };
    }

    if (cfUsable) {
      const verified = cfHealth.state === 'Available';
      return {
        state: verified ? 'Provider available' : 'Provider configured, availability unverified',
        label: verified ? 'Provider available' : 'Provider configured, availability unverified',
        detail: groqUsable
          ? `Primary: Cloudflare Workers AI (${cfHealth.model}). Backup: Groq (${groqHealth.model || 'auto'}). Requires explicit consent.`
          : `Primary: Cloudflare Workers AI (${cfHealth.model}). Requires explicit consent.`,
        canCallExternal: true,
        resolvedModel: cfHealth.model,
        activeProviderLabel: `Cloudflare · ${cfHealth.model}`,
        authorizedProviders,
      };
    }

    if (groqUsable) {
      const verified = groqHealth.state === 'Available';
      return {
        state: verified ? 'Provider available' : 'Provider configured, availability unverified',
        label: verified ? 'Provider available' : 'Provider configured, availability unverified',
        detail: `Using Groq (${groqHealth.model || 'auto'}) while Cloudflare is ${cfHealth.state.toLowerCase()}. Requires explicit consent.`,
        canCallExternal: true,
        resolvedModel: groqHealth.model,
        activeProviderLabel: groqHealth.model ? `Groq · ${groqHealth.model}` : 'Groq',
        authorizedProviders,
      };
    }

    if (
      cfHealth.state === 'Daily quota exhausted' &&
      (groqHealth.state === 'Daily quota exhausted' || groqHealth.state === 'Not configured' || groqHealth.state === 'Disabled')
    ) {
      return {
        state: 'Limit reached',
        label: 'Limit reached',
        detail: 'Daily free-tier provider quota is exhausted. Local refinement remains available until the UTC reset.',
        canCallExternal: false,
        resolvedModel: cfHealth.model || groqHealth.model || '',
        activeProviderLabel: 'Local',
        authorizedProviders: [],
      };
    }

    if (
      (cfHealth.state === 'Not configured' || cfHealth.state === 'Disabled') &&
      (groqHealth.state === 'Not configured' || groqHealth.state === 'Disabled')
    ) {
      return {
        state: 'Provider not connected',
        label: 'Provider not connected',
        detail: 'No external AI provider is configured right now. Local refinement works immediately.',
        canCallExternal: false,
        resolvedModel: '',
        activeProviderLabel: 'Local',
        authorizedProviders: [],
      };
    }

    return {
      state: 'Temporarily unavailable',
      label: 'Temporarily unavailable',
      detail: 'External AI providers are temporarily unavailable. Local refinement works immediately.',
      canCallExternal: false,
      resolvedModel: cfHealth.model || groqHealth.model || '',
      activeProviderLabel: 'Local',
      authorizedProviders: [],
    };
  }

  // Legacy single-provider Groq fallback path
  const activeModel = (managedAi.resolvedModel || managedAi.configuredModel || '').trim();

  if (managedAi.isGroqManagedProvider === false) {
    return {
      state: 'Provider not connected',
      label: 'Provider not connected',
      detail: 'Managed external provider is turned off in server configuration. Local refinement remains available.',
      canCallExternal: false,
      resolvedModel: '',
      activeProviderLabel: 'Local',
      authorizedProviders: [],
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
      label: 'Limit reached',
      detail: 'Usage or rate limit reached. Requests stop automatically without retries or model switching.',
      canCallExternal: false,
      resolvedModel: activeModel,
      activeProviderLabel: 'Local',
      authorizedProviders: [],
    };
  }

  switch (managedAi.status) {
    case 'ready':
      if (!activeModel) {
        return {
          state: 'Provider not connected',
          label: 'Provider not connected',
          detail: 'No eligible model is resolved for this provider.',
          canCallExternal: false,
          resolvedModel: '',
          activeProviderLabel: 'Local',
          authorizedProviders: [],
        };
      }
      if (managedAi.inferenceVerified === true) {
        return {
          state: 'Provider available',
          label: 'Provider available',
          detail: `Ready via Groq (${activeModel}). External calls only run with your explicit permission.`,
          canCallExternal: true,
          resolvedModel: activeModel,
          activeProviderLabel: `Groq · ${activeModel}`,
          authorizedProviders: ['groq'],
        };
      }
      return {
        state: 'Provider configured, availability unverified',
        label: 'Provider configured, availability unverified',
        detail:
          managedAi.discoveryVerified === true || Boolean(managedAi.modelsDiscoveredAt)
            ? `Model ${activeModel} verified by discovery; live inference quota is only checked when you run an authorised request.`
            : `Configured with ${activeModel}. Live availability is only checked when you run an authorised request with consent.`,
        canCallExternal: true,
        resolvedModel: activeModel,
        activeProviderLabel: `Groq · ${activeModel}`,
        authorizedProviders: ['groq'],
      };
    case 'not_configured':
      return {
        state: 'Provider not connected',
        label: 'Provider not connected',
        detail: 'No external AI provider is connected on the server. Local refinement remains available.',
        canCallExternal: false,
        resolvedModel: '',
        activeProviderLabel: 'Local',
        authorizedProviders: [],
      };
    case 'needs_model_discovery':
      return {
        state: 'Provider configured, availability unverified',
        label: 'Provider configured, availability unverified',
        detail: 'Provider key is configured. An eligible model will be resolved automatically when you submit an authorised request.',
        canCallExternal: true,
        resolvedModel: '',
        activeProviderLabel: 'Groq',
        authorizedProviders: ['groq'],
      };
    case 'invalid_primary_model':
      return {
        state: 'Temporarily unavailable',
        label: 'Temporarily unavailable',
        detail: 'Configured primary model is not eligible or unavailable. Local refinement remains available.',
        canCallExternal: false,
        resolvedModel: '',
        activeProviderLabel: 'Local',
        authorizedProviders: [],
      };
    default:
      return {
        state: 'Temporarily unavailable',
        label: 'Temporarily unavailable',
        detail: 'Provider status could not be confirmed. Local refinement remains available.',
        canCallExternal: false,
        resolvedModel: activeModel,
        activeProviderLabel: 'Local',
        authorizedProviders: [],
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

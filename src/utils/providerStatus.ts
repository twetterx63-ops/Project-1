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

export interface ResolvedProviderStatus {
  state: CanonicalProviderState;
  label: string;
  detail: string;
  canCallExternal: boolean;
  resolvedModel: string;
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
    };
  }

  if (!managedAi) {
    return {
      state: 'Temporarily unavailable',
      label: 'Temporarily unavailable',
      detail: 'Checking configured provider status with the server.',
      canCallExternal: false,
      resolvedModel: '',
    };
  }

  const activeModel = (managedAi.resolvedModel || managedAi.configuredModel || '').trim();

  if (managedAi.isGroqManagedProvider === false) {
    return {
      state: 'Provider not connected',
      label: 'Provider not connected',
      detail: 'Managed external provider is turned off in server configuration. Local refinement remains available.',
      canCallExternal: false,
      resolvedModel: '',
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
        };
      }
      // Distinguish inference verification from configuration / model discovery
      if (managedAi.inferenceVerified === true) {
        return {
          state: 'Provider available',
          label: 'Provider available',
          detail: `Ready via Groq (${activeModel}). External calls only run with your explicit permission.`,
          canCallExternal: true,
          resolvedModel: activeModel,
        };
      }
      if (managedAi.discoveryVerified === true || Boolean(managedAi.modelsDiscoveredAt)) {
        return {
          state: 'Provider configured, availability unverified',
          label: 'Provider configured, availability unverified',
          detail: `Model ${activeModel} verified by discovery; live inference quota is only checked when you run an authorised request.`,
          canCallExternal: true,
          resolvedModel: activeModel,
        };
      }
      return {
        state: 'Provider configured, availability unverified',
        label: 'Provider configured, availability unverified',
        detail: `Configured with ${activeModel}. Live availability is only checked when you run an authorised request with consent.`,
        canCallExternal: true,
        resolvedModel: activeModel,
      };
    case 'not_configured':
      return {
        state: 'Provider not connected',
        label: 'Provider not connected',
        detail: 'No external AI provider is connected on the server. Local refinement remains available.',
        canCallExternal: false,
        resolvedModel: '',
      };
    case 'needs_model_discovery':
      return {
        state: 'Provider configured, availability unverified',
        label: 'Provider configured, availability unverified',
        detail: 'Provider key is configured. An eligible model will be resolved automatically when you submit an authorised request.',
        canCallExternal: true,
        resolvedModel: '',
      };
    case 'invalid_primary_model':
      return {
        state: 'Temporarily unavailable',
        label: 'Temporarily unavailable',
        detail: 'Configured primary model is not eligible or unavailable. Local refinement remains available.',
        canCallExternal: false,
        resolvedModel: '',
      };
    default:
      return {
        state: 'Temporarily unavailable',
        label: 'Temporarily unavailable',
        detail: 'Provider status could not be confirmed. Local refinement remains available.',
        canCallExternal: false,
        resolvedModel: activeModel,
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

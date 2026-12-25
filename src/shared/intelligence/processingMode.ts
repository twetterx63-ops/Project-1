// Pure shared processing preference & scope-bound consent decision logic.
// Zero React, Node, Firebase, or database dependencies.
// Reusable across the Project 1 web workspace and future browser extension.

export type ProcessingPreference = 'auto' | 'local_only' | 'ai_only';
export type ActiveProcessingPreference = 'auto' | 'local_only';

/**
 * Safely migrates legacy stored processing preference values.
 * - 'local_only' is preserved as an explicit privacy preference disabling external AI.
 * - Legacy 'ai_only' is migrated to 'auto' so customers are never trapped in a hidden mode.
 * - Missing or invalid values default to 'auto'.
 */
export function migrateLegacyProcessingPreference(
  raw: string | null | undefined
): { preference: ActiveProcessingPreference; migrated: boolean } {
  if (raw === 'local_only') {
    return { preference: 'local_only', migrated: false };
  }
  if (raw === 'auto') {
    return { preference: 'auto', migrated: false };
  }
  if (raw === 'ai_only') {
    return { preference: 'auto', migrated: true };
  }
  return {
    preference: 'auto',
    migrated: typeof raw === 'string' && raw.length > 0,
  };
}

export const EXTERNAL_REFINEMENT_SCOPE = 'prompt_refinement' as const;

export interface ConsentScopeKey {
  accountId: string;
  provider: string;
  model: string;
  dataScope: string;
  /** Explicit list of external providers covered by this consent grant (e.g. ['cloudflare', 'groq']). */
  authorizedProviders?: string[];
}

export interface ConsentGrant extends ConsentScopeKey {
  grantedAtIso: string;
}

export interface ProcessingPlanInput {
  preference: ProcessingPreference;
  externalAvailable: boolean;
  externalStateLabel: string;
  consentGrantedForScope: boolean;
}

export type ProcessingPlan =
  | {
      mode: 'ai';
      reason: string;
      autoFallbackToLocal: false;
    }
  | {
      mode: 'local';
      reason: string;
      autoFallbackToLocal: boolean;
    }
  | {
      mode: 'blocked';
      reason: string;
      blockReason: 'provider_unavailable' | 'consent_required';
    };

/**
 * Checks whether an existing explicit consent grant still matches the active
 * account, provider, model, and data-sharing scope.
 * Returns false on ANY mismatch so stale consent is never reused across scope changes.
 */
export function isConsentGrantValid(
  grant: ConsentGrant | null,
  currentScope: ConsentScopeKey | null
): boolean {
  if (!grant || !currentScope) return false;
  if (!grant.accountId || !currentScope.accountId) return false;
  if (!grant.provider || !currentScope.provider) return false;
  if (
    grant.accountId !== currentScope.accountId ||
    grant.provider !== currentScope.provider ||
    grant.model !== currentScope.model ||
    grant.dataScope !== currentScope.dataScope
  ) {
    return false;
  }

  // If the current scope lists specific external providers (e.g. ['cloudflare', 'groq']),
  // every required provider must have been explicitly authorized by the grant.
  if (currentScope.authorizedProviders && currentScope.authorizedProviders.length > 0) {
    const granted = grant.authorizedProviders ?? (grant.provider === 'groq' ? ['groq'] : []);
    return currentScope.authorizedProviders.every((p) => granted.includes(p));
  }

  return true;
}

/**
 * Checks whether a specific provider is authorized under a consent grant.
 * Legacy Groq-only grants NEVER authorize Cloudflare.
 */
export function isConsentGrantedForProvider(
  grant: ConsentGrant | null,
  accountId: string,
  provider: string
): boolean {
  if (!grant || !accountId || grant.accountId !== accountId) return false;
  if (grant.dataScope !== EXTERNAL_REFINEMENT_SCOPE) return false;
  if (Array.isArray(grant.authorizedProviders) && grant.authorizedProviders.length > 0) {
    return grant.authorizedProviders.includes(provider);
  }
  return grant.provider === provider;
}

/**
 * Resolves how a prompt submission should execute without silently violating
 * user preferences or transmitting prompts without explicit permission.
 *
 * - 'local_only': always local, never transmits externally.
 * - 'auto': uses authorised external AI when available AND consented; otherwise
 *   automatically produces a clearly labeled local refinement in the same submit.
 * - 'ai_only': never substitutes local refinement; blocks cleanly if unavailable
 *   or consent is missing.
 */
export function resolveProcessingPlan(input: ProcessingPlanInput): ProcessingPlan {
  const { preference, externalAvailable, externalStateLabel, consentGrantedForScope } = input;

  if (preference === 'local_only') {
    return {
      mode: 'local',
      reason: 'Local only preference selected — your prompt stays in your browser.',
      autoFallbackToLocal: false,
    };
  }

  if (preference === 'ai_only') {
    if (!externalAvailable) {
      return {
        mode: 'blocked',
        blockReason: 'provider_unavailable',
        reason: `AI only mode is active, but no external provider is available (${externalStateLabel}). No prompt was sent and no local substitute was applied.`,
      };
    }
    if (!consentGrantedForScope) {
      return {
        mode: 'blocked',
        blockReason: 'consent_required',
        reason: 'AI only mode requires your explicit permission to send prompts to the external AI refinement provider.',
      };
    }
    return {
      mode: 'ai',
      reason: 'External AI refinement authorised for the current provider and scope.',
      autoFallbackToLocal: false,
    };
  }

  // Default: 'auto'
  if (externalAvailable && consentGrantedForScope) {
    return {
      mode: 'ai',
      reason: 'External AI refinement is available and authorised.',
      autoFallbackToLocal: false,
    };
  }

  if (!externalAvailable) {
    return {
      mode: 'local',
      reason: `Refined locally because external AI is unavailable (${externalStateLabel}).`,
      autoFallbackToLocal: true,
    };
  }

  return {
    mode: 'local',
    reason: 'Refined locally because external AI processing permission is not enabled.',
    autoFallbackToLocal: true,
  };
}

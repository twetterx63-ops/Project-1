// Automatic cached provider availability & health manager for Stage 2A.5.
// Exposes the 8 canonical health states WITHOUT background AI generation
// and WITHOUT transmitting user prompts before consent.

import type { MultiProviderRegistryConfig } from './providerRegistry.ts';
import type { MultiProviderQuotaManager } from './quotaManager.ts';
import { getNextUtcDayResetIso } from './quotaManager.ts';
import type {
  ExternalManagedProviderId,
  ProviderErrorKind,
  ProviderHealthState,
} from './providerTypes.ts';

export interface ProviderHealthEntry {
  provider: ExternalManagedProviderId;
  state: ProviderHealthState;
  detail: string;
  model: string;
  cooldownUntilIso: string | null;
  lastErrorKind: ProviderErrorKind | null;
  lastErrorSummary: string | null;
  lastVerifiedAtIso: string | null;
  resetAtIso: string | null;
}

interface InternalRuntimeState {
  verifiedAtMs: number | null;
  cooldownUntilMs: number | null;
  lastErrorKind: ProviderErrorKind | null;
  lastErrorSummary: string | null;
  authError: boolean;
  consecutiveOutputFailures: number;
  lastOutputFailureAtMs: number | null;
}

const DEFAULT_COOLDOWN_MS = 60_000;
const OUTPUT_FAILURE_COOLDOWN_MS = 30_000;
const OUTPUT_FAILURE_THRESHOLD = 3;
const OUTPUT_FAILURE_WINDOW_MS = 5 * 60_000;
const AUTH_ERROR_COOLDOWN_MS = 10 * 60_000;
const VERIFIED_TTL_MS = 15 * 60_000;

export class MultiProviderHealthTracker {
  private readonly runtime = new Map<ExternalManagedProviderId, InternalRuntimeState>();

  private getOrCreate(provider: ExternalManagedProviderId): InternalRuntimeState {
    let entry = this.runtime.get(provider);
    if (!entry) {
      entry = {
        verifiedAtMs: null,
        cooldownUntilMs: null,
        lastErrorKind: null,
        lastErrorSummary: null,
        authError: false,
        consecutiveOutputFailures: 0,
        lastOutputFailureAtMs: null,
      };
      this.runtime.set(provider, entry);
    }
    return entry;
  }

  recordSuccess(provider: ExternalManagedProviderId, now: Date = new Date()): void {
    const entry = this.getOrCreate(provider);
    entry.verifiedAtMs = now.getTime();
    entry.cooldownUntilMs = null;
    entry.lastErrorKind = null;
    entry.lastErrorSummary = null;
    entry.authError = false;
    entry.consecutiveOutputFailures = 0;
    entry.lastOutputFailureAtMs = null;
  }

  recordFailure(
    provider: ExternalManagedProviderId,
    kind: ProviderErrorKind,
    summary: string,
    options?: { retryAfterSeconds?: number; now?: Date }
  ): void {
    const nowMs = (options?.now ?? new Date()).getTime();
    const entry = this.getOrCreate(provider);
    entry.lastErrorKind = kind;
    entry.lastErrorSummary = summary.slice(0, 220);

    if (kind === 'auth_error') {
      entry.authError = true;
      entry.cooldownUntilMs = nowMs + AUTH_ERROR_COOLDOWN_MS;
      return;
    }

    if (kind === 'rate_limited') {
      const waitMs = options?.retryAfterSeconds
        ? Math.min(3600, Math.max(5, options.retryAfterSeconds)) * 1000
        : DEFAULT_COOLDOWN_MS;
      entry.cooldownUntilMs = nowMs + waitMs;
      return;
    }

    // Track single malformed/truncated structured outputs separately from provider downtime.
    // A single bad JSON response MUST NOT put a healthy provider into cooldown.
    if (kind === 'invalid_output' || kind === 'output_truncated') {
      const withinWindow =
        entry.lastOutputFailureAtMs !== null &&
        nowMs - entry.lastOutputFailureAtMs <= OUTPUT_FAILURE_WINDOW_MS;
      entry.consecutiveOutputFailures = withinWindow ? entry.consecutiveOutputFailures + 1 : 1;
      entry.lastOutputFailureAtMs = nowMs;
      if (entry.consecutiveOutputFailures >= OUTPUT_FAILURE_THRESHOLD) {
        entry.cooldownUntilMs = nowMs + OUTPUT_FAILURE_COOLDOWN_MS;
        entry.consecutiveOutputFailures = 0;
      }
      return;
    }

    if (kind === 'timeout' || kind === 'network' || kind === 'upstream_5xx') {
      entry.cooldownUntilMs = nowMs + DEFAULT_COOLDOWN_MS;
    }
  }

  clearCooldown(provider: ExternalManagedProviderId): void {
    const entry = this.getOrCreate(provider);
    entry.cooldownUntilMs = null;
    entry.authError = false;
    entry.lastErrorKind = null;
    entry.lastErrorSummary = null;
    entry.consecutiveOutputFailures = 0;
    entry.lastOutputFailureAtMs = null;
  }

  /**
   * Computes one of the 8 canonical health states without issuing any network calls.
   */
  getProviderHealth(
    provider: ExternalManagedProviderId,
    cfg: MultiProviderRegistryConfig,
    quotaManager: MultiProviderQuotaManager,
    options?: { userMonthlyRemaining?: number; now?: Date }
  ): ProviderHealthEntry {
    const now = options?.now ?? new Date();
    const nowMs = now.getTime();
    const rt = this.getOrCreate(provider);
    const quota = quotaManager.getSnapshot(provider, now);

    // Clear expired cooldowns automatically
    if (rt.cooldownUntilMs && rt.cooldownUntilMs <= nowMs) {
      rt.cooldownUntilMs = null;
      if (rt.authError) {
        rt.authError = false;
      }
    }

    const base = {
      provider,
      cooldownUntilIso: rt.cooldownUntilMs ? new Date(rt.cooldownUntilMs).toISOString() : null,
      lastErrorKind: rt.lastErrorKind,
      lastErrorSummary: rt.lastErrorSummary,
      lastVerifiedAtIso: rt.verifiedAtMs ? new Date(rt.verifiedAtMs).toISOString() : null,
      resetAtIso: null as string | null,
    };

    if (provider === 'cloudflare') {
      const cf = cfg.cloudflare;
      if (!cf.enabled) {
        return {
          ...base,
          model: cf.model,
          state: 'Disabled',
          detail: 'Cloudflare Workers AI is disabled (CLOUDFLARE_ENABLED=false).',
        };
      }
      if (!cf.configured) {
        return {
          ...base,
          model: cf.model,
          state: 'Not configured',
          detail: 'Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID on the server to enable Cloudflare Workers AI.',
        };
      }
      if (!cf.accountIdValid) {
        return {
          ...base,
          model: cf.model,
          state: 'Authentication error',
          detail: 'CLOUDFLARE_ACCOUNT_ID format is invalid.',
        };
      }
      if (!cf.modelAllowed) {
        return {
          ...base,
          model: cf.model,
          state: 'Disabled',
          detail: cf.modelIssue || 'Configured Cloudflare model is not on the free-tier allowlist.',
        };
      }
      if (!cf.freePlanConfirmed) {
        return {
          ...base,
          model: cf.model,
          state: 'Disabled',
          detail: cf.freePlanExplicitlyDenied
            ? 'Cloudflare free-plan confirmation is explicitly set to false.'
            : 'Cloudflare Workers AI is blocked until CLOUDFLARE_FREE_PLAN_CONFIRMED is explicitly set to true.',
        };
      }
      if (quota.dailyExhausted || quota.unitsUsed >= cf.dailyNeuronCap || quota.requestsUsed >= cf.dailyRequestCap) {
        return {
          ...base,
          model: cf.model,
          state: 'Daily quota exhausted',
          detail: quota.dailyExhaustedReason || `Cloudflare daily free-tier cap (${cf.dailyNeuronCap} neurons) reached.`,
          resetAtIso: getNextUtcDayResetIso(now),
        };
      }
    } else {
      const groq = cfg.groq;
      if (!cfg.groqEnabled || !groq.isGroqManagedProvider) {
        return {
          ...base,
          model: groq.groqConfiguredModel,
          state: 'Disabled',
          detail: 'Groq fallback is disabled (GROQ_ENABLED=false).',
        };
      }
      if (!groq.groqConfigured) {
        return {
          ...base,
          model: groq.groqConfiguredModel,
          state: 'Not configured',
          detail: 'Set GROQ_API_KEY on the server to enable Groq.',
        };
      }
      if (quota.dailyExhausted || quota.requestsUsed >= groq.globalDailyRequestCap) {
        return {
          ...base,
          model: groq.groqConfiguredModel,
          state: 'Daily quota exhausted',
          detail: quota.dailyExhaustedReason || `Groq daily request cap (${groq.globalDailyRequestCap}/day) reached.`,
          resetAtIso: getNextUtcDayResetIso(now),
        };
      }
    }

    const activeModel = provider === 'cloudflare' ? cfg.cloudflare.model : cfg.groq.groqConfiguredModel;

    if (typeof options?.userMonthlyRemaining === 'number' && options.userMonthlyRemaining <= 0) {
      return {
        ...base,
        model: activeModel,
        state: 'Internal usage limit reached',
        detail: 'Your internal monthly AI refinement allowance has been reached.',
      };
    }

    if (rt.authError) {
      return {
        ...base,
        model: activeModel,
        state: 'Authentication error',
        detail: rt.lastErrorSummary || 'Provider rejected authentication credentials.',
      };
    }

    if (rt.cooldownUntilMs && rt.cooldownUntilMs > nowMs) {
      return {
        ...base,
        model: activeModel,
        state: 'Temporarily unavailable',
        detail: rt.lastErrorSummary || 'Provider is temporarily cooling down after a recent error.',
      };
    }

    if (rt.verifiedAtMs && nowMs - rt.verifiedAtMs <= VERIFIED_TTL_MS) {
      return {
        ...base,
        model: activeModel,
        state: 'Available',
        detail: 'Verified from a recent successful request.',
      };
    }

    return {
      ...base,
      model: activeModel,
      state: 'Configured but unverified',
      detail: 'Credentials are configured; availability is checked only on your next authorised request.',
    };
  }

  resetForTesting(): void {
    this.runtime.clear();
  }
}

export const defaultHealthTracker = new MultiProviderHealthTracker();

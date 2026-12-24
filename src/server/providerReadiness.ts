import {
  type DiscoveredManagedModel,
  type GroqRateLimitSnapshot,
  type ManagedAiConfig,
  GroqRateLimitError,
  discoverGroqModels,
  isGroqTextModelEligible,
} from './managedAi.ts';
import { ProviderRequestError } from './providers.ts';

export type ProviderResolutionSource = 'explicit_env' | 'auto_discovered' | 'none';

export type ReadinessStatus =
  | 'not_configured'
  | 'invalid_primary_model'
  | 'needs_model_discovery'
  | 'ready'
  | 'rate_limited'
  | 'daily_cap_reached'
  | 'monthly_quota_reached'
  | 'temporarily_unavailable';

export interface DiscoveryCacheEntry {
  models: DiscoveredManagedModel[];
  discoveredAt: string;
  expiresAt: string;
  totalReturned: number;
  rateLimit: GroqRateLimitSnapshot | null;
}

export interface DiscoveryErrorState {
  message: string;
  code: 'rate_limited' | 'invalid_key' | 'upstream' | 'network';
  occurredAt: string;
  retryAfterAt: string;
  rateLimit: GroqRateLimitSnapshot | null;
}

export interface ReadinessUsageInput {
  monthlyRemaining: number;
  dailyRemaining: number;
  providerRateLimitedUntil: string | null;
}

export interface ProviderReadinessSnapshot {
  status: ReadinessStatus;
  configured: boolean;
  isGroqManagedProvider: boolean;
  resolvedModel: string;
  resolutionSource: ProviderResolutionSource;
  discoveryVerified: boolean;
  inferenceVerified: boolean;
  discoveredModels: DiscoveredManagedModel[];
  modelsDiscoveredAt: string | null;
  cacheExpiresAt: string | null;
  cacheExpired: boolean;
  needsDiscoveryRefresh: boolean;
  cooldownActive: boolean;
  retryAfterAt: string | null;
  lastDiscoveryError: string | null;
  lastDiscoveryErrorCode: DiscoveryErrorState['code'] | null;
  lastInferenceError: string | null;
  lastInferenceVerifiedAt: string | null;
  primaryModelIssue: string;
  inFlight: boolean;
}

export interface DiscoverModelsResult {
  models: DiscoveredManagedModel[];
  discoveredAt: string;
  totalReturned: number;
  fromCache: boolean;
  cooldownSkipped: boolean;
  rateLimit: GroqRateLimitSnapshot | null;
  error: DiscoveryErrorState | null;
}

export interface ProviderReadinessOptions {
  fetchImpl?: typeof fetch;
  nowFn?: () => number;
  cacheTtlMs?: number;
  errorCooldownMs?: number;
  rateLimitFallbackCooldownMs?: number;
}

const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const DEFAULT_ERROR_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Central provider readiness & model resolution coordinator.
 *
 * Design guarantees:
 * - Respects a valid explicit GROQ_MODEL first (no discovery call needed to know it).
 * - If GROQ_MODEL is unset, only auto-selects from the intersection of the
 *   approved backend allowlist and verified GET /openai/v1/models output.
 * - Never selects an arbitrary, unverified, or non-text model.
 * - Uses single-flight deduplication so concurrent callers share one request.
 * - Applies conservative cache TTL and failure/429 retry cooldowns.
 * - Never executes automatically on startup, page render, or every prompt.
 * - Distinguishes model discovery verification from actual inference availability.
 * - Strictly zero automatic provider fallback or retry loops.
 */
export class ProviderReadinessService {
  private readonly fetchImpl: typeof fetch;
  private readonly nowFn: () => number;
  private readonly cacheTtlMs: number;
  private readonly errorCooldownMs: number;
  private readonly rateLimitFallbackCooldownMs: number;

  private groqCache: DiscoveryCacheEntry | null = null;
  private groqError: DiscoveryErrorState | null = null;
  private inFlightDiscovery: Promise<DiscoverModelsResult> | null = null;
  private inferenceVerified = false;
  private lastInferenceVerifiedAt: string | null = null;
  private lastInferenceError: string | null = null;

  constructor(options: ProviderReadinessOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.errorCooldownMs = options.errorCooldownMs ?? DEFAULT_ERROR_COOLDOWN_MS;
    this.rateLimitFallbackCooldownMs = options.rateLimitFallbackCooldownMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  }

  private isCacheFresh(): boolean {
    if (!this.groqCache) return false;
    return this.nowFn() < new Date(this.groqCache.expiresAt).getTime();
  }

  private isCooldownActive(): boolean {
    if (!this.groqError) return false;
    return this.nowFn() < new Date(this.groqError.retryAfterAt).getTime();
  }

  isDiscoveryCacheFresh(): boolean {
    return this.isCacheFresh();
  }

  /**
   * Determines whether expired or missing discovery metadata should be refreshed
   * on the next authorised inference call.
   * - Respects retry cooldowns so repeated failures/429s never hammer Groq.
   * - Respects explicit GROQ_MODEL: does NOT force discovery on cold start if
   *   never cached, but refreshes once an existing cache expires.
   * - When GROQ_MODEL is unset: refreshes if cache is missing or expired.
   */
  needsDiscoveryRefresh(cfg: ManagedAiConfig): boolean {
    if (!cfg.groqConfigured) return false;
    if (this.isCooldownActive()) return false;

    if (cfg.groqConfiguredModel) {
      const check = isGroqTextModelEligible(cfg.groqConfiguredModel, {
        allowlist: cfg.groqAllowlist,
        allowlistIsExplicit: cfg.allowlistIsExplicit,
        primaryModel: cfg.groqConfiguredModel,
      });
      if (!check.ok) return false;
      return Boolean(this.groqCache && !this.isCacheFresh());
    }

    return !this.groqCache || !this.isCacheFresh();
  }

  getCachedModels(): {
    models: DiscoveredManagedModel[];
    discoveredAt: string;
    expiresAt: string;
    fresh: boolean;
  } | null {
    if (!this.groqCache) return null;
    return {
      models: this.groqCache.models,
      discoveredAt: this.groqCache.discoveredAt,
      expiresAt: this.groqCache.expiresAt,
      fresh: this.isCacheFresh(),
    };
  }

  clear(): void {
    this.groqCache = null;
    this.groqError = null;
    this.inFlightDiscovery = null;
    this.inferenceVerified = false;
    this.lastInferenceVerifiedAt = null;
    this.lastInferenceError = null;
  }

  markInferenceSuccess(): void {
    this.inferenceVerified = true;
    this.lastInferenceVerifiedAt = new Date(this.nowFn()).toISOString();
    this.lastInferenceError = null;
  }

  markInferenceFailure(message: string): void {
    this.inferenceVerified = false;
    this.lastInferenceError = message;
  }

  /**
   * Resolves the single active Groq model strictly without calling the network.
   * Priority:
   * 1. Valid explicit GROQ_MODEL (verified against discovered list if cache exists).
   * 2. First allowlisted model present in verified discovery cache (ordered by cfg.groqAllowlist).
   * 3. Empty string ('') with source 'none'.
   */
  resolveModel(cfg: ManagedAiConfig): {
    resolvedModel: string;
    resolutionSource: ProviderResolutionSource;
    primaryModelIssue: string;
    discoveryVerified: boolean;
  } {
    const discovered = this.groqCache?.models ?? [];
    const hasDiscoveryCache = Boolean(this.groqCache);
    const cacheFresh = this.isCacheFresh();

    if (cfg.groqConfiguredModel) {
      const check = isGroqTextModelEligible(cfg.groqConfiguredModel, {
        allowlist: cfg.groqAllowlist,
        allowlistIsExplicit: cfg.allowlistIsExplicit,
        primaryModel: cfg.groqConfiguredModel,
      });
      if (!check.ok) {
        return {
          resolvedModel: '',
          resolutionSource: 'none',
          primaryModelIssue: check.reason || `Model "${cfg.groqConfiguredModel}" is not eligible.`,
          discoveryVerified: false,
        };
      }
      if (
        hasDiscoveryCache &&
        cacheFresh &&
        discovered.length > 0 &&
        !discovered.some((m) => m.id === cfg.groqConfiguredModel)
      ) {
        return {
          resolvedModel: '',
          resolutionSource: 'none',
          primaryModelIssue: `Configured GROQ_MODEL "${cfg.groqConfiguredModel}" was not returned by Groq model discovery.`,
          discoveryVerified: false,
        };
      }
      const verifiedInFreshList =
        hasDiscoveryCache && cacheFresh && discovered.some((m) => m.id === cfg.groqConfiguredModel);
      return {
        resolvedModel: cfg.groqConfiguredModel,
        resolutionSource: 'explicit_env',
        primaryModelIssue: '',
        discoveryVerified: verifiedInFreshList,
      };
    }

    // No explicit GROQ_MODEL: pick first eligible model strictly from allowlist ∩ discovery cache
    if (discovered.length > 0) {
      const discoveredIds = new Set(discovered.map((m) => m.id));
      for (const candidate of cfg.groqAllowlist) {
        if (!discoveredIds.has(candidate)) continue;
        const check = isGroqTextModelEligible(candidate, {
          allowlist: cfg.groqAllowlist,
          allowlistIsExplicit: cfg.allowlistIsExplicit,
        });
        if (check.ok) {
          return {
            resolvedModel: candidate,
            resolutionSource: 'auto_discovered',
            primaryModelIssue: '',
            // Expired caches stay honestly marked unverified until refreshed
            discoveryVerified: cacheFresh,
          };
        }
      }
    }

    return {
      resolvedModel: '',
      resolutionSource: 'none',
      primaryModelIssue: '',
      discoveryVerified: false,
    };
  }

  /**
   * Builds a unified readiness snapshot shared by Home, TopBar, Settings, and Prompt Intelligence.
   * Performs zero external network calls.
   */
  getReadinessSnapshot(cfg: ManagedAiConfig, usage: ReadinessUsageInput): ProviderReadinessSnapshot {
    const modelInfo = this.resolveModel(cfg);
    const now = this.nowFn();
    const isProviderRateLimited = Boolean(
      usage.providerRateLimitedUntil && new Date(usage.providerRateLimitedUntil).getTime() > now
    );
    const cooldownActive = this.isCooldownActive();

    let status: ReadinessStatus;
    if (!cfg.groqConfigured) {
      status = 'not_configured';
    } else if (cfg.groqConfiguredModel && modelInfo.primaryModelIssue) {
      status = 'invalid_primary_model';
    } else if (isProviderRateLimited) {
      status = 'rate_limited';
    } else if (usage.dailyRemaining <= 0) {
      status = 'daily_cap_reached';
    } else if (usage.monthlyRemaining <= 0) {
      status = 'monthly_quota_reached';
    } else if (!modelInfo.resolvedModel) {
      status =
        this.groqError && cooldownActive
          ? this.groqError.code === 'rate_limited'
            ? 'rate_limited'
            : 'temporarily_unavailable'
          : 'needs_model_discovery';
    } else {
      status = 'ready';
    }

    return {
      status,
      configured: cfg.groqConfigured,
      isGroqManagedProvider: cfg.isGroqManagedProvider,
      resolvedModel: modelInfo.resolvedModel,
      resolutionSource: modelInfo.resolutionSource,
      discoveryVerified: modelInfo.discoveryVerified,
      inferenceVerified: this.inferenceVerified,
      discoveredModels: this.groqCache?.models ?? [],
      modelsDiscoveredAt: this.groqCache?.discoveredAt ?? null,
      cacheExpiresAt: this.groqCache?.expiresAt ?? null,
      cacheExpired: Boolean(this.groqCache && !this.isCacheFresh()),
      needsDiscoveryRefresh: this.needsDiscoveryRefresh(cfg),
      cooldownActive,
      retryAfterAt: cooldownActive ? (this.groqError?.retryAfterAt ?? null) : null,
      lastDiscoveryError: this.groqError?.message ?? null,
      lastDiscoveryErrorCode: this.groqError?.code ?? null,
      lastInferenceError: this.lastInferenceError,
      lastInferenceVerifiedAt: this.lastInferenceVerifiedAt,
      primaryModelIssue: modelInfo.primaryModelIssue,
      inFlight: this.inFlightDiscovery !== null,
    };
  }

  /**
   * Ensures Groq models are discovered using cache TTL, single-flight coalescing,
   * and retry cooldowns. Never throws on cooldown skip; returns structured result.
   */
  async ensureModelsDiscovered(
    cfg: ManagedAiConfig,
    options: { force?: boolean; throwOnError?: boolean } = {}
  ): Promise<DiscoverModelsResult> {
    const force = Boolean(options.force);

    if (!cfg.groqConfigured) {
      const err: DiscoveryErrorState = {
        message: 'GROQ_API_KEY is not configured on the server.',
        code: 'invalid_key',
        occurredAt: new Date(this.nowFn()).toISOString(),
        retryAfterAt: new Date(this.nowFn()).toISOString(),
        rateLimit: null,
      };
      if (options.throwOnError) {
        throw new ProviderRequestError(err.message, { statusCode: 503, code: 'invalid_key' });
      }
      return {
        models: [],
        discoveredAt: '',
        totalReturned: 0,
        fromCache: false,
        cooldownSkipped: false,
        rateLimit: null,
        error: err,
      };
    }

    // Serve fresh cache unless explicit troubleshooting force refresh is requested
    if (!force && this.groqCache && this.isCacheFresh()) {
      return {
        models: this.groqCache.models,
        discoveredAt: this.groqCache.discoveredAt,
        totalReturned: this.groqCache.totalReturned,
        fromCache: true,
        cooldownSkipped: false,
        rateLimit: this.groqCache.rateLimit,
        error: null,
      };
    }

    // Respect retry cooldown after failure or 429 (never hammer Groq API)
    if (!force && this.groqError && this.isCooldownActive()) {
      return {
        models: this.groqCache?.models ?? [],
        discoveredAt: this.groqCache?.discoveredAt ?? '',
        totalReturned: this.groqCache?.totalReturned ?? 0,
        fromCache: Boolean(this.groqCache),
        cooldownSkipped: true,
        rateLimit: this.groqError.rateLimit,
        error: this.groqError,
      };
    }

    // Single-flight deduplication for concurrent discovery callers
    if (this.inFlightDiscovery) {
      return this.inFlightDiscovery;
    }

    const promise = (async (): Promise<DiscoverModelsResult> => {
      try {
        const res = await discoverGroqModels(cfg.groqApiKey, cfg.groqAllowlist, this.fetchImpl);
        const now = this.nowFn();
        const discoveredAt = new Date(now).toISOString();
        const expiresAt = new Date(now + this.cacheTtlMs).toISOString();
        this.groqCache = {
          models: res.models,
          discoveredAt,
          expiresAt,
          totalReturned: res.totalReturned,
          rateLimit: res.rateLimit,
        };
        this.groqError = null;
        return {
          models: res.models,
          discoveredAt,
          totalReturned: res.totalReturned,
          fromCache: false,
          cooldownSkipped: false,
          rateLimit: res.rateLimit,
          error: null,
        };
      } catch (err) {
        const now = this.nowFn();
        if (err instanceof GroqRateLimitError) {
          const retryMs =
            err.rateLimit.retryAfterSeconds && err.rateLimit.retryAfterSeconds > 0
              ? err.rateLimit.retryAfterSeconds * 1000
              : this.rateLimitFallbackCooldownMs;
          this.groqError = {
            message: err.message,
            code: 'rate_limited',
            occurredAt: new Date(now).toISOString(),
            retryAfterAt: new Date(now + retryMs).toISOString(),
            rateLimit: err.rateLimit,
          };
        } else if (err instanceof ProviderRequestError) {
          const code: DiscoveryErrorState['code'] = err.code === 'invalid_key' ? 'invalid_key' : 'upstream';
          this.groqError = {
            message: err.message,
            code,
            occurredAt: new Date(now).toISOString(),
            retryAfterAt: new Date(now + this.errorCooldownMs).toISOString(),
            rateLimit: null,
          };
        } else {
          this.groqError = {
            message: err instanceof Error ? err.message : 'Network error during model discovery.',
            code: 'network',
            occurredAt: new Date(now).toISOString(),
            retryAfterAt: new Date(now + this.errorCooldownMs).toISOString(),
            rateLimit: null,
          };
        }
        if (options.throwOnError) {
          throw err;
        }
        return {
          models: this.groqCache?.models ?? [],
          discoveredAt: this.groqCache?.discoveredAt ?? '',
          totalReturned: this.groqCache?.totalReturned ?? 0,
          fromCache: Boolean(this.groqCache),
          cooldownSkipped: false,
          rateLimit: this.groqError.rateLimit,
          error: this.groqError,
        };
      } finally {
        this.inFlightDiscovery = null;
      }
    })();

    this.inFlightDiscovery = promise;
    return promise;
  }
}

const singletonService = new ProviderReadinessService();

export function getProviderReadinessService(): ProviderReadinessService {
  return singletonService;
}

// Thin Groq adapter wrapper delegating to the existing verified src/server/managedAi.ts logic.
// Avoids duplicating Groq logic and keeps all existing Groq tests 100% intact.

import { sanitizeErrorMessage } from '../../crypto.ts';
import {
  GroqRateLimitError,
  estimateTokens,
  refineWithGroq,
  type ManagedAiConfig,
} from '../../managedAi.ts';
import { ProviderRequestError } from '../../providers.ts';
import {
  detectSafetyRefusalText,
  type ProviderCallRequest,
  type ProviderCallResponse,
} from '../providerTypes.ts';

export async function refineWithGroqAdapter(
  params: Omit<ProviderCallRequest, 'timeoutMs'> & {
    groqConfig: ManagedAiConfig;
  }
): Promise<ProviderCallResponse> {
  const startedAt = Date.now();
  const cfg = params.groqConfig;
  const model = (params.model || cfg.groqConfiguredModel || '').trim();

  if (!cfg.isGroqManagedProvider || !cfg.groqConfigured) {
    return {
      ok: false,
      provider: 'groq',
      model,
      errorKind: 'not_configured',
      statusCode: 503,
      message: 'Groq credentials are not configured.',
      durationMs: Date.now() - startedAt,
    };
  }

  if (!model) {
    return {
      ok: false,
      provider: 'groq',
      model: '',
      errorKind: 'not_configured',
      statusCode: 503,
      message: 'No eligible Groq model is configured or discovered yet.',
      durationMs: Date.now() - startedAt,
    };
  }

  if (params.signal?.aborted) {
    return {
      ok: false,
      provider: 'groq',
      model,
      errorKind: 'cancelled',
      statusCode: 499,
      message: 'Request cancelled by user.',
      durationMs: Date.now() - startedAt,
    };
  }

  const estInTokens = estimateTokens(params.systemInstruction) + estimateTokens(params.userInput);

  try {
    const res = await refineWithGroq({
      apiKey: cfg.groqApiKey,
      model,
      allowlist: cfg.groqAllowlist,
      allowlistIsExplicit: cfg.allowlistIsExplicit,
      primaryModel: cfg.groqConfiguredModel || undefined,
      systemInstruction: params.systemInstruction,
      userInput: params.userInput,
      maxOutputTokens: params.maxOutputTokens,
      fetchImpl: params.fetchImpl,
    });

    if (params.signal?.aborted) {
      return {
        ok: false,
        provider: 'groq',
        model: res.model,
        errorKind: 'cancelled',
        statusCode: 499,
        message: 'Request cancelled by user.',
        inputTokensHint: res.inputTokens ?? estInTokens,
        outputTokensHint: res.outputTokens,
        durationMs: Date.now() - startedAt,
      };
    }

    if (detectSafetyRefusalText(res.data.improvedPrompt)) {
      return {
        ok: false,
        provider: 'groq',
        model: res.model,
        errorKind: 'safety_refusal',
        statusCode: 400,
        message: 'The AI provider declined to process this request under its safety policy.',
        inputTokensHint: res.inputTokens ?? estInTokens,
        outputTokensHint: res.outputTokens,
        durationMs: Date.now() - startedAt,
      };
    }

    return {
      ok: true,
      provider: 'groq',
      model: res.model,
      data: res.data,
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
      inputTokensSource: res.inputTokens !== null ? 'provider_reported' : 'estimated',
      outputTokensSource: res.outputTokens !== null ? 'provider_reported' : 'estimated',
      rateLimit: res.rateLimit,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    if (params.signal?.aborted) {
      return {
        ok: false,
        provider: 'groq',
        model,
        errorKind: 'cancelled',
        statusCode: 499,
        message: 'Request cancelled by user.',
        inputTokensHint: estInTokens,
        durationMs: Date.now() - startedAt,
      };
    }

    if (err instanceof GroqRateLimitError) {
      const lower = err.message.toLowerCase();
      const isDaily = lower.includes('tokens per day') || lower.includes('requests per day') || lower.includes('daily');
      return {
        ok: false,
        provider: 'groq',
        model,
        errorKind: isDaily ? 'quota_exhausted' : 'rate_limited',
        statusCode: 429,
        isDailyExhaustion: isDaily,
        retryAfterSeconds: err.rateLimit?.retryAfterSeconds ?? 60,
        rateLimit: err.rateLimit,
        message: sanitizeErrorMessage(err.message, cfg.groqApiKey),
        durationMs: Date.now() - startedAt,
      };
    }

    if (err instanceof ProviderRequestError) {
      const msg = sanitizeErrorMessage(err.message, cfg.groqApiKey);
      const kind =
        err.code === 'invalid_key'
          ? 'auth_error'
          : err.code === 'rate_limited'
            ? 'rate_limited'
            : err.code === 'invalid_output'
              ? 'invalid_output'
              : err.statusCode === 504
                ? 'timeout'
                : err.statusCode === 400
                  ? 'invalid_request'
                  : err.statusCode >= 500
                    ? 'upstream_5xx'
                    : 'network';
      return {
        ok: false,
        provider: 'groq',
        model,
        errorKind: kind,
        statusCode: err.statusCode,
        message: msg,
        inputTokensHint: estInTokens,
        durationMs: Date.now() - startedAt,
      };
    }

    return {
      ok: false,
      provider: 'groq',
      model,
      errorKind: 'network',
      statusCode: 502,
      message: 'Could not reach Groq right now.',
      inputTokensHint: estInTokens,
      durationMs: Date.now() - startedAt,
    };
  }
}

// Modular Cloudflare Workers AI adapter (OpenAI-compatible REST endpoint).
// Zero extra SDK dependencies. Zero retries. Strict allowlist. Zero secret logging.
// Uses documented parameters for @cf/google/gemma-4-26b-a4b-it:
//   - POST https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/v1/chat/completions
//   - response_format: { type: 'json_object' }
//   - chat_template_kwargs: { enable_thinking: false } (disables unnecessary reasoning tokens)

import { sanitizeErrorMessage } from '../../crypto.ts';
import { estimateTokens } from '../../managedAi.ts';
import { PROMPT_REFINE_OUTPUT_SCHEMA } from '../../providers.ts';
import {
  isCloudflareModelAllowed,
  isValidCloudflareAccountId,
} from '../providerRegistry.ts';
import { estimateCloudflareNeurons } from '../quotaManager.ts';
import {
  detectSafetyRefusalText,
  type ProviderCallRequest,
  type ProviderCallResponse,
} from '../providerTypes.ts';

const CLOUDFLARE_DAILY_EXHAUSTION_CODE = 3036;

interface CloudflareErrorBody {
  errors?: { code?: number; message?: string }[];
  error?: { code?: number | string; message?: string; type?: string };
}

interface CloudflareChatResponse {
  model?: string;
  choices?: {
    finish_reason?: string | null;
    message?: {
      content?: string | null;
      refusal?: string | null;
    };
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    completion_tokens_details?: {
      reasoning_tokens?: number;
    };
  };
}

function extractCloudflareErrorInfo(rawText: string): {
  code: number | string | undefined;
  message: string;
  isDailyExhaustion: boolean;
} {
  let code: number | string | undefined;
  let message = '';
  try {
    const parsed = JSON.parse(rawText) as CloudflareErrorBody;
    const firstCfErr = parsed.errors?.[0];
    if (firstCfErr) {
      code = firstCfErr.code;
      message = String(firstCfErr.message || '');
    } else if (parsed.error) {
      code = parsed.error.code ?? parsed.error.type;
      message = String(parsed.error.message || '');
    }
  } catch {
    message = rawText.slice(0, 260);
  }

  const lower = message.toLowerCase();
  const isDailyExhaustion =
    code === CLOUDFLARE_DAILY_EXHAUSTION_CODE ||
    String(code) === String(CLOUDFLARE_DAILY_EXHAUSTION_CODE) ||
    lower.includes('daily free allocation') ||
    lower.includes('10,000 neurons') ||
    lower.includes('10000 neurons') ||
    (lower.includes('neurons') && lower.includes('daily'));

  return { code, message, isDailyExhaustion };
}

function parseJsonObjectFromModelText(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Empty model response.');
  // Strip optional markdown JSON fences if the model wraps output
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(unfenced);
}

export async function refineWithCloudflare(params: ProviderCallRequest & {
  apiToken: string;
  accountId: string;
  freeOnly: boolean;
  freePlanConfirmed: boolean;
}): Promise<ProviderCallResponse> {
  const startedAt = Date.now();
  const { apiToken, accountId, model, freeOnly, freePlanConfirmed } = params;
  const fetchImpl = params.fetchImpl ?? fetch;

  if (!apiToken || !accountId) {
    return {
      ok: false,
      provider: 'cloudflare',
      model,
      errorKind: 'not_configured',
      statusCode: 503,
      message: 'Cloudflare Workers AI credentials are not configured.',
      durationMs: Date.now() - startedAt,
    };
  }

  if (freePlanConfirmed !== true) {
    return {
      ok: false,
      provider: 'cloudflare',
      model,
      errorKind: 'disabled',
      statusCode: 403,
      message: 'Cloudflare Workers AI is blocked until CLOUDFLARE_FREE_PLAN_CONFIRMED is explicitly set to true.',
      durationMs: Date.now() - startedAt,
    };
  }

  if (!isValidCloudflareAccountId(accountId)) {
    return {
      ok: false,
      provider: 'cloudflare',
      model,
      errorKind: 'auth_error',
      statusCode: 400,
      message: 'Cloudflare account ID format is invalid.',
      durationMs: Date.now() - startedAt,
    };
  }

  const modelAllowed = isCloudflareModelAllowed(model, freeOnly);
  if (!modelAllowed.ok) {
    return {
      ok: false,
      provider: 'cloudflare',
      model,
      errorKind: 'disabled',
      statusCode: 400,
      message: modelAllowed.reason,
      durationMs: Date.now() - startedAt,
    };
  }

  if (params.signal?.aborted) {
    return {
      ok: false,
      provider: 'cloudflare',
      model,
      errorKind: 'cancelled',
      statusCode: 499,
      message: 'Request cancelled by user.',
      durationMs: Date.now() - startedAt,
    };
  }

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`;

  const timeoutController = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, params.timeoutMs);

  const onExternalAbort = () => timeoutController.abort();
  params.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const estInTokens = estimateTokens(params.systemInstruction) + estimateTokens(params.userInput);

  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: timeoutController.signal,
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        stream: false,
        max_tokens: params.maxOutputTokens,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          {
            role: 'system',
            content: `${params.systemInstruction}\nReturn strictly valid JSON matching the required keys (improvedPrompt, explanation, keyChanges, targetedAspects). Preserve Unicode scripts such as Tamil verbatim.`,
          },
          {
            role: 'user',
            content: params.userInput,
          },
        ],
      }),
    });

    if (!res.ok) {
      const rawErr = await res.text().catch(() => '');
      const parsedErr = extractCloudflareErrorInfo(rawErr);
      const safeDetail = sanitizeErrorMessage(parsedErr.message || `HTTP ${res.status}`, apiToken)
        .replaceAll(accountId, '[REDACTED]');

      if (parsedErr.isDailyExhaustion) {
        return {
          ok: false,
          provider: 'cloudflare',
          model,
          errorKind: 'quota_exhausted',
          statusCode: 429,
          isDailyExhaustion: true,
          errorCode: parsedErr.code ?? CLOUDFLARE_DAILY_EXHAUSTION_CODE,
          message: 'Cloudflare Workers AI daily free allocation (10,000 neurons) is exhausted.',
          durationMs: Date.now() - startedAt,
        };
      }

      if (res.status === 429) {
        const retryHeader = res.headers.get('retry-after');
        const retryAfterSeconds = retryHeader ? Math.max(1, Math.min(3600, Number(retryHeader) || 60)) : 60;
        return {
          ok: false,
          provider: 'cloudflare',
          model,
          errorKind: 'rate_limited',
          statusCode: 429,
          retryAfterSeconds,
          errorCode: parsedErr.code,
          message: `Cloudflare Workers AI rate limit reached. ${safeDetail}`.trim(),
          durationMs: Date.now() - startedAt,
        };
      }

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          provider: 'cloudflare',
          model,
          errorKind: 'auth_error',
          statusCode: res.status,
          errorCode: parsedErr.code,
          message: 'Cloudflare Workers AI rejected the configured credentials.',
          durationMs: Date.now() - startedAt,
        };
      }

      if (res.status === 400 || res.status === 422) {
        return {
          ok: false,
          provider: 'cloudflare',
          model,
          errorKind: 'invalid_request',
          statusCode: res.status,
          errorCode: parsedErr.code,
          message: `Cloudflare rejected the request format: ${safeDetail}`,
          durationMs: Date.now() - startedAt,
        };
      }

      return {
        ok: false,
        provider: 'cloudflare',
        model,
        errorKind: res.status >= 500 ? 'upstream_5xx' : 'network',
        statusCode: res.status,
        errorCode: parsedErr.code,
        message: `Cloudflare Workers AI returned HTTP ${res.status}.`,
        durationMs: Date.now() - startedAt,
      };
    }

    let body: CloudflareChatResponse;
    try {
      body = (await res.json()) as CloudflareChatResponse;
    } catch {
      return {
        ok: false,
        provider: 'cloudflare',
        model,
        errorKind: 'invalid_output',
        statusCode: 502,
        message: 'Cloudflare Workers AI returned an unreadable JSON payload.',
        inputTokensHint: estInTokens,
        durationMs: Date.now() - startedAt,
      };
    }

    const choice = body.choices?.[0];
    const finishReason =
      typeof choice?.finish_reason === 'string' && choice.finish_reason.trim().length > 0
        ? choice.finish_reason.trim()
        : null;
    const reportedIn =
      typeof body.usage?.prompt_tokens === 'number' && Number.isFinite(body.usage.prompt_tokens)
        ? body.usage.prompt_tokens
        : null;
    const reportedOut =
      typeof body.usage?.completion_tokens === 'number' && Number.isFinite(body.usage.completion_tokens)
        ? body.usage.completion_tokens
        : null;
    const reasoningTokens =
      typeof body.usage?.completion_tokens_details?.reasoning_tokens === 'number'
        ? body.usage.completion_tokens_details.reasoning_tokens
        : null;

    // Detect safety refusals BEFORE schema validation — MUST NOT fall back on refusals!
    if (
      choice?.finish_reason === 'content_filter' ||
      (typeof choice?.message?.refusal === 'string' && choice.message.refusal.trim().length > 0)
    ) {
      return {
        ok: false,
        provider: 'cloudflare',
        model: body.model || model,
        errorKind: 'safety_refusal',
        statusCode: 400,
        message: 'The AI provider declined to process this request under its safety policy.',
        inputTokensHint: reportedIn ?? estInTokens,
        outputTokensHint: reportedOut,
        durationMs: Date.now() - startedAt,
      };
    }

    const rawContent = typeof choice?.message?.content === 'string' ? choice.message.content : '';
    if (detectSafetyRefusalText(rawContent)) {
      return {
        ok: false,
        provider: 'cloudflare',
        model: body.model || model,
        errorKind: 'safety_refusal',
        statusCode: 400,
        message: 'The AI provider declined to process this request under its safety policy.',
        inputTokensHint: reportedIn ?? estInTokens,
        outputTokensHint: reportedOut,
        durationMs: Date.now() - startedAt,
      };
    }

    // Detect completion truncation explicitly BEFORE JSON parsing
    if (finishReason === 'length') {
      return {
        ok: false,
        provider: 'cloudflare',
        model: body.model || model,
        errorKind: 'output_truncated',
        errorCode: 'finish_reason_length',
        finishReason,
        statusCode: 502,
        message: 'Cloudflare Workers AI truncated the structured JSON response at the output token limit.',
        inputTokensHint: reportedIn ?? estInTokens,
        outputTokensHint: reportedOut,
        durationMs: Date.now() - startedAt,
      };
    }

    let parsedJson: unknown;
    try {
      parsedJson = parseJsonObjectFromModelText(rawContent);
    } catch {
      return {
        ok: false,
        provider: 'cloudflare',
        model: body.model || model,
        errorKind: 'invalid_output',
        errorCode: 'malformed_json',
        finishReason,
        statusCode: 502,
        message: 'Cloudflare Workers AI returned malformed structured output.',
        inputTokensHint: reportedIn ?? estInTokens,
        outputTokensHint: reportedOut,
        durationMs: Date.now() - startedAt,
      };
    }

    const validated = PROMPT_REFINE_OUTPUT_SCHEMA.safeParse(parsedJson);
    if (!validated.success) {
      return {
        ok: false,
        provider: 'cloudflare',
        model: body.model || model,
        errorKind: 'invalid_output',
        errorCode: 'schema_validation_failed',
        finishReason,
        statusCode: 502,
        message: 'Cloudflare Workers AI response did not match the required refinement schema.',
        inputTokensHint: reportedIn ?? estInTokens,
        outputTokensHint: reportedOut,
        durationMs: Date.now() - startedAt,
      };
    }

    const effectiveIn = reportedIn ?? estInTokens;
    const effectiveOut = reportedOut ?? estimateTokens(validated.data.improvedPrompt);
    const estNeurons = estimateCloudflareNeurons({
      inputTokens: effectiveIn,
      outputTokens: effectiveOut,
      reasoningTokens: reasoningTokens ?? 0,
    });

    return {
      ok: true,
      provider: 'cloudflare',
      model: body.model || model,
      data: validated.data,
      inputTokens: reportedIn,
      outputTokens: reportedOut,
      inputTokensSource: reportedIn !== null ? 'provider_reported' : 'estimated',
      outputTokensSource: reportedOut !== null ? 'provider_reported' : 'estimated',
      reasoningTokens,
      finishReason,
      httpStatus: res.status,
      estimatedNeurons: estNeurons,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    if (params.signal?.aborted) {
      return {
        ok: false,
        provider: 'cloudflare',
        model,
        errorKind: 'cancelled',
        statusCode: 499,
        message: 'Request cancelled by user.',
        inputTokensHint: estInTokens,
        durationMs: Date.now() - startedAt,
      };
    }
    if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
      return {
        ok: false,
        provider: 'cloudflare',
        model,
        errorKind: 'timeout',
        statusCode: 504,
        message: 'Cloudflare Workers AI request timed out.',
        inputTokensHint: estInTokens,
        durationMs: Date.now() - startedAt,
      };
    }
    return {
      ok: false,
      provider: 'cloudflare',
      model,
      errorKind: 'network',
      statusCode: 502,
      message: 'Could not reach Cloudflare Workers AI.',
      inputTokensHint: estInTokens,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onExternalAbort);
  }
}

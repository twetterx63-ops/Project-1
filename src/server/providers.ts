import { z } from 'zod';
import { GoogleGenAI } from '@google/genai';
import type { ProviderKey } from './policyRules.ts';
import { sanitizeErrorMessage } from './crypto.ts';
import { defaultKnowledgeLoader } from '../intelligence-knowledge/loader.ts';
import type { RefinementDepthId, TaskCategoryId } from '../intelligence-knowledge/schemas.ts';
import { analyzePromptIntent } from '../shared/intelligence/intentAnalyzer.ts';
import type { TargetAiProfileId } from '../shared/intelligence/types.ts';

export const PROVIDER_TIMEOUT_MS = 25_000;

export interface VerifiedModelInfo {
  id: string;
  displayName: string;
  provider: ProviderKey;
  source: 'provider_api';
  capabilities: string[];
}

export interface ProviderTestResult {
  ok: boolean;
  status: 'verified' | 'error';
  models: VerifiedModelInfo[];
  errorMessage: string;
  errorCode?: 'invalid_key' | 'rate_limited' | 'model_unavailable' | 'network' | 'upstream';
}

export interface ProviderStructuredResult<T> {
  data: T;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface StructuredJsonParams<T> {
  apiKey: string;
  model: string;
  systemInstruction: string;
  userInput: string;
  schema: z.ZodType<T>;
  jsonSchema: Record<string, unknown>;
  label: string;
  maxOutputTokens?: number;
  fetchImpl?: typeof fetch;
}

export interface LLMProviderAdapter {
  readonly provider: ProviderKey;
  testConnection(apiKey: string, fetchImpl?: typeof fetch): Promise<ProviderTestResult>;
  listModels(apiKey: string, fetchImpl?: typeof fetch): Promise<VerifiedModelInfo[]>;
  generateStructuredJson<T>(params: StructuredJsonParams<T>): Promise<ProviderStructuredResult<T>>;
}

export type ProviderRequestErrorCode =
  | 'invalid_key'
  | 'rate_limited'
  | 'model_unavailable'
  | 'invalid_output'
  | 'output_truncated'
  | 'network'
  | 'upstream';

export class ProviderRequestError extends Error {
  readonly statusCode: 400 | 401 | 429 | 502 | 503 | 504;
  readonly code: ProviderRequestErrorCode;
  readonly providerErrorCode?: string | null;
  readonly finishReason?: string | null;
  readonly inputTokensHint?: number | null;
  readonly outputTokensHint?: number | null;
  readonly reasoningTokens?: number | null;

  constructor(
    message: string,
    options: {
      statusCode: 400 | 401 | 429 | 502 | 503 | 504;
      code: ProviderRequestErrorCode;
      providerErrorCode?: string | null;
      finishReason?: string | null;
      inputTokensHint?: number | null;
      outputTokensHint?: number | null;
      reasoningTokens?: number | null;
    }
  ) {
    super(message);
    this.name = 'ProviderRequestError';
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.providerErrorCode = options.providerErrorCode;
    this.finishReason = options.finishReason;
    this.inputTokensHint = options.inputTokensHint;
    this.outputTokensHint = options.outputTokensHint;
    this.reasoningTokens = options.reasoningTokens;
  }
}

export const PROMPT_REFINE_OUTPUT_SCHEMA = z.object({
  improvedPrompt: z.string().min(1).max(8000),
  explanation: z.string().min(1).max(800),
  keyChanges: z.array(z.string().min(1).max(240)).min(1).max(8),
  targetedAspects: z.array(z.string().min(1).max(80)).max(8),
});

export type PromptRefineOutput = z.infer<typeof PROMPT_REFINE_OUTPUT_SCHEMA>;

export const PROMPT_REFINE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    improvedPrompt: {
      type: 'string',
      description: 'Natural, clearer, rewritten prompt ready for the target LLM without unnecessary filler.',
    },
    explanation: {
      type: 'string',
      description: 'Concise 1-2 sentence explanation of why the meaningful changes help. Do not guarantee model results.',
    },
    keyChanges: {
      type: 'array',
      items: { type: 'string' },
      description: 'Specific improvements made (up to 8 concise items).',
    },
    targetedAspects: {
      type: 'array',
      items: { type: 'string' },
      description: 'Which prompt quality aspects were strengthened (e.g., Objective clarity, Audience, Constraints, Output format).',
    },
  },
  required: ['improvedPrompt', 'explanation', 'keyChanges', 'targetedAspects'],
};

/**
 * Filter OpenAI models returned by /v1/models strictly to usable text/chat/reasoning families.
 * Excludes embeddings, moderation, audio, image, whisper, tts, realtime, and legacy completion models.
 */
export function filterOpenAiTextModels(rawModels: { id?: string; owned_by?: string }[]): VerifiedModelInfo[] {
  const excludedPattern =
    /(embed|whisper|tts|dall-e|moderation|audio|realtime|transcribe|sora|image|search|babbage|davinci|curie|ada|codex-mini|instruct-0|omni-mod)/i;
  const includedPattern = /^(gpt-|o[134](-|$)|chatgpt-)/i;

  const seen = new Set<string>();
  const results: VerifiedModelInfo[] = [];
  for (const m of rawModels) {
    const id = String(m.id ?? '').trim();
    if (!id || seen.has(id)) continue;
    if (!includedPattern.test(id) || excludedPattern.test(id)) continue;
    seen.add(id);
    results.push({
      id,
      displayName: id,
      provider: 'openai',
      source: 'provider_api',
      capabilities: ['text_generation'],
    });
  }
  return results.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Filter Anthropic models returned by /v1/models strictly to Claude text-generation models.
 */
export function filterAnthropicTextModels(
  rawModels: { id?: string; display_name?: string; type?: string }[]
): VerifiedModelInfo[] {
  const seen = new Set<string>();
  const results: VerifiedModelInfo[] = [];
  for (const m of rawModels) {
    const id = String(m.id ?? '').trim();
    if (!id || seen.has(id)) continue;
    if (m.type && m.type !== 'model') continue;
    if (!/^claude-/i.test(id)) continue;
    seen.add(id);
    results.push({
      id,
      displayName: String(m.display_name ?? id).trim() || id,
      provider: 'anthropic',
      source: 'provider_api',
      capabilities: ['text_generation'],
    });
  }
  return results.sort((a, b) => b.id.localeCompare(a.id));
}

/**
 * Filter Gemini models returned by /v1beta/models strictly to models supporting generateContent
 * and excluding embedding/imagen/aqa/tts/vision-only legacy entries.
 */
export function filterGeminiTextModels(
  rawModels: {
    name?: string;
    displayName?: string;
    supportedGenerationMethods?: string[];
  }[]
): VerifiedModelInfo[] {
  const excludedPattern = /(embedding|imagen|veo|aqa|tts|whisper|robotics|computer-use|learnlm-1)/i;
  const seen = new Set<string>();
  const results: VerifiedModelInfo[] = [];
  for (const m of rawModels) {
    const rawName = String(m.name ?? '').trim();
    const id = rawName.replace(/^models\//, '');
    if (!id || seen.has(id)) continue;
    const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
    if (!methods.includes('generateContent')) continue;
    if (excludedPattern.test(id)) continue;
    seen.add(id);
    results.push({
      id,
      displayName: String(m.displayName ?? id).trim() || id,
      provider: 'gemini',
      source: 'provider_api',
      capabilities: ['generateContent'],
    });
  }
  return results.sort((a, b) => b.id.localeCompare(a.id));
}

function classifyHttpStatus(
  status: number,
  bodyText: string,
  apiKey: string,
  providerLabel: string
): ProviderRequestError {
  const safeDetail = sanitizeErrorMessage(bodyText, apiKey);
  if (status === 401 || status === 403) {
    return new ProviderRequestError(
      `${providerLabel} rejected the API key (${status}). Check that it is an active API key with billing enabled.`,
      { statusCode: 401, code: 'invalid_key' }
    );
  }
  if (status === 404) {
    return new ProviderRequestError(
      `The selected ${providerLabel} model is unavailable or not accessible with this API key.`,
      { statusCode: 400, code: 'model_unavailable' }
    );
  }
  if (status === 429) {
    return new ProviderRequestError(
      `${providerLabel} rate limit or quota exceeded (429). Check your API quota and retry shortly.`,
      { statusCode: 429, code: 'rate_limited' }
    );
  }
  if (status === 503 || status === 502 || status === 504) {
    return new ProviderRequestError(
      `${providerLabel} is temporarily unavailable (${status}). ${safeDetail}`,
      { statusCode: status as 502 | 503 | 504, code: 'upstream' }
    );
  }
  return new ProviderRequestError(`${providerLabel} request failed (${status}). ${safeDetail}`, {
    statusCode: 502,
    code: 'upstream',
  });
}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function validateStructuredPayload<T>(raw: string, schema: z.ZodType<T>, label: string): T {
  const cleaned = extractJsonText(raw);
  if (!cleaned) {
    throw new ProviderRequestError(`${label} returned an empty response.`, {
      statusCode: 502,
      code: 'invalid_output',
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new ProviderRequestError(`${label} returned malformed JSON.`, {
      statusCode: 502,
      code: 'invalid_output',
    });
  }
  const res = schema.safeParse(parsed);
  if (!res.success) {
    throw new ProviderRequestError(`${label} returned an unexpected output structure.`, {
      statusCode: 502,
      code: 'invalid_output',
    });
  }
  return res.data;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = PROVIDER_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function withProviderRetry<T>(
  operation: () => Promise<T>,
  options: { maxRetries?: number; baseDelayMs?: number } = {}
): Promise<T> {
  const maxRetries = options.maxRetries ?? 1;
  const baseDelayMs = options.baseDelayMs ?? 400;
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await operation();
    } catch (err) {
      const isTransient =
        err instanceof ProviderRequestError
          ? err.statusCode === 502 || err.statusCode === 503 || err.statusCode === 504
          : err instanceof Error &&
            (err.name === 'AbortError' ||
              err.name === 'TimeoutError' ||
              /ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(err.message));

      if (isTransient && attempt <= maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
        continue;
      }
      throw err;
    }
  }
}

// =========================================================================
// OPENAI ADAPTER (BYOK REST — no extra SDK dependency)
// =========================================================================

export const openAiAdapter: LLMProviderAdapter = {
  provider: 'openai',

  async listModels(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<VerifiedModelInfo[]> {
    const res = await fetchWithTimeout(
      'https://api.openai.com/v1/models',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
      },
      fetchImpl
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw classifyHttpStatus(res.status, text, apiKey, 'OpenAI');
    }
    const json = (await res.json()) as { data?: { id?: string; owned_by?: string }[] };
    return filterOpenAiTextModels(Array.isArray(json.data) ? json.data : []);
  },

  async testConnection(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<ProviderTestResult> {
    try {
      const models = await this.listModels(apiKey, fetchImpl);
      if (models.length === 0) {
        return {
          ok: false,
          status: 'error',
          models: [],
          errorMessage: 'Connected to OpenAI, but no usable text-generation models are accessible with this key.',
          errorCode: 'model_unavailable',
        };
      }
      return { ok: true, status: 'verified', models, errorMessage: '' };
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Connection failed.', apiKey);
      const code =
        err instanceof ProviderRequestError
          ? err.code === 'invalid_output' || err.code === 'output_truncated'
            ? 'upstream'
            : err.code
          : 'network';
      return { ok: false, status: 'error', models: [], errorMessage: msg, errorCode: code };
    }
  },

  async generateStructuredJson<T>({
    apiKey,
    model,
    systemInstruction,
    userInput,
    schema,
    label,
    fetchImpl = fetch,
  }: StructuredJsonParams<T>): Promise<ProviderStructuredResult<T>> {
    const responseJson = await withProviderRetry(async () => {
      const res = await fetchWithTimeout(
        'https://api.openai.com/v1/chat/completions',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: `${systemInstruction}\nReturn strictly valid JSON only.` },
              { role: 'user', content: userInput },
            ],
            response_format: { type: 'json_object' },
          }),
        },
        fetchImpl
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw classifyHttpStatus(res.status, text, apiKey, 'OpenAI');
      }
      return (await res.json()) as {
        model?: string;
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
    });

    const content = responseJson.choices?.[0]?.message?.content ?? '';
    const data = validateStructuredPayload(content, schema, label);
    return {
      data,
      model: responseJson.model || model,
      inputTokens:
        typeof responseJson.usage?.prompt_tokens === 'number'
          ? responseJson.usage.prompt_tokens
          : null,
      outputTokens:
        typeof responseJson.usage?.completion_tokens === 'number'
          ? responseJson.usage.completion_tokens
          : null,
    };
  },
};

// =========================================================================
// ANTHROPIC CLAUDE ADAPTER (BYOK REST — no extra SDK dependency)
// =========================================================================

export const anthropicAdapter: LLMProviderAdapter = {
  provider: 'anthropic',

  async listModels(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<VerifiedModelInfo[]> {
    const res = await fetchWithTimeout(
      'https://api.anthropic.com/v1/models',
      {
        method: 'GET',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
      },
      fetchImpl
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw classifyHttpStatus(res.status, text, apiKey, 'Anthropic');
    }
    const json = (await res.json()) as {
      data?: { id?: string; display_name?: string; type?: string }[];
    };
    return filterAnthropicTextModels(Array.isArray(json.data) ? json.data : []);
  },

  async testConnection(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<ProviderTestResult> {
    try {
      const models = await this.listModels(apiKey, fetchImpl);
      if (models.length === 0) {
        return {
          ok: false,
          status: 'error',
          models: [],
          errorMessage: 'Connected to Anthropic, but no Claude text-generation models are accessible with this key.',
          errorCode: 'model_unavailable',
        };
      }
      return { ok: true, status: 'verified', models, errorMessage: '' };
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Connection failed.', apiKey);
      const code =
        err instanceof ProviderRequestError
          ? err.code === 'invalid_output' || err.code === 'output_truncated'
            ? 'upstream'
            : err.code
          : 'network';
      return { ok: false, status: 'error', models: [], errorMessage: msg, errorCode: code };
    }
  },

  async generateStructuredJson<T>({
    apiKey,
    model,
    systemInstruction,
    userInput,
    schema,
    label,
    fetchImpl = fetch,
  }: StructuredJsonParams<T>): Promise<ProviderStructuredResult<T>> {
    const responseJson = await withProviderRetry(async () => {
      const res = await fetchWithTimeout(
        'https://api.anthropic.com/v1/messages',
        {
          method: 'POST',
          headers: {
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            max_tokens: 1800,
            system: `${systemInstruction}\nReturn strictly valid JSON only without markdown fences.`,
            messages: [{ role: 'user', content: userInput }],
          }),
        },
        fetchImpl
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw classifyHttpStatus(res.status, text, apiKey, 'Anthropic');
      }
      return (await res.json()) as {
        model?: string;
        content?: { type?: string; text?: string }[];
        usage?: { input_tokens?: number; output_tokens?: number };
      };
    });

    const textBlock = responseJson.content?.find((c) => c.type === 'text')?.text ?? '';
    const data = validateStructuredPayload(textBlock, schema, label);
    return {
      data,
      model: responseJson.model || model,
      inputTokens:
        typeof responseJson.usage?.input_tokens === 'number'
          ? responseJson.usage.input_tokens
          : null,
      outputTokens:
        typeof responseJson.usage?.output_tokens === 'number'
          ? responseJson.usage.output_tokens
          : null,
    };
  },
};

// =========================================================================
// GOOGLE GEMINI ADAPTER (BYOK only — never uses server GEMINI_API_KEY)
// =========================================================================

export const geminiByokAdapter: LLMProviderAdapter = {
  provider: 'gemini',

  async listModels(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<VerifiedModelInfo[]> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
    const res = await fetchWithTimeout(url, { method: 'GET' }, fetchImpl);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw classifyHttpStatus(res.status, text, apiKey, 'Google Gemini');
    }
    const json = (await res.json()) as {
      models?: { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[];
    };
    return filterGeminiTextModels(Array.isArray(json.models) ? json.models : []);
  },

  async testConnection(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<ProviderTestResult> {
    try {
      const models = await this.listModels(apiKey, fetchImpl);
      if (models.length === 0) {
        return {
          ok: false,
          status: 'error',
          models: [],
          errorMessage: 'Connected to Google Gemini, but no generateContent models are accessible with this key.',
          errorCode: 'model_unavailable',
        };
      }
      return { ok: true, status: 'verified', models, errorMessage: '' };
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Connection failed.', apiKey);
      const code =
        err instanceof ProviderRequestError
          ? err.code === 'invalid_output' || err.code === 'output_truncated'
            ? 'upstream'
            : err.code
          : 'network';
      return { ok: false, status: 'error', models: [], errorMessage: msg, errorCode: code };
    }
  },

  async generateStructuredJson<T>({
    apiKey,
    model,
    systemInstruction,
    userInput,
    schema,
    jsonSchema,
    label,
  }: StructuredJsonParams<T>): Promise<ProviderStructuredResult<T>> {
    // Strictly uses the caller's BYOK apiKey; never reads process.env.GEMINI_API_KEY
    const ai = new GoogleGenAI({ apiKey });
    const interaction = await withProviderRetry(async () => {
      try {
        return await ai.interactions.create({
          model,
          input: userInput,
          system_instruction: systemInstruction,
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: jsonSchema,
          },
        });
      } catch (err) {
        const status = Number((err as { status?: unknown; statusCode?: unknown })?.status ?? (err as { statusCode?: unknown })?.statusCode ?? NaN);
        const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Google Gemini request failed.', apiKey);
        if (Number.isFinite(status)) {
          throw classifyHttpStatus(status, msg, apiKey, 'Google Gemini');
        }
        throw new ProviderRequestError(msg, { statusCode: 502, code: 'upstream' });
      }
    });

    const data = validateStructuredPayload(interaction.output_text ?? '', schema, label);
    const usage = (interaction as { usage?: { input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number } }).usage;
    const inputTokens =
      typeof usage?.input_tokens === 'number'
        ? usage.input_tokens
        : typeof usage?.prompt_tokens === 'number'
          ? usage.prompt_tokens
          : null;
    const outputTokens =
      typeof usage?.output_tokens === 'number'
        ? usage.output_tokens
        : typeof usage?.completion_tokens === 'number'
          ? usage.completion_tokens
          : null;

    return {
      data,
      model,
      inputTokens,
      outputTokens,
    };
  },
};

const ADAPTER_REGISTRY: Record<ProviderKey, LLMProviderAdapter> = {
  openai: openAiAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiByokAdapter,
};

export function getProviderAdapter(provider: ProviderKey): LLMProviderAdapter {
  return ADAPTER_REGISTRY[provider];
}

// =========================================================================
// PROMPT ENGINEERING STUDIO INSTRUCTIONS (10 actions x 5 styles)
// =========================================================================

export const PROMPT_ACTIONS = [
  'improve',
  'detailed',
  'concise',
  'context_constraints',
  'structured',
  'reasoning',
  'coding',
  'content',
  'research',
  'adapt_target',
] as const;

export type PromptAction = (typeof PROMPT_ACTIONS)[number];

export const PROMPT_STYLES = [
  'simple',
  'detailed',
  'professional',
  'technical',
  'structured',
] as const;

export type PromptStyle = (typeof PROMPT_STYLES)[number];

const ACTION_DIRECTIVES: Record<PromptAction, string> = {
  improve: 'Clarify objective, audience, level of detail, and expected output format naturally without adding fluff.',
  detailed: 'Expand thoughtfully with helpful depth, concrete examples, edge cases, and structured checkpoints.',
  concise: 'Tighten wording so every sentence carries intent while preserving core constraints and output requirements.',
  context_constraints: 'Add clear context, assumptions, scope boundaries, exclusions, and quality constraints.',
  structured: 'Convert into a clean, scannable structured prompt with explicit sections (Role, Goal, Context, Constraints, Output Format).',
  reasoning: 'Add step-by-step analytical framing, verification checks, and explicit reasoning expectations.',
  coding: 'Adapt for software engineering: clarify stack/assumptions, edge cases, error handling, tests, and code output format.',
  content: 'Adapt for content creation: clarify reader audience, tone, structure, key takeaways, and length.',
  research: 'Adapt for research tasks: ask for balanced perspectives, stated assumptions, limitations, and clear sourcing guidance.',
  adapt_target: 'Tailor phrasing and formatting conventions cleanly for the specified target LLM without inventing proprietary syntax or claiming guaranteed quality.',
};

const STYLE_DIRECTIVES: Record<PromptStyle, string> = {
  simple: 'Use plain, accessible language easy for non-experts to read and edit.',
  detailed: 'Include thorough explanations, explicit scope, and clear depth requirements.',
  professional: 'Use clear, crisp business-ready language suitable for work deliverables.',
  technical: 'Use precise engineering/domain terminology and unambiguous specifications.',
  structured: 'Organise cleanly with clear headings or concise bullet blocks.',
};

export function buildPromptRefinementInstructions(params: {
  action: PromptAction;
  style: PromptStyle;
  targetProvider: string;
  targetModel: string;
  targetMode?: 'verified_model' | 'profile';
}): { systemInstruction: string; promptDirective: string } {
  const targetLabel =
    params.targetMode === 'profile' || params.targetProvider === 'generic'
      ? `Generic target profile: ${params.targetModel} (not a verified API model connection)`
      : params.targetProvider === 'openai'
        ? `OpenAI (${params.targetModel})`
        : params.targetProvider === 'anthropic'
          ? `Anthropic Claude (${params.targetModel})`
          : `Google Gemini (${params.targetModel})`;

  const systemInstruction = `You are a thoughtful prompt engineering assistant inside Project 1.
Your job is to improve the user's natural-language prompt so it is clearer, better scoped, and more useful for ${targetLabel}.
Focus on strengthening only the aspects that genuinely help:
- Objective clarity
- Context & assumptions
- Relevant role or perspective (only when useful)
- Constraints & exclusions
- Output format
- Audience & required level of detail
- Success criteria

Strict rules:
- Do NOT pad the prompt with buzzwords or unnecessary verbosity.
- Keep the improved prompt natural, readable, and faithful to the user's original intent.
- Never claim that the improved prompt guarantees better model outputs, prevents account bans, or ensures policy compliance.
- If the prompt contains apparent secrets (API keys, passwords, emails), replace them with safe placeholders (e.g. <API_KEY_PLACEHOLDER>).
- Explain concisely why meaningful changes were made in explanation and keyChanges.
- Return strictly valid JSON matching { improvedPrompt, explanation, keyChanges, targetedAspects }.`;

  const promptDirective = `Requested action: ${ACTION_DIRECTIVES[params.action]}
Requested style: ${STYLE_DIRECTIVES[params.style]}
Intended target model: ${targetLabel}`;

  return { systemInstruction, promptDirective };
}

function mapBackendTargetToProfileId(targetProvider: string, targetModel: string): TargetAiProfileId {
  if (targetProvider === 'openai') return 'openai';
  if (targetProvider === 'anthropic') return 'anthropic';
  if (targetProvider === 'gemini') return 'gemini';
  if (/grok/i.test(targetModel)) return 'grok';
  return 'generic';
}

export interface KnowledgeGuidedRefinementInstructions {
  systemInstruction: string;
  promptDirective: string;
  knowledgeBaseVersion: string;
  detectedTasks: TaskCategoryId[];
  refinementDepth: RefinementDepthId;
  detectionMethod: 'deterministic_knowledge_heuristic' | 'user_override';
  selectedModelProfileId: string;
  constraintsPreserved: string[];
}

/**
 * Builds concise, selective knowledge-guided instructions for a SINGLE external
 * refinement request (Groq, BYOK, or local Ollama).
 * Never appends all 66 evaluation examples or all 13 task profiles.
 * Never asks the refinement model to perform the user's actual task.
 */
export function buildKnowledgeGuidedRefinementInstructions(params: {
  prompt: string;
  action: PromptAction;
  style: PromptStyle;
  targetProvider: string;
  targetModel: string;
  targetMode?: 'verified_model' | 'profile';
}): KnowledgeGuidedRefinementInstructions {
  const analysis = analyzePromptIntent(params.prompt, {
    strategyOverride:
      params.action === 'detailed'
        ? 'detailed'
        : params.action === 'concise'
          ? 'concise'
          : 'auto',
  });
  const targetProfileId = mapBackendTargetToProfileId(params.targetProvider, params.targetModel);
  const lang =
    analysis.language.script === 'ta'
      ? 'ta'
      : analysis.language.script === 'mixed_ta_en'
        ? 'mixed_ta_en'
        : 'en';

  const slice = defaultKnowledgeLoader.selectKnowledge({
    taskCategories: [analysis.primaryTask, ...analysis.secondaryTasks],
    targetProfileId,
    language: lang,
    includeCorePrinciples: true,
    includeContextRules: true,
    includeEfficiencyRules: true,
    includeEvaluationCriteria: false,
    includeBoundaryPolicies: true,
    maxGuidelinesPerSection: 3,
  });

  const kbVersion = slice?.knowledgeBaseVersion ?? analysis.knowledgeBaseVersion;
  const detectedTasks: TaskCategoryId[] = [analysis.primaryTask, ...analysis.secondaryTasks];
  const taskLines = (slice?.tasks ?? []).map(
    (t) =>
      `- ${t.name}: avoid ${t.unnecessaryAdditionsToAvoid.slice(0, 2).join('; ')}.`
  );
  const coreLines = (slice?.corePrinciples ?? []).map((p) => `- ${p.title}: ${p.directive}`);
  const modelGuidanceLines = (slice?.modelProfile.promptingGuidance ?? []).slice(0, 3).map((g) => `- ${g}`);
  const contextAvoidLines = analysis.contextAnalysis.irrelevant.slice(0, 2).map((i) => `- Avoid: ${i}`);

  const depthDirective =
    analysis.refinementDepth === 'no_change'
      ? 'Depth A (No change): The original prompt is already clear. Return it verbatim with explanation "Your prompt is already clear. No changes needed." and do NOT expand it.'
      : analysis.refinementDepth === 'light'
        ? 'Depth B (Light): Keep the refined prompt concise and close to original scope. Do NOT add generic templates, unrequested controversies, research rubrics, or heavy sections.'
        : analysis.refinementDepth === 'balanced'
          ? 'Depth C (Balanced): Add concise, task-relevant clarity and structure while keeping all stated constraints intact.'
          : analysis.refinementDepth === 'detailed'
            ? 'Depth D (Detailed): Provide well-structured, comprehensive instructions proportionate to the stated technical/planning complexity.'
            : 'Depth E (Clarification needed): Essential information is missing or requirements conflict. Do NOT invent missing facts; note the exact gap or conflict clearly in explanation and keyChanges.';

  const languageDirective =
    lang === 'ta'
      ? 'Write improvedPrompt, explanation, and keyChanges in natural Tamil without appending English boilerplate. Keep code/identifiers/proper nouns intact when relevant.'
      : lang === 'mixed_ta_en'
        ? 'Preserve the mixed Tamil-English style. Keep technical terminology, code, library names, and identifiers in English. Do NOT flatten everything into English or Tamil.'
        : 'Keep improvedPrompt, explanation, and keyChanges in clear English (preserving any quoted non-English text verbatim).';

  const targetLabel =
    params.targetMode === 'profile' || params.targetProvider === 'generic'
      ? `Platform profile: ${slice?.modelProfile.displayName ?? params.targetModel} (no verified exact model-version specs claimed)`
      : `${params.targetProvider} (${params.targetModel})`;

  const systemInstruction = `You are a prompt engineering assistant inside Project 1 (knowledge v${kbVersion}).
Your ONLY job is to refine the user's prompt for ${targetLabel}. Do NOT answer or perform the user's actual task.

Core principles:
${coreLines.join('\n')}

Strict boundaries:
- Preserve original intent, all explicit constraints, and user language/script verbatim (do NOT auto-translate English, Tamil, or mixed Tamil-English unless requested).
- ${languageDirective}
- Do NOT introduce unrequested controversies, edge cases, assumptions, or requirements unless relevant.
- Do NOT embed mandatory generic placeholders (such as [INSERT TONE] or [specify if applicable]) inside improvedPrompt. Keep improvedPrompt immediately usable.
- Never invent personal beliefs, affiliations, facts, citations, prices, quotas, benchmarks, or model capabilities.
- Never claim guaranteed outputs, account safety, or policy compliance.
- If apparent secrets (API keys, passwords, emails) appear, replace them with safe placeholders (e.g. <API_KEY_PLACEHOLDER>).
- Explain concise meaningful changes in explanation and keyChanges.
- Return strictly valid JSON matching { improvedPrompt, explanation, keyChanges, targetedAspects }.`;

  const constraintsBlock =
    analysis.constraints.length > 0
      ? `\nExplicit constraints to preserve: ${analysis.constraints.join(' | ')}`
      : '';
  const conflictBlock =
    analysis.importantAmbiguities.length > 0
      ? `\nImportant gaps/conflicts detected: ${analysis.importantAmbiguities.join(' | ')}`
      : '';

  const promptDirective = `Detected task(s): ${detectedTasks.join(', ')} (deterministic heuristic)
${depthDirective}
Task guidance:
${taskLines.join('\n')}
${contextAvoidLines.join('\n')}
Platform prompting guidance (${slice?.modelProfile.displayName ?? 'Generic'}):
${modelGuidanceLines.join('\n')}
Requested action: ${ACTION_DIRECTIVES[params.action]}
Requested style: ${STYLE_DIRECTIVES[params.style]}
Language detected: ${analysis.language.label}${constraintsBlock}${conflictBlock}`;

  return {
    systemInstruction,
    promptDirective,
    knowledgeBaseVersion: kbVersion,
    detectedTasks,
    refinementDepth: analysis.refinementDepth,
    detectionMethod: analysis.detectionMethod,
    selectedModelProfileId: slice?.modelProfile.id ?? 'generic',
    constraintsPreserved: analysis.constraints,
  };
}

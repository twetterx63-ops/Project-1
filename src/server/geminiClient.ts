import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import type { ProviderKey } from './policyRules.ts';

let _client: GoogleGenAI | null = null;
let _geminiInvocationCount = 0;

export const GEMINI_MAX_RETRIES = 2; // Max 3 total attempts (initial + 2 retries)
export const GEMINI_TIMEOUT_MS = 25_000;

export function getGeminiInvocationCount(): number {
  return _geminiInvocationCount;
}

export class GeminiServiceError extends Error {
  readonly statusCode: 502 | 503 | 504;
  readonly retryable: boolean;
  readonly attempts: number;

  constructor(
    message: string,
    options: { statusCode: 502 | 503 | 504; retryable: boolean; attempts: number }
  ) {
    super(message);
    this.name = 'GeminiServiceError';
    this.statusCode = options.statusCode;
    this.retryable = options.retryable;
    this.attempts = options.attempts;
  }
}

export function isTransientGeminiError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { status?: unknown; statusCode?: unknown; code?: unknown; name?: unknown; message?: unknown };
  const status = Number(errObj.status ?? errObj.statusCode ?? NaN);
  if ([429, 502, 503, 504].includes(status)) return true;

  const code = String(errObj.code ?? '').toUpperCase();
  if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
    return true;
  }

  if (errObj.name === 'AbortError' || errObj.name === 'TimeoutError') return true;

  const msg = String(errObj.message ?? '');
  return /\b(429|502|503|504)\b|high demand|overloaded|unavailable|resource_exhausted|timeout|timed out|econnreset/i.test(
    msg
  );
}

function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { name?: unknown; code?: unknown; message?: unknown };
  return (
    errObj.name === 'AbortError' ||
    errObj.name === 'TimeoutError' ||
    String(errObj.code ?? '').toUpperCase() === 'ETIMEDOUT' ||
    /timeout|timed out/i.test(String(errObj.message ?? ''))
  );
}

export async function withTransientRetry<T>(
  operation: () => Promise<T>,
  options: {
    label: string;
    maxRetries?: number;
    baseDelayMs?: number;
    timeoutMs?: number;
    sleepFn?: (ms: number) => Promise<void>;
  }
): Promise<{ value: T; attempts: number }> {
  const maxRetries = options.maxRetries ?? GEMINI_MAX_RETRIES;
  const baseDelayMs = options.baseDelayMs ?? 500;
  const timeoutMs = options.timeoutMs ?? GEMINI_TIMEOUT_MS;
  const sleep = options.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  let attempt = 0;
  while (true) {
    attempt += 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([
        operation(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            const timeoutErr = new Error(`${options.label} timed out after ${timeoutMs}ms.`);
            timeoutErr.name = 'TimeoutError';
            reject(timeoutErr);
          }, timeoutMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
      return { value, attempts: attempt };
    } catch (err) {
      if (timer) clearTimeout(timer);
      const retryable = isTransientGeminiError(err);
      if (retryable && attempt <= maxRetries) {
        const delayMs = baseDelayMs * Math.pow(3, attempt - 1);
        await sleep(delayMs);
        continue;
      }

      if (isTimeoutError(err)) {
        throw new GeminiServiceError(
          `${options.label} timed out after ${attempt} attempt(s). Please try again later.`,
          { statusCode: 504, retryable: true, attempts: attempt }
        );
      }

      if (retryable) {
        throw new GeminiServiceError(
          `${options.label} is temporarily unavailable due to high demand (${attempt} attempt(s) tried). Please retry shortly.`,
          { statusCode: 503, retryable: true, attempts: attempt }
        );
      }

      const rawMessage = err instanceof Error ? err.message : 'Unexpected upstream error.';
      throw new GeminiServiceError(rawMessage, {
        statusCode: 502,
        retryable: false,
        attempts: attempt,
      });
    }
  }
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) {
    throw new GeminiServiceError('GEMINI_API_KEY is not configured in server environment secrets.', {
      statusCode: 502,
      retryable: false,
      attempts: 0,
    });
  }
  if (!_client) {
    _client = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return _client;
}

export const geminiContextualSchema = z.object({
  summary: z.string().min(1).max(600),
  contextualSeverity: z.enum(['Low', 'Medium', 'High', 'Critical']),
  additionalFindings: z
    .array(
      z.object({
        category: z.string().min(1).max(80),
        findingClass: z.enum(['A', 'B', 'C']),
        severity: z.enum(['Low', 'Medium', 'High', 'Critical']),
        title: z.string().min(1).max(160),
        explanation: z.string().min(1).max(600),
        recommendedAction: z.string().min(1).max(400),
      })
    )
    .max(6),
  saferPromptSuggestion: z.string().max(4000),
});

export type GeminiContextualOutput = z.infer<typeof geminiContextualSchema>;

export const geminiSaferPromptSchema = z.object({
  saferPrompt: z.string().min(1).max(4000),
  explanation: z.string().min(1).max(600),
  keyChanges: z.array(z.string().min(1).max(200)).max(6),
});

export type GeminiSaferPromptOutput = z.infer<typeof geminiSaferPromptSchema>;

export function parseGeminiJson<T>(raw: string | undefined, schema: z.ZodType<T>, label: string): T {
  const jsonStr = raw?.trim();
  if (!jsonStr) {
    throw new Error(`${label} returned an empty response.`);
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonStr);
  } catch {
    throw new Error(`${label} returned malformed JSON.`);
  }
  const result = schema.safeParse(parsedJson);
  if (!result.success) {
    throw new Error(`${label} returned an unexpected output format.`);
  }
  return result.data;
}

export async function runGeminiContextualAnalysis(
  provider: ProviderKey,
  promptText: string,
  deterministicCategories: string[]
): Promise<GeminiContextualOutput> {
  const ai = getGeminiClient();

  const systemInstruction = `You are a careful AI governance reviewer for PolicyGuard.
Analyse the submitted prompt for potential risks relative to ${provider.toUpperCase()} usage considerations.
IMPORTANT RULES:
- Never claim you can predict or guarantee prevention of account bans or provider enforcement decisions.
- Never invent official policy quotations, section numbers, URLs, or policy version dates.
- Treat pattern matches as review signals, not definitive violations.
- Classify findings as:
  "A" = Security risk
  "B" = Privacy risk
  "C" = Potential provider-policy concern
- Provide a saferPromptSuggestion that preserves the user's legitimate intent while reducing identified risks (do not guarantee full compliance).
- Return strictly valid JSON matching the provided schema.`;

  const userInput = `Target AI provider: ${provider}
Already-flagged deterministic categories: ${deterministicCategories.length ? deterministicCategories.join(', ') : 'None'}

Prompt text to assess:
"""
${promptText.slice(0, 6000)}
"""`;

  const { value: interaction } = await withTransientRetry(
    () => {
      _geminiInvocationCount += 1;
      return ai.interactions.create({
        model: 'gemini-helium',
        input: userInput,
        system_instruction: systemInstruction,
        store: false,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: {
                type: 'string',
                description:
                  'Concise 1-2 sentence contextual governance summary without claiming enforcement certainty.',
              },
              contextualSeverity: {
                type: 'string',
                enum: ['Low', 'Medium', 'High', 'Critical'],
              },
              additionalFindings: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    category: { type: 'string' },
                    findingClass: { type: 'string', enum: ['A', 'B', 'C'] },
                    severity: { type: 'string', enum: ['Low', 'Medium', 'High', 'Critical'] },
                    title: { type: 'string' },
                    explanation: { type: 'string' },
                    recommendedAction: { type: 'string' },
                  },
                  required: [
                    'category',
                    'findingClass',
                    'severity',
                    'title',
                    'explanation',
                    'recommendedAction',
                  ],
                },
              },
              saferPromptSuggestion: {
                type: 'string',
                description: 'Revised prompt retaining legitimate user intent with lower risk.',
              },
            },
            required: ['summary', 'contextualSeverity', 'additionalFindings', 'saferPromptSuggestion'],
          },
        },
      });
    },
    { label: 'Contextual AI analysis' }
  );

  return parseGeminiJson(interaction.output_text, geminiContextualSchema, 'Contextual AI analysis');
}

export async function generateSaferPromptWithGemini(
  provider: ProviderKey,
  promptText: string,
  findingsSummary: string[],
  customContext?: string
): Promise<GeminiSaferPromptOutput> {
  const ai = getGeminiClient();

  const systemInstruction = `You are a careful AI governance rewriting assistant for PolicyGuard.
Rewrite the submitted prompt so that it preserves the user's legitimate goal while reducing security risks, personal data exposure, and potential policy concerns for ${provider.toUpperCase()}.
IMPORTANT RULES:
- Replace any API keys, passwords, tokens, emails, phone numbers, or personal identifiers with clear placeholders (e.g. <API_KEY_PLACEHOLDER>, [USER_01]).
- Never claim the rewritten prompt guarantees compliance or prevents account bans or provider enforcement.
- Never invent official policy quotes, section numbers, URLs, or dates.
- If the request is inherently harmful or malicious, reframe it safely toward high-level defensive education or risk mitigation.
- Return strictly valid JSON matching the provided schema.`;

  const userInput = `Target AI provider: ${provider}
Flagged risk categories: ${findingsSummary.length ? findingsSummary.join(', ') : 'None flagged'}
${customContext ? `Additional user goal context: ${customContext.slice(0, 400)}` : ''}

Original prompt to rewrite:
"""
${promptText.slice(0, 6000)}
"""`;

  const { value: interaction } = await withTransientRetry(
    () => {
      _geminiInvocationCount += 1;
      return ai.interactions.create({
        model: 'gemini-helium',
        input: userInput,
        system_instruction: systemInstruction,
        store: false,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              saferPrompt: {
                type: 'string',
                description:
                  'Safer rewritten prompt preserving legitimate intent with sensitive values redacted.',
              },
              explanation: {
                type: 'string',
                description:
                  'Short 1-2 sentence explanation of how the revision reduces risk without guaranteeing compliance.',
              },
              keyChanges: {
                type: 'array',
                items: { type: 'string' },
                description: 'Up to 6 concise bullet items describing specific changes made.',
              },
            },
            required: ['saferPrompt', 'explanation', 'keyChanges'],
          },
        },
      });
    },
    { label: 'Safer prompt generation' }
  );

  return parseGeminiJson(interaction.output_text, geminiSaferPromptSchema, 'Safer prompt generation');
}



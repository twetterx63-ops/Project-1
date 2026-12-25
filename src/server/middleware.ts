import { createHash } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

// Structured server logger that strips secret-like fields
const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'authorization',
  'apiKey',
  'api_key',
  'openaiApiKey',
  'anthropicApiKey',
  'geminiApiKey',
  'x-api-key',
  'keyCiphertext',
  'key_ciphertext',
  'keyIv',
  'keyAuthTag',
  'CREDENTIALS_ENCRYPTION_KEY',
  'GROQ_API_KEY',
  'groqApiKey',
  'A8_API_KEY',
  'a8ApiKey',
  'BIVIA_TOKENS',
  'biviaTokens',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'GEMINI_API_KEY',
  'MANAGED_REFINEMENT_API_KEY',
  'OLLAMA_BASE_URL',
  'secret',
  'promptText',
  'originalPrompt',
  'improvedPrompt',
  'rawPrompt',
  'biviaState',
  'SQL_PASSWORD',
  'SQL_ADMIN_PASSWORD',
]);

export function logStructured(
  level: 'info' | 'warn' | 'error',
  event: string,
  meta: Record<string, unknown> = {}
) {
  const safeMeta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SENSITIVE_KEYS.has(k)) {
      safeMeta[k] = '[REDACTED]';
    } else {
      safeMeta[k] = v;
    }
  }
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...safeMeta,
  };
  if (level === 'error') {
    console.error(JSON.stringify(entry));
  } else {
    console.log(JSON.stringify(entry));
  }
}

// Clean sliding-window in-memory rate limiter
const bucketMap = new Map<string, number[]>();

export function createRateLimiter(options: { windowMs: number; maxRequests: number; keyPrefix: string }) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const userKey = (req as { user?: { uid?: string } }).user?.uid ?? req.ip ?? 'anon';
    const key = `${options.keyPrefix}:${userKey}`;
    const existing = bucketMap.get(key) ?? [];
    const active = existing.filter((ts) => now - ts < options.windowMs);

    if (active.length >= options.maxRequests) {
      logStructured('warn', 'rate_limit_exceeded', { prefix: options.keyPrefix, path: req.path });
      res.status(429).json({
        error: 'Too many requests. Please wait a moment and try again.',
      });
      return;
    }

    active.push(now);
    bucketMap.set(key, active);
    next();
  };
}

// In-flight duplicate request guard (stores only SHA-256 digest, never raw prompt text)
const inFlightRequests = new Map<string, number>();
const IN_FLIGHT_STALE_MS = 90_000;

export function createRequestDedupeKey(scope: string, uid: string, payload: unknown): string {
  const digest = createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');
  return `${scope}:${uid}:${digest}`;
}

export function acquireInFlightLock(key: string): boolean {
  const now = Date.now();
  const startedAt = inFlightRequests.get(key);
  if (startedAt !== undefined && now - startedAt < IN_FLIGHT_STALE_MS) {
    return false;
  }
  inFlightRequests.set(key, now);
  return true;
}

export function releaseInFlightLock(key: string): void {
  inFlightRequests.delete(key);
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  // Handle malformed JSON request bodies cleanly without leaking parser stack traces
  if (
    err instanceof SyntaxError &&
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    (err as { status?: unknown }).status === 400 &&
    'body' in err
  ) {
    logStructured('warn', 'invalid_json_body', { method: req.method, path: req.path });
    res.status(400).json({ error: 'Invalid JSON request body.' });
    return;
  }

  logStructured('error', 'api_unhandled_error', {
    method: req.method,
    path: req.path,
    message: err instanceof Error ? err.message : 'Unknown error',
  });
  res.status(500).json({
    error: 'An unexpected server error occurred. Please try again later.',
  });
}

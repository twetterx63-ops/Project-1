// Stage 2A.7K: Test-only child process preload for running the REAL server.ts
// against an isolated disposable PostgreSQL schema with synthetic Firebase auth
// and mocked provider transports.
//
// SECURITY INVARIANT:
// - Never imported by production code.
// - Refuses to run unless TEST_DATABASE_URL strictly passes assertDisposableTestDatabaseUrl().
// - Zero auth bypasses exist in server.ts or src/middleware/auth.ts.

import crypto from 'node:crypto';
import fs from 'node:fs';
import pg from 'pg';
import type { DecodedIdToken } from 'firebase-admin/auth';
import {
  assertDisposableTestDatabaseUrl,
  installOutboundNetworkGuard,
} from '../outboundNetworkGuard.ts';

const testDbUrl = (process.env.TEST_DATABASE_URL ?? '').trim();
const testSchema = (process.env.STAGE2A7K_TEST_SCHEMA ?? '').trim();
const synthSecret = (process.env.STAGE2A7K_SYNTH_AUTH_SECRET ?? '').trim();
const mockConfigPath = (process.env.STAGE2A7K_MOCK_CONFIG_PATH ?? '').trim();
const mockLogPath = (process.env.STAGE2A7K_MOCK_LOG_PATH ?? '').trim();
const serverPort = (process.env.PORT ?? '').trim();

assertDisposableTestDatabaseUrl(testDbUrl);
if (!/^stage2a7k_app_[a-f0-9]+$/.test(testSchema)) {
  throw new Error(`REFUSED: Invalid STAGE2A7K_TEST_SCHEMA: ${testSchema}`);
}
if (!synthSecret || synthSecret.length < 16) {
  throw new Error('REFUSED: STAGE2A7K_SYNTH_AUTH_SECRET must be set (min 16 chars).');
}

// 1. Bind global PostgreSQL pool to the isolated disposable schema BEFORE server.ts imports db/index.ts
const pool = new pg.Pool({
  connectionString: testDbUrl,
  options: `-c search_path=${testSchema} -c statement_timeout=8000`,
  max: 8,
});
(globalThis as Record<string, unknown>)._postgresPool = pool;

// 2. Patch adminAuth.verifyIdToken strictly inside this isolated test child process
//    using HMAC-SHA256 synthetic tokens (no production bypass in src/middleware/auth.ts).
const { adminAuth } = await import('../../src/lib/firebase-admin.ts');
adminAuth.verifyIdToken = (async (idToken: string): Promise<DecodedIdToken> => {
  const parts = String(idToken).split('.');
  if (parts.length !== 3 || parts[0] !== 'syn') {
    throw new Error('Invalid synthetic Firebase token format.');
  }
  const [, payloadB64, sigHex] = parts;
  const expectedSig = crypto
    .createHmac('sha256', synthSecret)
    .update(payloadB64)
    .digest('hex');
  const sigBuf = Buffer.from(sigHex, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new Error('Invalid synthetic Firebase token signature.');
  }
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
    uid: string;
    email: string;
    exp?: number;
  };
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < nowSec) {
    throw new Error('Synthetic Firebase token expired.');
  }
  return {
    uid: payload.uid,
    email: payload.email,
    email_verified: true,
    aud: 'project1-test',
    iss: 'https://securetoken.google.com/project1-test',
    sub: payload.uid,
    iat: nowSec - 10,
    exp: payload.exp ?? nowSec + 3600,
    auth_time: nowSec - 10,
    firebase: { identities: { email: [payload.email] }, sign_in_provider: 'custom' },
  } as DecodedIdToken;
}) as typeof adminAuth.verifyIdToken;

// 3. Install fail-closed outbound network guard logging every mocked provider call to disk
function appendLog(entry: Record<string, unknown>): void {
  if (!mockLogPath) return;
  fs.appendFileSync(mockLogPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

function readMockConfig(): {
  cloudflareMode?: 'ok' | 'quota_3036' | 'rate_limit_429' | 'throw_network' | 'reject_output';
  groqMode?: 'ok' | 'throw_network';
  delayMs?: number;
  improvedPrompt?: string;
} {
  if (!mockConfigPath || !fs.existsSync(mockConfigPath)) return { cloudflareMode: 'ok', groqMode: 'ok' };
  return JSON.parse(fs.readFileSync(mockConfigPath, 'utf8'));
}

const DEFAULT_IMPROVED = [
  'You are a senior distributed systems architect. Design a multi-tenant SaaS webhook delivery architecture covering:',
  '- Idempotency keys and deduplication window semantics',
  '- Exponential backoff retry scheduling with jitter and max attempts',
  '- Dead-letter queue storage, inspection, and selective replay workflow',
  '- HMAC-SHA256 payload signing and constant-time verification',
  '- Per-tenant token-bucket rate limiting and noisy-neighbor isolation',
  '- Audit logging without leaking tenant data across boundaries',
  'Present trade-offs in a concise markdown comparison table without implementation code.',
].join('\n');

installOutboundNetworkGuard({
  allowLoopbackOrigins: serverPort ? [`http://127.0.0.1:${serverPort}`] : [],
  mockHandlers: [
    {
      name: 'mock_cloudflare',
      match: (url) => url.hostname === 'api.cloudflare.com',
      respond: async (url, _init, bodyText) => {
        const cfg = readMockConfig();
        appendLog({
          type: 'mock_provider_call',
          provider: 'cloudflare',
          host: url.hostname,
          bodyHash: crypto.createHash('sha256').update(bodyText ?? '').digest('hex'),
          ts: new Date().toISOString(),
          mode: cfg.cloudflareMode ?? 'ok',
        });
        if (cfg.delayMs && cfg.delayMs > 0) {
          await new Promise((r) => setTimeout(r, cfg.delayMs));
        }
        if (cfg.cloudflareMode === 'throw_network') {
          throw new Error('Mock Cloudflare transport failure after dispatch');
        }
        if (cfg.cloudflareMode === 'quota_3036') {
          return Response.json(
            { success: false, errors: [{ code: 3036, message: 'Free daily quota exceeded.' }] },
            { status: 429 }
          );
        }
        if (cfg.cloudflareMode === 'rate_limit_429') {
          return Response.json(
            { success: false, errors: [{ code: 9999, message: 'Transient rate limit.' }] },
            { status: 429 }
          );
        }
        const improved =
          cfg.cloudflareMode === 'reject_output'
            ? 'Sure! Here is the solution: step 1 install packages...'
            : (cfg.improvedPrompt ?? DEFAULT_IMPROVED);
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  improvedPrompt: improved,
                  explanation: 'Clarified architecture scope and comparison table.',
                  keyChanges: ['Added trade-off table constraint'],
                  targetedAspects: ['Structure', 'Constraints'],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 180, completion_tokens: 110, total_tokens: 290 },
        });
      },
    },
    {
      name: 'mock_groq',
      match: (url) => url.hostname === 'api.groq.com',
      respond: async (url, _init, bodyText) => {
        const cfg = readMockConfig();
        appendLog({
          type: 'mock_provider_call',
          provider: 'groq',
          host: url.hostname,
          bodyHash: crypto.createHash('sha256').update(bodyText ?? '').digest('hex'),
          ts: new Date().toISOString(),
          mode: cfg.groqMode ?? 'ok',
        });
        if (cfg.groqMode === 'throw_network') {
          throw new Error('Mock Groq transport failure after dispatch');
        }
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  improvedPrompt: cfg.improvedPrompt ?? DEFAULT_IMPROVED,
                  explanation: 'Refined via Groq fallback mock.',
                  keyChanges: ['Structured output'],
                  targetedAspects: ['Format'],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 175, completion_tokens: 105, total_tokens: 280 },
        });
      },
    },
  ],
  onBlockedAttempt: (attempt) => {
    appendLog({ type: 'blocked_outbound_attempt', ...attempt });
  },
});

// Close the disposable pool cleanly on SIGTERM/SIGINT during restart tests
const shutdown = () => {
  void pool.end().finally(() => process.exit(0));
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

// Stage 2A.7K: Helper to spawn, control, stop, and restart an isolated server.ts
// process bound to a disposable PostgreSQL schema with synthetic Firebase auth.

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { stripProductionProviderSecrets } from '../outboundNetworkGuard.ts';

export interface MockLogEntry {
  type: 'mock_provider_call' | 'blocked_outbound_attempt';
  provider?: string;
  host?: string;
  bodyHash?: string;
  url?: string;
  mode?: string;
  ts?: string;
}

export interface IsolatedServerHandle {
  port: number;
  baseUrl: string;
  synthSecret: string;
  mockConfigPath: string;
  mockLogPath: string;
  mintToken: (uid: string, email: string, ttlSeconds?: number) => string;
  setMockConfig: (cfg: Record<string, unknown>) => void;
  readMockLog: () => MockLogEntry[];
  clearMockLog: () => void;
  stop: () => Promise<void>;
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate loopback port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

export function mintSyntheticFirebaseToken(
  synthSecret: string,
  uid: string,
  email: string,
  ttlSeconds = 3600
): string {
  const payload = {
    uid,
    email,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigHex = crypto.createHmac('sha256', synthSecret).update(payloadB64).digest('hex');
  return `syn.${payloadB64}.${sigHex}`;
}

export async function startIsolatedServer(params: {
  testDbUrl: string;
  schema: string;
  extraEnv?: Record<string, string>;
  initialMockConfig?: Record<string, unknown>;
  sharedTempDir?: string;
  sharedSynthSecret?: string;
}): Promise<IsolatedServerHandle> {
  const port = await allocateFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tempDir = params.sharedTempDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'stage2a7k-'));
  const ownsTempDir = !params.sharedTempDir;
  const mockConfigPath = path.join(tempDir, 'mock-config.json');
  const mockLogPath = path.join(tempDir, 'mock-log.jsonl');
  const synthSecret = params.sharedSynthSecret ?? crypto.randomBytes(24).toString('hex');

  if (params.initialMockConfig || !fs.existsSync(mockConfigPath)) {
    fs.writeFileSync(
      mockConfigPath,
      JSON.stringify(params.initialMockConfig ?? { cloudflareMode: 'ok', groqMode: 'ok' }),
      'utf8'
    );
  }
  if (!fs.existsSync(mockLogPath)) {
    fs.writeFileSync(mockLogPath, '', 'utf8');
  }

  const env: NodeJS.ProcessEnv = { ...process.env };
  stripProductionProviderSecrets(env);
  Object.assign(env, {
    NODE_ENV: 'production',
    PORT: String(port),
    TEST_DATABASE_URL: params.testDbUrl,
    STAGE2A7K_TEST_SCHEMA: params.schema,
    STAGE2A7K_SYNTH_AUTH_SECRET: synthSecret,
    STAGE2A7K_MOCK_CONFIG_PATH: mockConfigPath,
    STAGE2A7K_MOCK_LOG_PATH: mockLogPath,
    DURABLE_ACCOUNTING_ENABLED: 'true',
    CLOUDFLARE_ENABLED: 'true',
    CLOUDFLARE_FREE_PLAN_CONFIRMED: 'true',
    CLOUDFLARE_API_TOKEN: 'synthetic-cf-token-never-live',
    CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    GROQ_ENABLED: 'true',
    GROQ_API_KEY: 'gsk_synthetic_never_live',
    GROQ_MODEL: 'openai/gpt-oss-120b',
    MANAGED_AI_PROVIDER: 'groq',
    ENABLE_MANAGED_PROVIDER_FALLBACK: 'true',
    ALLOW_INTERNAL_CAP_FALLBACK: 'false',
    MANAGED_AI_FREE_ONLY: 'true',
    BIVIA_ENABLED: 'false',
    ...params.extraEnv,
  });

  const preloadPath = path.resolve('tests/fixtures/stage2a7k-server-preload.ts');
  const child: ChildProcess = spawn(
    process.execPath,
    ['--import', 'tsx', '--import', preloadPath, 'server.ts'],
    {
      cwd: process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let stderrBuf = '';
  child.stderr?.on('data', (chunk) => {
    stderrBuf += String(chunk);
  });

  // Wait for HTTP readiness on /api/health (or any JSON response from /api/*)
  const deadline = Date.now() + 20_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Isolated server exited prematurely (code ${child.exitCode}): ${stderrBuf}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.status > 0) {
        ready = true;
        break;
      }
    } catch {
      // keep polling until listening
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!ready) {
    child.kill('SIGKILL');
    throw new Error(`Isolated server did not become ready on ${baseUrl}: ${stderrBuf}`);
  }

  return {
    port,
    baseUrl,
    synthSecret,
    mockConfigPath,
    mockLogPath,
    mintToken: (uid, email, ttlSeconds = 3600) =>
      mintSyntheticFirebaseToken(synthSecret, uid, email, ttlSeconds),
    setMockConfig: (cfg) => {
      fs.writeFileSync(mockConfigPath, JSON.stringify(cfg), 'utf8');
    },
    readMockLog: () => {
      if (!fs.existsSync(mockLogPath)) return [];
      const raw = fs.readFileSync(mockLogPath, 'utf8').trim();
      if (!raw) return [];
      return raw.split('\n').map((line) => JSON.parse(line) as MockLogEntry);
    },
    clearMockLog: () => {
      fs.writeFileSync(mockLogPath, '', 'utf8');
    },
    stop: async () => {
      if (child.exitCode === null) {
        const exited = new Promise<void>((resolve) => {
          child.once('exit', () => resolve());
        });
        child.kill('SIGTERM');
        const forceTimer = setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
        }, 5_000);
        await exited;
        clearTimeout(forceTimer);
      }
      if (ownsTempDir) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    },
  };
}

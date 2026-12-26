// Stage 2A.7K: Shared fail-closed outbound network guard and disposable DB guard.
//
// Guarantees:
// - Never permits unexpected real outbound HTTP calls during tests.
// - Never falls back to DATABASE_URL or accepts non-disposable endpoints.
// - Always restores globalThis.fetch cleanly on uninstall().
// - Keeps loopback access strictly opt-in for explicitly allowed test server origins.

export interface MockedFetchCall {
  url: string;
  host: string;
  method: string;
  bodyText: string;
  timestampIso: string;
  handlerName: string;
}

export interface BlockedFetchAttempt {
  url: string;
  method: string;
  timestampIso: string;
}

export interface MockRouteHandler {
  name: string;
  match: (url: URL, init?: RequestInit) => boolean;
  respond: (url: URL, init?: RequestInit, bodyText?: string) => Response | Promise<Response>;
}

export interface OutboundNetworkGuardHandle {
  uninstall: () => void;
  getBlockedAttempts: () => BlockedFetchAttempt[];
  getMockedCalls: () => MockedFetchCall[];
  resetRecords: () => void;
}

export interface InstallOutboundNetworkGuardOptions {
  /** Exact loopback origins permitted to hit real local test servers (e.g. ['http://127.0.0.1:41234']). */
  allowLoopbackOrigins?: string[];
  /** Explicit mock handlers for external provider hosts. */
  mockHandlers?: MockRouteHandler[];
  /** Optional callback fired on every mocked provider call (for cross-process IPC/logging). */
  onMockedCall?: (call: MockedFetchCall) => void;
  /** Optional callback fired on every blocked live outbound call. */
  onBlockedAttempt?: (attempt: BlockedFetchAttempt) => void;
}

/**
 * Verifies that TEST_DATABASE_URL strictly targets the local disposable test database.
 * Mirrors tests/disposablePostgres.ts without modifying that Stage 2A.7J file.
 */
export function assertDisposableTestDatabaseUrl(urlStr: string): void {
  const trimmed = urlStr.trim();
  const prodUrl = (process.env.DATABASE_URL ?? '').trim();

  if (!trimmed) {
    throw new Error('NOT EXECUTED: TEST_DATABASE_URL is not set (refusing to fall back to DATABASE_URL).');
  }
  if (prodUrl && trimmed === prodUrl) {
    throw new Error('REFUSED: TEST_DATABASE_URL matches DATABASE_URL. Provide a separate disposable database.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('REFUSED: TEST_DATABASE_URL is not a valid PostgreSQL connection URI.');
  }

  const target = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
  if (
    target !== '127.0.0.1/project1_disposable_test' ||
    parsed.port !== '5433' ||
    parsed.protocol !== 'postgresql:' ||
    parsed.search ||
    parsed.hash ||
    parsed.username !== 'project1_test'
  ) {
    throw new Error(
      `REFUSED: TEST_DATABASE_URL must be postgresql://project1_test:<pass>@127.0.0.1:5433/project1_disposable_test (got ${parsed.hostname}:${parsed.port}${parsed.pathname}).`
    );
  }
}

/**
 * Ensures live provider API keys are never inherited into isolated integration tests.
 */
export function stripProductionProviderSecrets(env: NodeJS.ProcessEnv): void {
  const sensitiveKeys = [
    'DATABASE_URL',
    'SQL_HOST',
    'SQL_USER',
    'SQL_PASSWORD',
    'SQL_DB_NAME',
    'CLOUDFLARE_API_TOKEN',
    'CLOUDFLARE_ACCOUNT_ID',
    'GROQ_API_KEY',
    'A8_API_KEY',
    'BIVIA_TOKENS',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'BYOK_ENCRYPTION_KEY',
    'GOOGLE_APPLICATION_CREDENTIALS',
  ];
  for (const key of sensitiveKeys) {
    delete env[key];
  }
}

function readBodyText(init?: RequestInit): string {
  if (!init?.body) return '';
  if (typeof init.body === 'string') return init.body;
  if (init.body instanceof Uint8Array) return Buffer.from(init.body).toString('utf8');
  return '[non-text-body]';
}

function resolveRequestUrl(input: RequestInfo | URL): URL {
  if (input instanceof URL) return input;
  if (typeof input === 'string') return new URL(input);
  return new URL(input.url);
}

function isStrictLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    );
  } catch {
    return false;
  }
}

/**
 * Installs a fail-closed globalThis.fetch guard.
 * Any outbound request that does not match an explicit mock handler or strict
 * allowed loopback origin throws immediately and is logged as blocked.
 */
export function installOutboundNetworkGuard(
  options: InstallOutboundNetworkGuardOptions = {}
): OutboundNetworkGuardHandle {
  const originalFetch = globalThis.fetch;
  const blockedAttempts: BlockedFetchAttempt[] = [];
  const mockedCalls: MockedFetchCall[] = [];
  const allowedOrigins = new Set<string>();

  for (const origin of options.allowLoopbackOrigins ?? []) {
    if (!isStrictLoopbackOrigin(origin)) {
      throw new Error(`Refusing to allow non-loopback origin in outbound network guard: ${origin}`);
    }
    allowedOrigins.add(new URL(origin).origin);
  }

  const handlers = options.mockHandlers ?? [];
  let active = true;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    let parsedUrl: URL;
    try {
      parsedUrl = resolveRequestUrl(input);
    } catch {
      const attempt: BlockedFetchAttempt = {
        url: String(input),
        method,
        timestampIso: new Date().toISOString(),
      };
      blockedAttempts.push(attempt);
      options.onBlockedAttempt?.(attempt);
      throw new Error(`OUTBOUND_NETWORK_BLOCKED: Unparseable request URL: ${attempt.url}`);
    }

    // 1. Check explicit mock handlers first
    for (const handler of handlers) {
      if (handler.match(parsedUrl, init)) {
        const bodyText = readBodyText(init);
        const record: MockedFetchCall = {
          url: parsedUrl.toString(),
          host: parsedUrl.hostname,
          method,
          bodyText,
          timestampIso: new Date().toISOString(),
          handlerName: handler.name,
        };
        mockedCalls.push(record);
        options.onMockedCall?.(record);
        return await handler.respond(parsedUrl, init, bodyText);
      }
    }

    // 2. Allow only explicitly registered loopback origins (for hitting the local test server)
    if (allowedOrigins.has(parsedUrl.origin)) {
      return await originalFetch(input, init);
    }

    // 3. Fail closed for everything else
    const attempt: BlockedFetchAttempt = {
      url: parsedUrl.toString(),
      method,
      timestampIso: new Date().toISOString(),
    };
    blockedAttempts.push(attempt);
    options.onBlockedAttempt?.(attempt);
    throw new Error(
      `OUTBOUND_NETWORK_BLOCKED: Unexpected live outbound request blocked (${method} ${parsedUrl.origin}${parsedUrl.pathname})`
    );
  }) as typeof fetch;

  return {
    uninstall: () => {
      if (active) {
        active = false;
        globalThis.fetch = originalFetch;
      }
    },
    getBlockedAttempts: () => [...blockedAttempts],
    getMockedCalls: () => [...mockedCalls],
    resetRecords: () => {
      blockedAttempts.length = 0;
      mockedCalls.length = 0;
    },
  };
}

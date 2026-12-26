import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  assertDisposableTestDatabaseUrl,
  installOutboundNetworkGuard,
  stripProductionProviderSecrets,
} from './outboundNetworkGuard.ts';
import { refinePromptLocally } from '../src/shared/intelligence/localRefiner.ts';
import { detectScriptInfo } from '../src/shared/intelligence/multilingual.ts';
import { computeAdaptiveMaxOutputTokens } from '../src/server/ai/providerRouter.ts';

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(relPath), 'utf8');
}

// ---------------------------------------------------------------------------
// 1. Stage 2A.7J preservation & zero auth bypass invariant
// ---------------------------------------------------------------------------
test('Stage 2A.7K: preserves all 8 Stage 2A.7J test/fixture files and real auth enforcement', () => {
  const stage2a7jFiles = [
    'tests/disposablePostgres.ts',
    'tests/stage2a7j-production-postgres.test.ts',
    'tests/stage2a2-knowledge-integration.test.ts',
    'tests/stage2a3-multilingual-context.test.ts',
    'tests/stage2a5-multi-provider-router.test.ts',
    'tests/stage2a51-reliability-recovery.test.ts',
    'tests/stage2a52-transparency-output-constraints.test.ts',
    'tests/stage2a7f-postgres-integration.test.ts',
  ];
  for (const rel of stage2a7jFiles) {
    assert.ok(fs.existsSync(path.resolve(rel)), `Missing preserved Stage 2A.7J file: ${rel}`);
  }

  // Ensure production auth has zero bypasses
  const authSrc = readSrc('src/middleware/auth.ts');
  assert.ok(authSrc.includes('adminAuth.verifyIdToken(token)'), 'Production auth must call Firebase verifyIdToken');
  assert.ok(!authSrc.includes('syn.'), 'Production auth must never accept synthetic test tokens');
  assert.ok(!authSrc.includes('STAGE2A7K'), 'Production auth must have zero test hooks');
});

// ---------------------------------------------------------------------------
// 2. Shared fail-closed outbound network guard & disposable DB URL enforcement
// ---------------------------------------------------------------------------
test('Stage 2A.7K: outboundNetworkGuard blocks live fetches, routes mocks, and restores globalThis.fetch', async () => {
  const originalFetch = globalThis.fetch;
  const guard = installOutboundNetworkGuard({
    mockHandlers: [
      {
        name: 'mock_cf',
        match: (url) => url.hostname === 'api.cloudflare.com',
        respond: () => Response.json({ ok: true, mocked: true }),
      },
    ],
  });

  try {
    // Mocked handler succeeds with zero network access
    const mockedRes = await fetch('https://api.cloudflare.com/client/v4/test');
    assert.equal(mockedRes.status, 200);
    assert.deepEqual(await mockedRes.json(), { ok: true, mocked: true });
    assert.equal(guard.getMockedCalls().length, 1);

    // Unmocked live URL fails closed immediately
    await assert.rejects(
      fetch('https://example.com/unexpected-live-call'),
      /OUTBOUND_NETWORK_BLOCKED/
    );
    assert.equal(guard.getBlockedAttempts().length, 1);

    // Non-loopback origin allowlist is rejected
    assert.throws(
      () => installOutboundNetworkGuard({ allowLoopbackOrigins: ['https://api.openai.com'] }),
      /non-loopback/
    );
  } finally {
    guard.uninstall();
  }

  assert.equal(globalThis.fetch, originalFetch, 'globalThis.fetch must be restored cleanly after uninstall()');
});

test('Stage 2A.7K: assertDisposableTestDatabaseUrl rejects unsafe URIs and never falls back to DATABASE_URL', () => {
  const prevProd = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://project1_test:secret@127.0.0.1:5433/project1_disposable_test';

  try {
    assert.throws(() => assertDisposableTestDatabaseUrl(''), /NOT EXECUTED/);
    assert.throws(
      () => assertDisposableTestDatabaseUrl('postgresql://project1_test:secret@127.0.0.1:5433/project1_disposable_test'),
      /matches DATABASE_URL/
    );
    delete process.env.DATABASE_URL;

    assert.throws(
      () => assertDisposableTestDatabaseUrl('postgresql://user:pass@prod.db.internal:5432/app'),
      /REFUSED/
    );
    assert.throws(
      () => assertDisposableTestDatabaseUrl('postgresql://project1_test:pass@127.0.0.1:5432/project1_disposable_test'),
      /REFUSED/
    );
    assert.throws(
      () => assertDisposableTestDatabaseUrl('postgresql://project1_test:pass@127.0.0.1:5433/other_db'),
      /REFUSED/
    );
    assert.throws(
      () => assertDisposableTestDatabaseUrl('postgresql://project1_test:pass@127.0.0.1:5433/project1_disposable_test?sslmode=disable'),
      /REFUSED/
    );

    // Valid strictly disposable URI passes
    assert.doesNotThrow(() =>
      assertDisposableTestDatabaseUrl('postgresql://project1_test:disposable@127.0.0.1:5433/project1_disposable_test')
    );

    // Secret stripping removes all production provider keys
    const fakeEnv: NodeJS.ProcessEnv = {
      DATABASE_URL: 'x',
      CLOUDFLARE_API_TOKEN: 'x',
      GROQ_API_KEY: 'x',
      A8_API_KEY: 'x',
      BIVIA_TOKENS: 'x',
      KEEP_ME: 'ok',
    };
    stripProductionProviderSecrets(fakeEnv);
    assert.equal(fakeEnv.DATABASE_URL, undefined);
    assert.equal(fakeEnv.CLOUDFLARE_API_TOKEN, undefined);
    assert.equal(fakeEnv.GROQ_API_KEY, undefined);
    assert.equal(fakeEnv.A8_API_KEY, undefined);
    assert.equal(fakeEnv.BIVIA_TOKENS, undefined);
    assert.equal(fakeEnv.KEEP_ME, 'ok');
  } finally {
    if (prevProd === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevProd;
  }
});

// ---------------------------------------------------------------------------
// 3. Browser-local refinement (English, Tamil, mixed, already-clear)
// ---------------------------------------------------------------------------
test('Stage 2A.7K UX: browser-local refinement handles English, Tamil, mixed Tamil-English, and already-clear prompts with zero network calls', () => {
  const guard = installOutboundNetworkGuard();
  try {
    // English vague prompt is refined locally
    const en = refinePromptLocally('write email to boss about leave', {
      strategyOverride: 'auto',
      targetProfileId: 'auto',
    });
    assert.ok(en.improvedPrompt.length > 0);
    assert.ok(en.explanation.length > 0);

    // Already-clear, self-contained prompt remains unchanged (zero unnecessary token burn)
    const clearPrompt = 'Translate "Hello, how are you?" into Spanish.';
    const alreadyClear = refinePromptLocally(clearPrompt, {
      strategyOverride: 'auto',
      targetProfileId: 'auto',
    });
    assert.ok(
      alreadyClear.isNoChange && alreadyClear.improvedPrompt.trim() === clearPrompt.trim(),
      'Already-clear prompt should remain unchanged locally'
    );

    // Pure Tamil prompt preserves Tamil script
    const taPrompt = 'ஒரு நல்ல வணிக மின்னஞ்சலை எழுதவும். தெளிவான தலைப்பு மற்றும் முக்கிய குறிப்புகளை சேர்க்கவும்.';
    assert.equal(detectScriptInfo(taPrompt).script, 'ta');
    const taRes = refinePromptLocally(taPrompt, { strategyOverride: 'auto' });
    assert.equal(detectScriptInfo(taRes.improvedPrompt).script === 'ta' || /[\u0B80-\u0BFF]/.test(taRes.improvedPrompt), true);

    // Mixed Tamil-English prompt preserves Tamil script & technical English terms
    const mixedPrompt = 'எனக்கு ஒரு React login form validation code எழுது. Email மற்றும் password checks வேண்டும்.';
    assert.equal(detectScriptInfo(mixedPrompt).script, 'mixed_ta_en');
    const mixedRes = refinePromptLocally(mixedPrompt, { strategyOverride: 'auto' });
    assert.ok(/[\u0B80-\u0BFF]/.test(mixedRes.improvedPrompt), 'Mixed refinement must preserve Tamil characters');
    assert.ok(/React|email|password/i.test(mixedRes.improvedPrompt), 'Mixed refinement must preserve English technical terms');

    assert.equal(guard.getBlockedAttempts().length, 0);
    assert.equal(guard.getMockedCalls().length, 0);
  } finally {
    guard.uninstall();
  }
});

// ---------------------------------------------------------------------------
// 4. Customer UX, IME composition, accessibility, mobile responsiveness, efficiency
// ---------------------------------------------------------------------------
test('Stage 2A.7K UX: IME composition, search a11y, Prompt History, honest empty states, mobile layout & local-first defaults', () => {
  const home = readSrc('src/components/pages/HomePage.tsx');
  // Local refinement remains available after exhausting AI-assisted refinements
  assert.ok(home.includes('AI-assisted refinements'));
  assert.ok(home.includes('Local refinement remains available'));
  assert.ok(home.includes('<details'));
  // IME composition guard prevents premature submit during Tamil/CJK composition
  assert.ok(home.includes('isComposingRef'), 'HomePage must track IME composition');
  assert.ok(home.includes('onCompositionStart') || home.includes('isComposingRef.current = true'));
  assert.ok(home.includes('onCompositionEnd') || home.includes('isComposingRef.current = false'));
  assert.ok(home.includes('nativeIsposing') || home.includes('e.nativeEvent.isComposing'));
  // Responsive mobile layout classes present
  assert.ok(home.includes('sm:') && home.includes('max-w-'), 'HomePage must keep responsive mobile layout classes');

  const sidebar = readSrc('src/components/layout/Sidebar.tsx');
  assert.ok(sidebar.includes('Prompt History'));
  assert.ok(sidebar.includes('recentChats') && sidebar.includes('.length > 0'));

  const app = readSrc('src/App.tsx');
  assert.ok(app.includes('aria-label="Search workspace pages and tools"'));
  assert.ok(app.includes('ArrowDown') && app.includes('ArrowUp') && app.includes('Escape'));
  assert.ok(app.includes('lastFocusedBeforeSearchRef'));

  const usage = readSrc('src/components/pages/UsageIntelligencePage.tsx');
  assert.ok(usage.toLowerCase().includes('measured'));
  assert.ok(usage.toLowerCase().includes('estimated'));
  assert.ok(usage.toLowerCase().includes('unavailable'));

  const adminApi = readSrc('src/components/settings/AdminApiManagementSection.tsx');
  assert.ok(adminApi.includes('dispatchStatus') && adminApi.includes('decidingReason'));
  const adminConsole = readSrc('src/components/pages/AdminConsolePage.tsx');
  assert.ok(adminConsole.includes('Dispatch eligible') && adminConsole.includes('Dispatch blocked'));
});

test('Stage 2A.7K Efficiency: adaptive output budgets, compact instructions, safe env defaults, and honest reporting', () => {
  const shortBudget = computeAdaptiveMaxOutputTokens('Short task', 900);
  const longBudget = computeAdaptiveMaxOutputTokens('word '.repeat(500), 900);
  assert.ok(shortBudget < longBudget, 'Adaptive output budget must scale down for shorter prompts');
  assert.ok(longBudget <= 900, 'Adaptive output budget must never exceed provider cap');

  const envExample = readSrc('.env.example');
  assert.ok(envExample.includes('DURABLE_ACCOUNTING_ENABLED=false'));
  assert.ok(envExample.includes('BIVIA_ENABLED=false'));
  assert.ok(envExample.includes('ALLOW_INTERNAL_CAP_FALLBACK=false'));
  assert.ok(envExample.includes('MANAGED_AI_FREE_ONLY=true'));

  const routerSrc = readSrc('src/server/ai/providerRouter.ts');
  assert.ok(routerSrc.includes('released_before_send'));
  assert.ok(routerSrc.includes('validateExternalRefinementOutput') || routerSrc.includes('validation_rejected'));
});

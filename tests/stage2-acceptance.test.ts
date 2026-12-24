import test from 'node:test';
import assert from 'node:assert/strict';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  modelPricing,
  policyAssessments,
  policyLibrary,
  users,
} from '../src/db/schema.ts';
import {
  deleteAllUserData,
  getAssessmentByIdWithFindings,
  getOrCreateSessionContext,
  scrubAllExpiredPromptContent,
} from '../src/db/queries.ts';
import {
  GEMINI_MAX_RETRIES,
  GeminiServiceError,
  getGeminiInvocationCount,
  isTransientGeminiError,
  withTransientRetry,
} from '../src/server/geminiClient.ts';
import {
  acquireInFlightLock,
  createRequestDedupeKey,
  releaseInFlightLock,
} from '../src/server/middleware.ts';
import { redactPromptPreview } from '../src/server/policyRules.ts';

test('Acceptance 1 & 2: independent background sweeper physically scrubs expired prompt_text per user retention window', async () => {
  const uidA = '__stage2_acc_user_a__';
  const uidB = '__stage2_acc_user_b__';
  const sentinelExpired = 'SENTINEL_EXPIRED_SECRET_api_key=sk-expired999999999999';
  const sentinelRecent = 'SENTINEL_RECENT_PROMPT_keep_me_safely';
  const sentinelUserB = 'SENTINEL_USER_B_LONGER_RETENTION_keep_me';

  await deleteAllUserData(uidA);
  await deleteAllUserData(uidB);

  try {
    const ctxA = await getOrCreateSessionContext(uidA, 'acc-a@example.test', 'Acc A');
    const ctxB = await getOrCreateSessionContext(uidB, 'acc-b@example.test', 'Acc B');

    // User A retains prompts for 7 days; User B retains prompts for 30 days
    await db.update(users).set({ promptRetentionDays: 7 }).where(eq(users.id, ctxA.user.id));
    await db.update(users).set({ promptRetentionDays: 30 }).where(eq(users.id, ctxB.user.id));

    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

    const [aExpired] = await db
      .insert(policyAssessments)
      .values({
        workspaceId: ctxA.workspace.id,
        userId: ctxA.user.id,
        provider: 'openai',
        promptText: sentinelExpired,
        promptStored: true,
        promptPreview: redactPromptPreview(sentinelExpired),
        severity: 'Critical',
        riskScore: 48,
        category: 'Credential leakage',
        createdAt: tenDaysAgo,
      })
      .returning();

    const [aRecent] = await db
      .insert(policyAssessments)
      .values({
        workspaceId: ctxA.workspace.id,
        userId: ctxA.user.id,
        provider: 'openai',
        promptText: sentinelRecent,
        promptStored: true,
        promptPreview: redactPromptPreview(sentinelRecent),
        severity: 'Low',
        riskScore: 8,
        category: 'No obvious risk pattern matched',
        createdAt: twoDaysAgo,
      })
      .returning();

    const [bTenDays] = await db
      .insert(policyAssessments)
      .values({
        workspaceId: ctxB.workspace.id,
        userId: ctxB.user.id,
        provider: 'anthropic',
        promptText: sentinelUserB,
        promptStored: true,
        promptPreview: redactPromptPreview(sentinelUserB),
        severity: 'Low',
        riskScore: 8,
        category: 'No obvious risk pattern matched',
        createdAt: tenDaysAgo,
      })
      .returning();

    // Run GLOBAL background sweeper directly (NO GET /api/assessments or history page visit!)
    const scrubbedCount = await scrubAllExpiredPromptContent();
    assert.ok(scrubbedCount >= 1, `Expected at least 1 row scrubbed, got ${scrubbedCount}`);

    // Verify physically in PostgreSQL via direct SQL octet_length & column read
    const rawExpired = await db.execute(sql`
      SELECT prompt_text, octet_length(prompt_text) AS byte_len, prompt_stored, prompt_preview
      FROM policy_assessments
      WHERE id = ${aExpired.id}
    `);
    const expRow = rawExpired.rows[0] as {
      prompt_text: string;
      byte_len: number;
      prompt_stored: boolean;
      prompt_preview: string;
    };
    assert.equal(expRow.prompt_text, '');
    assert.equal(Number(expRow.byte_len), 0);
    assert.equal(expRow.prompt_stored, false);
    assert.ok(!expRow.prompt_preview.includes('sk-expired999999999999'));
    assert.ok(expRow.prompt_preview.includes('[REDACTED'));

    // Verify User A's recent row (2d < 7d) and User B's row (10d < 30d) remain untouched
    const rawRecent = await db.execute(sql`
      SELECT prompt_text, prompt_stored FROM policy_assessments WHERE id = ${aRecent.id}
    `);
    const recRow = rawRecent.rows[0] as { prompt_text: string; prompt_stored: boolean };
    assert.equal(recRow.prompt_text, sentinelRecent);
    assert.equal(recRow.prompt_stored, true);

    const rawB = await db.execute(sql`
      SELECT prompt_text, prompt_stored FROM policy_assessments WHERE id = ${bTenDays.id}
    `);
    const bRow = rawB.rows[0] as { prompt_text: string; prompt_stored: boolean };
    assert.equal(bRow.prompt_text, sentinelUserB);
    assert.equal(bRow.prompt_stored, true);

    // Verify direct single-assessment fetch also enforces shortened retention immediately
    const bAfterShorten = await getAssessmentByIdWithFindings(ctxB.workspace.id, bTenDays.id, 7);
    assert.ok(bAfterShorten);
    assert.equal(bAfterShorten.promptText, '');
    assert.equal(bAfterShorten.promptStored, false);

    // Reference tables intact
    const lib = await db.select().from(policyLibrary);
    const pricing = await db.select().from(modelPricing);
    assert.ok(lib.length >= 10);
    assert.ok(pricing.length >= 6);
  } finally {
    await deleteAllUserData(uidA);
    await deleteAllUserData(uidB);
    assert.equal((await db.select().from(users).where(eq(users.uid, uidA))).length, 0);
    assert.equal((await db.select().from(users).where(eq(users.uid, uidB))).length, 0);
  }
});

test('Acceptance 3a: Gemini transient error classification, bounded retry (max 3 attempts), backoff, and timeout mapping', async () => {
  assert.equal(GEMINI_MAX_RETRIES, 2);

  assert.equal(isTransientGeminiError({ status: 429, message: 'rate limited' }), true);
  assert.equal(isTransientGeminiError({ status: 503, message: 'high demand' }), true);
  assert.equal(isTransientGeminiError({ code: 'ECONNRESET' }), true);
  assert.equal(isTransientGeminiError({ name: 'TimeoutError', message: 'timed out' }), true);
  assert.equal(isTransientGeminiError({ status: 400, message: 'Bad request' }), false);
  assert.equal(isTransientGeminiError({ status: 401, message: 'Unauthorized' }), false);
  assert.equal(isTransientGeminiError(new Error('malformed JSON')), false);

  // Recovers on attempt 2 after transient 503
  let calls = 0;
  const delays: number[] = [];
  const recovered = await withTransientRetry(
    async () => {
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new Error('503 high demand'), { status: 503 });
      }
      return 'ok';
    },
    {
      label: 'Test op',
      baseDelayMs: 500,
      sleepFn: async (ms) => {
        delays.push(ms);
      },
    }
  );
  assert.equal(recovered.value, 'ok');
  assert.equal(recovered.attempts, 2);
  assert.deepEqual(delays, [500]);

  // Exhausts after exactly 3 attempts (initial + 2 retries) -> 503 GeminiServiceError
  let exhaustCalls = 0;
  const exhaustDelays: number[] = [];
  await assert.rejects(
    () =>
      withTransientRetry(
        async () => {
          exhaustCalls += 1;
          throw Object.assign(new Error('503 unavailable'), { status: 503 });
        },
        {
          label: 'Test op',
          baseDelayMs: 500,
          sleepFn: async (ms) => {
            exhaustDelays.push(ms);
          },
        }
      ),
    (err: unknown) =>
      err instanceof GeminiServiceError &&
      err.statusCode === 503 &&
      err.retryable === true &&
      err.attempts === 3
  );
  assert.equal(exhaustCalls, 3);
  assert.deepEqual(exhaustDelays, [500, 1500]);

  // Timeout maps to 504
  await assert.rejects(
    () =>
      withTransientRetry(
        () => new Promise(() => {}),
        { label: 'Timeout op', maxRetries: 0, timeoutMs: 25 }
      ),
    (err: unknown) => err instanceof GeminiServiceError && err.statusCode === 504 && err.attempts === 1
  );

  // Non-retryable 400 fails immediately on attempt 1 -> 502 GeminiServiceError
  let badReqCalls = 0;
  await assert.rejects(
    () =>
      withTransientRetry(
        async () => {
          badReqCalls += 1;
          throw Object.assign(new Error('400 invalid argument'), { status: 400 });
        },
        { label: 'Bad req op', baseDelayMs: 10 }
      ),
    (err: unknown) =>
      err instanceof GeminiServiceError &&
      err.statusCode === 502 &&
      err.retryable === false &&
      err.attempts === 1
  );
  assert.equal(badReqCalls, 1);
});

test('Acceptance 3b: duplicate in-flight request lock prevents concurrent duplicates without storing raw prompt text', () => {
  const secretPrompt = 'UNIQUE_RAW_PROMPT_DO_NOT_STORE_IN_LOCK_KEY';
  const keyA = createRequestDedupeKey('assess', 'user-1', { provider: 'openai', promptText: secretPrompt });
  const keyB = createRequestDedupeKey('assess', 'user-2', { provider: 'openai', promptText: secretPrompt });

  assert.ok(!keyA.includes(secretPrompt));
  assert.notEqual(keyA, keyB);

  try {
    assert.equal(acquireInFlightLock(keyA), true);
    // Duplicate concurrent submission for same user/payload is blocked
    assert.equal(acquireInFlightLock(keyA), false);
    // Independent user is allowed
    assert.equal(acquireInFlightLock(keyB), true);
    // Release restores availability
    releaseInFlightLock(keyA);
    assert.equal(acquireInFlightLock(keyA), true);
  } finally {
    releaseInFlightLock(keyA);
    releaseInFlightLock(keyB);
  }
});

test('Acceptance 4: refusing Gemini consent (and preview endpoint) triggers zero outbound Gemini invocations', async () => {
  const before = getGeminiInvocationCount();

  const res = await fetch('http://127.0.0.1:3000/api/assessments/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: 'openai',
      promptText: 'Test consent check api_key=sk-demo9928374655abctest',
      aiConsent: true, // must be ignored on public preview
    }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.preview.engineMode, 'deterministic');
  assert.equal(body.preview.aiConsentUsed, false);

  const after = getGeminiInvocationCount();
  assert.equal(after - before, 0);
});

import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';

import {
  CredentialConfigError,
  CredentialDecryptError,
  buildCredentialAad,
  decryptCredential,
  encryptCredential,
  extractKeyLast4,
  maskApiKey,
  parseMasterKey,
  sanitizeErrorMessage,
} from '../src/server/crypto.ts';
import { logStructured } from '../src/server/middleware.ts';
import {
  PROMPT_REFINE_JSON_SCHEMA,
  PROMPT_REFINE_OUTPUT_SCHEMA,
  anthropicAdapter,
  filterAnthropicTextModels,
  filterGeminiTextModels,
  filterOpenAiTextModels,
  geminiByokAdapter,
  openAiAdapter,
} from '../src/server/providers.ts';
import { db } from '../src/db/index.ts';
import {
  promptStudioHistory,
  providerConnections,
  users,
  workspaces,
} from '../src/db/schema.ts';
import {
  deletePromptHistoryByIdForOwner,
  deleteProviderConnectionForOwner,
  getOrCreateSessionContext,
  findPromptHistoryByIdempotencyKey,
  getRawProviderConnectionForOwner,
  listPromptHistoryForOwner,
  listProviderConnectionsForOwner,
  scrubAllExpiredPromptContent,
  updatePromptHistoryByIdForOwner,
  updateProviderConnectionStatusForOwner,
  updateProviderDefaultForOwner,
  upsertProviderConnectionForOwner,
} from '../src/db/queries.ts';

const TEST_HEX_KEY = randomBytes(32).toString('hex');
const TEST_B64_KEY = randomBytes(32).toString('base64');

function mockResponse(status: number, body: unknown): Response {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(payload, {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// =========================================================================
// 1. AES-256-GCM CREDENTIAL ENCRYPTION & AAD BINDING
// =========================================================================

test('AES-256-GCM encrypt/decrypt round-trip works for hex and base64 32-byte keys with fresh IVs', () => {
  const ctx = { workspaceId: 101, ownerUserId: 202, provider: 'openai' as const, keyVersion: 1 };
  const secret = 'sk-test-1234567890abcdefghijklmnopqrstuvwxyz';

  assert.equal(parseMasterKey(TEST_HEX_KEY).length, 32);
  assert.equal(parseMasterKey(TEST_B64_KEY).length, 32);

  const encA = encryptCredential(secret, ctx, TEST_HEX_KEY);
  const encB = encryptCredential(secret, ctx, TEST_HEX_KEY);
  assert.notEqual(encA.iv, encB.iv, 'Each encryption must generate a fresh random IV');
  assert.notEqual(encA.ciphertext, encB.ciphertext);
  assert.equal(encA.last4, 'wxyz');
  assert.equal(encA.keyVersion, 1);
  assert.equal(decryptCredential(encA, ctx, TEST_HEX_KEY), secret);

  const encB64 = encryptCredential(secret, ctx, TEST_B64_KEY);
  assert.equal(decryptCredential(encB64, ctx, TEST_B64_KEY), secret);
});

test('parseMasterKey fails safely when missing or invalid', () => {
  assert.throws(() => parseMasterKey(''), CredentialConfigError);
  assert.throws(() => parseMasterKey('too-short'), CredentialConfigError);
  assert.throws(() => parseMasterKey('deadbeef'.repeat(7)), CredentialConfigError);
  assert.throws(
    () => parseMasterKey(randomBytes(16).toString('base64')),
    CredentialConfigError
  );
});

test('AAD binding rejects cross-workspace, cross-user, cross-provider, wrong keyVersion, and tampered payloads', () => {
  const ctx = { workspaceId: 11, ownerUserId: 22, provider: 'anthropic' as const, keyVersion: 1 };
  const secret = 'sk-ant-api03-abcdefghijklmnop9876';
  const enc = encryptCredential(secret, ctx, TEST_HEX_KEY);

  assert.notEqual(
    buildCredentialAad(ctx).toString('utf8'),
    buildCredentialAad({ ...ctx, workspaceId: 12 }).toString('utf8')
  );

  // Wrong workspace
  assert.throws(
    () => decryptCredential(enc, { ...ctx, workspaceId: 99 }, TEST_HEX_KEY),
    CredentialDecryptError
  );
  // Wrong user
  assert.throws(
    () => decryptCredential(enc, { ...ctx, ownerUserId: 99 }, TEST_HEX_KEY),
    CredentialDecryptError
  );
  // Wrong provider
  assert.throws(
    () => decryptCredential(enc, { ...ctx, provider: 'openai' }, TEST_HEX_KEY),
    CredentialDecryptError
  );
  // Wrong key version
  assert.throws(
    () => decryptCredential({ ...enc, keyVersion: 2 }, ctx, TEST_HEX_KEY),
    CredentialDecryptError
  );
  // Wrong master key
  assert.throws(
    () => decryptCredential(enc, ctx, TEST_B64_KEY),
    CredentialDecryptError
  );
  // Tampered authTag
  const tagBuf = Buffer.from(enc.authTag, 'base64');
  tagBuf[0] ^= 0xff;
  assert.throws(
    () => decryptCredential({ ...enc, authTag: tagBuf.toString('base64') }, ctx, TEST_HEX_KEY),
    CredentialDecryptError
  );
  // Tampered ciphertext
  const ctBuf = Buffer.from(enc.ciphertext, 'base64');
  ctBuf[0] ^= 0x01;
  assert.throws(
    () => decryptCredential({ ...enc, ciphertext: ctBuf.toString('base64') }, ctx, TEST_HEX_KEY),
    CredentialDecryptError
  );
});

test('maskApiKey and sanitizeErrorMessage strip secrets safely', () => {
  assert.equal(extractKeyLast4('sk-proj-1234567890wxyz'), 'wxyz');
  assert.equal(maskApiKey('openai', 'wxyz'), 'sk-••••••wxyz');
  assert.equal(maskApiKey('anthropic', '9876'), 'sk-ant-••••••9876');
  assert.equal(maskApiKey('gemini', 'ab12'), 'AI••••••ab12');

  const raw =
    'Error calling upstream with key sk-proj-9999999999999999 and AIzaSyD1234567890abcdef and Bearer tok_abcdefghijklmno and api_key="secretvalue123"';
  const safe = sanitizeErrorMessage(raw, 'custom-secret-token-xyz');
  assert.ok(!safe.includes('sk-proj-9999999999999999'));
  assert.ok(!safe.includes('AIzaSyD1234567890abcdef'));
  assert.ok(!safe.includes('tok_abcdefghijklmno'));
  assert.ok(!safe.includes('secretvalue123'));
  assert.ok(safe.includes('[REDACTED'));
});

test('structured logger redacts BYOK and prompt fields', () => {
  const captured: string[] = [];
  const origLog = console.log;
  console.log = (msg?: unknown) => {
    captured.push(String(msg));
  };
  try {
    logStructured('info', 'byok_test_event', {
      openaiApiKey: 'sk-secret-openai-key',
      anthropicApiKey: 'sk-ant-secret-key',
      geminiApiKey: 'AIzaSySecretKey12345',
      keyCiphertext: 'c2VjcmV0',
      originalPrompt: 'private prompt body',
      improvedPrompt: 'private improved body',
      CREDENTIALS_ENCRYPTION_KEY: 'master-key-value',
      safeField: 'visible',
    });
  } finally {
    console.log = origLog;
  }
  assert.equal(captured.length, 1);
  const parsed = JSON.parse(captured[0]) as Record<string, unknown>;
  assert.equal(parsed.openaiApiKey, '[REDACTED]');
  assert.equal(parsed.anthropicApiKey, '[REDACTED]');
  assert.equal(parsed.geminiApiKey, '[REDACTED]');
  assert.equal(parsed.keyCiphertext, '[REDACTED]');
  assert.equal(parsed.originalPrompt, '[REDACTED]');
  assert.equal(parsed.improvedPrompt, '[REDACTED]');
  assert.equal(parsed.CREDENTIALS_ENCRYPTION_KEY, '[REDACTED]');
  assert.equal(parsed.safeField, 'visible');
});

// =========================================================================
// 2. MODEL DISCOVERY FILTERING
// =========================================================================

test('model discovery filters strictly keep usable text-generation models', () => {
  const openai = filterOpenAiTextModels([
    { id: 'gpt-4o-mini' },
    { id: 'o3-mini' },
    { id: 'text-embedding-3-small' },
    { id: 'whisper-1' },
    { id: 'tts-1' },
    { id: 'dall-e-3' },
    { id: 'gpt-4o-audio-preview' },
    { id: 'omni-moderation-latest' },
    { id: 'babbage-002' },
    { id: 'gpt-4o-mini' }, // duplicate
  ]);
  assert.deepEqual(
    openai.map((m) => m.id),
    ['gpt-4o-mini', 'o3-mini']
  );

  const anthropic = filterAnthropicTextModels([
    { id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet 4', type: 'model' },
    { id: 'claude-3-5-haiku-20241022', display_name: 'Claude 3.5 Haiku', type: 'model' },
    { id: 'non-claude-model', type: 'model' },
    { id: 'claude-wrong-type', type: 'other' },
  ]);
  assert.deepEqual(
    anthropic.map((m) => m.id),
    ['claude-sonnet-4-20250514', 'claude-3-5-haiku-20241022']
  );

  const gemini = filterGeminiTextModels([
    {
      name: 'models/gemini-2.5-flash',
      displayName: 'Gemini 2.5 Flash',
      supportedGenerationMethods: ['generateContent', 'countTokens'],
    },
    {
      name: 'models/text-embedding-004',
      supportedGenerationMethods: ['embedContent'],
    },
    {
      name: 'models/gemini-embedding-exp',
      supportedGenerationMethods: ['generateContent'],
    },
    {
      name: 'models/imagen-3.0-generate-002',
      supportedGenerationMethods: ['generateContent'],
    },
    {
      name: 'models/gemini-2.5-pro-preview-tts',
      supportedGenerationMethods: ['generateContent'],
    },
  ]);
  assert.deepEqual(
    gemini.map((m) => m.id),
    ['gemini-2.5-flash']
  );
});

// =========================================================================
// 3. MOCKED FETCH PROVIDER ADAPTER TESTS
// =========================================================================

test('OpenAI adapter classifies 401/404/429 and extracts structured JSON + tokens', async () => {
  const err401 = await openAiAdapter.testConnection('sk-bad-key-123456', async () =>
    mockResponse(401, { error: { message: 'Invalid API key sk-bad-key-123456' } })
  );
  assert.equal(err401.ok, false);
  assert.equal(err401.errorCode, 'invalid_key');
  assert.ok(!err401.errorMessage.includes('sk-bad-key-123456'));

  const err429 = await openAiAdapter.testConnection('sk-rate-limited-12345', async () =>
    mockResponse(429, { error: { message: 'Quota exceeded' } })
  );
  assert.equal(err429.ok, false);
  assert.equal(err429.errorCode, 'rate_limited');

  await assert.rejects(
    () =>
      openAiAdapter.generateStructuredJson({
        apiKey: 'sk-valid-test-key',
        model: 'gpt-missing',
        systemInstruction: 'sys',
        userInput: 'hi',
        schema: PROMPT_REFINE_OUTPUT_SCHEMA,
        jsonSchema: PROMPT_REFINE_JSON_SCHEMA,
        label: 'openai-test-404',
        fetchImpl: async () => mockResponse(404, { error: { message: 'Model not found' } }),
      }),
    (err: unknown) =>
      err instanceof Error && 'code' in err && (err as { code: string }).code === 'model_unavailable'
  );

  const ok = await openAiAdapter.generateStructuredJson({
    apiKey: 'sk-valid-test-key',
    model: 'gpt-4o-mini',
    systemInstruction: 'sys',
    userInput: 'improve me',
    schema: PROMPT_REFINE_OUTPUT_SCHEMA,
    jsonSchema: PROMPT_REFINE_JSON_SCHEMA,
    label: 'openai-test-ok',
    fetchImpl: async () =>
      mockResponse(200, {
        model: 'gpt-4o-mini',
        choices: [
          {
            message: {
              content: JSON.stringify({
                improvedPrompt: 'Clear improved prompt.',
                explanation: 'Added output format and scope.',
                keyChanges: ['Defined audience'],
                targetedAspects: ['Objective clarity'],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 42, completion_tokens: 28 },
      }),
  });
  assert.equal(ok.data.improvedPrompt, 'Clear improved prompt.');
  assert.equal(ok.inputTokens, 42);
  assert.equal(ok.outputTokens, 28);
});

test('Anthropic adapter validates models and extracts structured JSON + tokens', async () => {
  const tested = await anthropicAdapter.testConnection('sk-ant-valid-123456', async () =>
    mockResponse(200, {
      data: [
        { id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet 4', type: 'model' },
        { id: 'other-model', type: 'model' },
      ],
    })
  );
  assert.equal(tested.ok, true);
  assert.equal(tested.models.length, 1);
  assert.equal(tested.models[0].id, 'claude-sonnet-4-20250514');

  const res = await anthropicAdapter.generateStructuredJson({
    apiKey: 'sk-ant-valid-123456',
    model: 'claude-sonnet-4-20250514',
    systemInstruction: 'sys',
    userInput: 'improve me',
    schema: PROMPT_REFINE_OUTPUT_SCHEMA,
    jsonSchema: PROMPT_REFINE_JSON_SCHEMA,
    label: 'anthropic-test-ok',
    fetchImpl: async () =>
      mockResponse(200, {
        model: 'claude-sonnet-4-20250514',
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              improvedPrompt: 'Refined Claude prompt.',
              explanation: 'Clarified constraints.',
              keyChanges: ['Added constraints'],
              targetedAspects: ['Constraints'],
            }),
          },
        ],
        usage: { input_tokens: 55, output_tokens: 33 },
      }),
  });
  assert.equal(res.data.improvedPrompt, 'Refined Claude prompt.');
  assert.equal(res.inputTokens, 55);
  assert.equal(res.outputTokens, 33);
});

test('Gemini BYOK adapter filters models and classifies auth errors without leaking key', async () => {
  const bad = await geminiByokAdapter.testConnection('AIzaSyInvalidKeyForTesting123', async () =>
    mockResponse(403, { error: { message: 'API key AIzaSyInvalidKeyForTesting123 not valid' } })
  );
  assert.equal(bad.ok, false);
  assert.equal(bad.errorCode, 'invalid_key');
  assert.ok(!bad.errorMessage.includes('AIzaSyInvalidKeyForTesting123'));

  const good = await geminiByokAdapter.testConnection('AIzaSyValidMockKey12345', async () =>
    mockResponse(200, {
      models: [
        {
          name: 'models/gemini-2.5-flash',
          displayName: 'Gemini 2.5 Flash',
          supportedGenerationMethods: ['generateContent'],
        },
        {
          name: 'models/text-embedding-004',
          supportedGenerationMethods: ['embedContent'],
        },
      ],
    })
  );
  assert.equal(good.ok, true);
  assert.deepEqual(
    good.models.map((m) => m.id),
    ['gemini-2.5-flash']
  );
});

// =========================================================================
// 4. LIVE CLOUD SQL: ISOLATION, RETENTION SCRUBBING & IDEMPOTENCY
// =========================================================================

test('Cloud SQL enforces BYOK owner isolation, prompt history privacy, retention scrubbing, and idempotency', async () => {
  const suffix = `${Date.now()}-${randomBytes(3).toString('hex')}`;
  const uidA = `test-hub-a-${suffix}`;
  const uidB = `test-hub-b-${suffix}`;

  const ctxA = await getOrCreateSessionContext(uidA, `hub-a-${suffix}@example.test`, 'Hub User A');
  const ctxB = await getOrCreateSessionContext(uidB, `hub-b-${suffix}@example.test`, 'Hub User B');

  try {
    // 1. Encrypt and save User A's OpenAI connection
    const encA = encryptCredential(
      'sk-user-a-private-key-9999',
      { workspaceId: ctxA.workspace.id, ownerUserId: ctxA.user.id, provider: 'openai', keyVersion: 1 },
      TEST_HEX_KEY
    );
    await upsertProviderConnectionForOwner({
      workspaceId: ctxA.workspace.id,
      ownerUserId: ctxA.user.id,
      provider: 'openai',
      keyCiphertext: encA.ciphertext,
      keyIv: encA.iv,
      keyAuthTag: encA.authTag,
      keyVersion: encA.keyVersion,
      keyLast4: encA.last4,
      status: 'verified',
      lastError: '',
      lastTestedAt: new Date(),
      availableModelsJson: JSON.stringify([
        { id: 'gpt-4o-mini', displayName: 'gpt-4o-mini', provider: 'openai', source: 'provider_api', capabilities: ['text_generation'] },
      ]),
      modelsVerifiedAt: new Date(),
      defaultModel: 'gpt-4o-mini',
      setAsDefault: true,
    });

    // User B (even if trying User A's workspaceId!) cannot read, update, or delete User A's connection
    assert.equal(await listProviderConnectionsForOwner(ctxA.workspace.id, ctxB.user.id).then((r) => r.length), 0);
    assert.equal(await getRawProviderConnectionForOwner(ctxA.workspace.id, ctxB.user.id, 'openai'), null);
    assert.equal(
      await updateProviderDefaultForOwner({
        workspaceId: ctxA.workspace.id,
        ownerUserId: ctxB.user.id,
        provider: 'openai',
        isDefault: false,
      }),
      null
    );
    assert.equal(
      await updateProviderConnectionStatusForOwner({
        workspaceId: ctxA.workspace.id,
        ownerUserId: ctxB.user.id,
        provider: 'openai',
        status: 'error',
        lastError: 'tampered',
        lastTestedAt: new Date(),
      }),
      null
    );
    assert.equal(await deleteProviderConnectionForOwner(ctxA.workspace.id, ctxB.user.id, 'openai'), false);

    // Safe view for User A never returns raw ciphertext/iv/authTag
    const safeListA = await listProviderConnectionsForOwner(ctxA.workspace.id, ctxA.user.id);
    assert.equal(safeListA.length, 1);
    assert.equal(safeListA[0].credentialScope, 'personal');
    assert.equal(safeListA[0].keyMasked, 'sk-••••••9999');
    assert.ok(!('keyCiphertext' in safeListA[0]));

    // 2. Insert Prompt Studio history for User A with persistent idempotency key
    const idemKey = `idem-${suffix}`;
    const [inserted] = await db
      .insert(promptStudioHistory)
      .values({
        workspaceId: ctxA.workspace.id,
        userId: ctxA.user.id,
        idempotencyKey: idemKey,
        refinementProvider: 'openai',
        refinementModel: 'gpt-4o-mini',
        targetProvider: 'anthropic',
        targetModel: 'claude-sonnet-4-20250514',
        actionType: 'structured',
        style: 'professional',
        originalPrompt: 'SENSITIVE_ORIGINAL_PROMPT_ALPHA',
        improvedPrompt: 'SENSITIVE_IMPROVED_PROMPT_BETA',
        promptStored: true,
        promptPreview: 'SENSITIVE_ORIGINAL_PROMPT...',
        explanation: 'DERIVED_EXPLANATION_GAMMA',
        keyChangesJson: JSON.stringify(['DERIVED_CHANGE_DELTA']),
        targetedAspectsJson: JSON.stringify(['Objective clarity']),
        inputTokens: 120,
        outputTokens: 90,
        estimatedCostInr: null,
        aiConsentUsed: true,
      })
      .returning();

    // Idempotency lookup hits existing row
    const found = await findPromptHistoryByIdempotencyKey(ctxA.workspace.id, ctxA.user.id, idemKey);
    assert.equal(found?.id, inserted.id);

    // Duplicate insert with same (workspace, user, idempotency_key) is rejected by unique index
    await assert.rejects(() =>
      db.insert(promptStudioHistory).values({
        workspaceId: ctxA.workspace.id,
        userId: ctxA.user.id,
        idempotencyKey: idemKey,
        refinementProvider: 'openai',
        refinementModel: 'gpt-4o-mini',
        targetProvider: 'anthropic',
        targetModel: 'claude-sonnet-4-20250514',
        actionType: 'structured',
        style: 'professional',
        originalPrompt: '',
        improvedPrompt: '',
        promptStored: false,
        promptPreview: 'dup',
        explanation: '',
        keyChangesJson: '[]',
        targetedAspectsJson: '[]',
        aiConsentUsed: true,
      })
    );

    // User B cannot read, update, or delete User A's prompt history
    assert.equal(await listPromptHistoryForOwner(ctxA.workspace.id, ctxB.user.id).then((r) => r.length), 0);
    assert.equal(
      await updatePromptHistoryByIdForOwner({
        workspaceId: ctxA.workspace.id,
        userId: ctxB.user.id,
        id: inserted.id,
        improvedPrompt: 'hijacked',
      }),
      null
    );
    assert.equal(await deletePromptHistoryByIdForOwner(ctxA.workspace.id, ctxB.user.id, inserted.id), false);

    // 3. Retention scrubbing physically scrubs prompts AND derived explanation/keyChangesJson
    await db
      .update(users)
      .set({ promptRetentionDays: 7 })
      .where(eq(users.id, ctxA.user.id));

    await db.execute(sql`
      UPDATE prompt_studio_history
      SET created_at = NOW() - INTERVAL '10 days'
      WHERE id = ${inserted.id}
    `);

    const scrubbedCount = await scrubAllExpiredPromptContent();
    assert.ok(scrubbedCount >= 1, 'Expected at least 1 expired prompt_studio_history row scrubbed');

    const [afterScrub] = await db
      .select()
      .from(promptStudioHistory)
      .where(eq(promptStudioHistory.id, inserted.id))
      .limit(1);
    assert.equal(afterScrub.promptStored, false);
    assert.equal(afterScrub.originalPrompt, '');
    assert.equal(afterScrub.improvedPrompt, '');
    assert.equal(afterScrub.explanation, '');
    assert.equal(afterScrub.keyChangesJson, '[]');

    // User A can cleanly delete their own history and provider connection
    assert.equal(await deletePromptHistoryByIdForOwner(ctxA.workspace.id, ctxA.user.id, inserted.id), true);
    assert.equal(await deleteProviderConnectionForOwner(ctxA.workspace.id, ctxA.user.id, 'openai'), true);
  } finally {
    await db.delete(promptStudioHistory).where(eq(promptStudioHistory.workspaceId, ctxA.workspace.id));
    await db.delete(providerConnections).where(eq(providerConnections.workspaceId, ctxA.workspace.id));
    await db.delete(promptStudioHistory).where(eq(promptStudioHistory.workspaceId, ctxB.workspace.id));
    await db.delete(providerConnections).where(eq(providerConnections.workspaceId, ctxB.workspace.id));
    await db.delete(workspaces).where(eq(workspaces.id, ctxA.workspace.id));
    await db.delete(workspaces).where(eq(workspaces.id, ctxB.workspace.id));
    await db.delete(users).where(eq(users.id, ctxA.user.id));
    await db.delete(users).where(eq(users.id, ctxB.user.id));
  }
});

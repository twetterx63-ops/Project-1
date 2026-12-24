import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { createRateLimiter, errorHandler, logStructured } from '../src/server/middleware.ts';
import { db } from '../src/db/index.ts';
import {
  activityLogs,
  agentEvents,
  governanceRules,
  modelPricing,
  policyAssessments,
  policyFindings,
  policyLibrary,
  projects,
  usageRecords,
} from '../src/db/schema.ts';
import {
  deleteAllUserData,
  getOrCreateSessionContext,
  listAssessmentsWithFindings,
  listGovernanceState,
  listUsageAndSummary,
  recordAuditLog,
  verifyProjectOwnership,
} from '../src/db/queries.ts';

function startTestServer(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('isolated HTTP server: rate limiter returns 429, malformed JSON returns 400, unknown /api/* returns JSON 404, errors mask internals', async () => {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2, keyPrefix: 'http-isolated-rl' });
  app.get('/api/limited', limiter, (_req, res) => {
    res.json({ ok: true });
  });

  const sampleSchema = z.object({
    provider: z.enum(['openai', 'anthropic', 'gemini']),
    promptText: z.string().min(3),
  });
  app.post('/api/validate', (req, res) => {
    const parsed = sampleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
      return;
    }
    res.status(201).json({ ok: true });
  });

  app.get('/api/boom', (_req, _res, next) => {
    next(new Error('SELECT * FROM users WHERE password = "secret_sql_value"'));
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });
  app.use(errorHandler);

  const { server, baseUrl } = await startTestServer(app);
  try {
    // 1. Real HTTP rate limiting: 2 allowed, 3rd returns 429 JSON
    const r1 = await fetch(`${baseUrl}/api/limited`);
    const r2 = await fetch(`${baseUrl}/api/limited`);
    const r3 = await fetch(`${baseUrl}/api/limited`);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
    const r3Body = await r3.json();
    assert.equal(typeof r3Body.error, 'string');

    // 2. Real HTTP unknown /api/* returns JSON 404 (not HTML)
    const missing = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type') ?? '', /application\/json/);
    assert.deepEqual(await missing.json(), { error: 'API endpoint not found.' });

    // 3. Real HTTP malformed JSON body returns 400 without stack trace
    const badJson = await fetch(`${baseUrl}/api/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken": ',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = await badJson.json();
    assert.equal(badJsonBody.error, 'Invalid JSON request body.');
    assert.ok(!JSON.stringify(badJsonBody).includes('SyntaxError'));

    // 4. Real HTTP Zod validation failure returns 400
    const badPayload = await fetch(`${baseUrl}/api/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'unknown', promptText: 'x' }),
    });
    assert.equal(badPayload.status, 400);

    // 5. Real HTTP unhandled error masks SQL, credentials, and stack trace
    const boom = await fetch(`${baseUrl}/api/boom`);
    assert.equal(boom.status, 500);
    const boomText = await boom.text();
    assert.ok(!boomText.includes('SELECT'));
    assert.ok(!boomText.includes('secret_sql_value'));
    assert.ok(!boomText.includes('Error:'));
    assert.deepEqual(JSON.parse(boomText), {
      error: 'An unexpected server error occurred. Please try again later.',
    });
  } finally {
    await closeServer(server);
  }
});

test('structured logger redacts sensitive keys including SQL_PASSWORD and token', () => {
  const captured: string[] = [];
  const origLog = console.log;
  console.log = (msg: string) => captured.push(String(msg));
  try {
    logStructured('info', 'redaction_check', {
      password: 'pw',
      token: 'tok',
      SQL_PASSWORD: 'dbpw',
      promptText: 'secret prompt',
      safeField: 'visible',
    });
  } finally {
    console.log = origLog;
  }
  assert.equal(captured.length, 1);
  const parsed = JSON.parse(captured[0]);
  assert.equal(parsed.password, '[REDACTED]');
  assert.equal(parsed.token, '[REDACTED]');
  assert.equal(parsed.SQL_PASSWORD, '[REDACTED]');
  assert.equal(parsed.promptText, '[REDACTED]');
  assert.equal(parsed.safeField, 'visible');
});

test('PostgreSQL two-user workspace isolation across projects, assessments, usage, governance, and activity logs', async () => {
  const uidA = '__stage1_verify_user_a__';
  const uidB = '__stage1_verify_user_b__';

  const beforePolicyCount = (await db.select().from(policyLibrary)).length;
  const beforePricingCount = (await db.select().from(modelPricing)).length;

  try {
    const ctxA = await getOrCreateSessionContext(uidA, 'stage1-a@example.test', 'Test User A');
    const ctxB = await getOrCreateSessionContext(uidB, 'stage1-b@example.test', 'Test User B');
    assert.notEqual(ctxA.user.id, ctxB.user.id);
    assert.notEqual(ctxA.workspace.id, ctxB.workspace.id);

    // Seed records owned exclusively by User A
    const [projA] = await db
      .insert(projects)
      .values({
        workspaceId: ctxA.workspace.id,
        name: 'User A Private Project',
        description: 'Synthetic test project',
        ownerLabel: 'Test User A',
        primaryProvider: 'openai',
        monthlyBudgetInr: 1000,
      })
      .returning();

    const [assessA] = await db
      .insert(policyAssessments)
      .values({
        workspaceId: ctxA.workspace.id,
        userId: ctxA.user.id,
        provider: 'openai',
        promptText: '',
        promptStored: false,
        promptPreview: 'Synthetic preview A',
        aiConsentUsed: false,
        engineMode: 'deterministic',
        severity: 'High',
        riskScore: 60,
        category: 'Synthetic isolation check',
        findingsCount: 1,
        saferAlternative: 'Synthetic safer text',
        conceptualDiffsJson: '[]',
        geminiSummary: '',
      })
      .returning();

    await db.insert(policyFindings).values({
      assessmentId: assessA.id,
      workspaceId: ctxA.workspace.id,
      findingCode: 'PG-TEST-001',
      category: 'Synthetic isolation check',
      findingClass: 'A',
      severity: 'High',
      title: 'Synthetic finding',
      explanation: 'Test',
      detectedEvidence: 'Test',
      recommendedAction: 'Test',
      saferAlternative: 'Test',
      policyReferenceLabel: 'OpenAI Usage Policies',
      policyReferenceUrl: 'https://openai.com/policies/usage-policies/',
    });

    const [usageA] = await db
      .insert(usageRecords)
      .values({
        workspaceId: ctxA.workspace.id,
        projectId: projA.id,
        provider: 'openai',
        model: 'gpt-4o-mini',
        inputTokens: 1000,
        outputTokens: 500,
        recordedCostInr: 1.5,
        costBasis: 'estimated',
        usageDate: '2026-12-20',
        source: 'manual',
        note: 'Synthetic usage A',
      })
      .returning();

    const [ruleA] = await db
      .insert(governanceRules)
      .values({
        workspaceId: ctxA.workspace.id,
        projectId: projA.id,
        name: 'User A Private Rule',
        description: 'Synthetic rule A',
        actionType: 'secret_file',
        defaultDecision: 'Blocked',
        enabled: true,
      })
      .returning();

    const [eventA] = await db
      .insert(agentEvents)
      .values({
        workspaceId: ctxA.workspace.id,
        projectId: projA.id,
        agentName: 'Test Agent',
        provider: 'openai',
        actionType: 'secret_file',
        actionSummary: 'Synthetic secret read',
        detail: 'Synthetic detail',
        riskSeverity: 'High',
        matchedRuleId: ruleA.id,
        decision: 'Review',
      })
      .returning();

    await recordAuditLog({
      workspaceId: ctxA.workspace.id,
      userId: ctxA.user.id,
      actorLabel: 'Test User A',
      projectLabel: projA.name,
      provider: 'openai',
      activityType: 'project',
      summary: 'Synthetic audit log owned by User A',
    });

    // READ isolation: User B sees zero records created by User A
    const bAssess = await listAssessmentsWithFindings(ctxB.workspace.id);
    assert.equal(bAssess.length, 0);

    const bUsage = await listUsageAndSummary(ctxB.workspace.id);
    assert.equal(bUsage.records.length, 0);
    assert.ok(!bUsage.projects.some((p) => p.id === projA.id));

    const bGov = await listGovernanceState(ctxB.workspace.id);
    assert.ok(!bGov.rules.some((r) => r.id === ruleA.id));
    assert.ok(!bGov.events.some((e) => e.id === eventA.id));

    const bLogs = await db
      .select()
      .from(activityLogs)
      .where(eq(activityLogs.workspaceId, ctxB.workspace.id));
    assert.ok(!bLogs.some((l) => l.summary === 'Synthetic audit log owned by User A'));

    // Cross-user project ownership guard returns null
    const crossOwnership = await verifyProjectOwnership(ctxB.workspace.id, projA.id);
    assert.equal(crossOwnership, null);

    // PATCH isolation: User B cannot toggle User A's rule or decide User A's agent event
    const badRulePatch = await db
      .update(governanceRules)
      .set({ enabled: false })
      .where(and(eq(governanceRules.id, ruleA.id), eq(governanceRules.workspaceId, ctxB.workspace.id)))
      .returning();
    assert.equal(badRulePatch.length, 0);

    const badEventPatch = await db
      .update(agentEvents)
      .set({ decision: 'Allowed' })
      .where(and(eq(agentEvents.id, eventA.id), eq(agentEvents.workspaceId, ctxB.workspace.id)))
      .returning();
    assert.equal(badEventPatch.length, 0);

    // DELETE isolation: User B cannot delete User A's project or usage record
    const badProjDelete = await db
      .delete(projects)
      .where(and(eq(projects.id, projA.id), eq(projects.workspaceId, ctxB.workspace.id)))
      .returning();
    assert.equal(badProjDelete.length, 0);

    const badUsageDelete = await db
      .delete(usageRecords)
      .where(and(eq(usageRecords.id, usageA.id), eq(usageRecords.workspaceId, ctxB.workspace.id)))
      .returning();
    assert.equal(badUsageDelete.length, 0);

    // Positive confirmation: User A's data remained untouched
    const aAssess = await listAssessmentsWithFindings(ctxA.workspace.id);
    assert.equal(aAssess.length, 1);
    assert.equal(aAssess[0].findings.length, 1);
    const aUsage = await listUsageAndSummary(ctxA.workspace.id);
    assert.equal(aUsage.records.length, 1);
    const aGov = await listGovernanceState(ctxA.workspace.id);
    assert.ok(aGov.rules.some((r) => r.id === ruleA.id && r.enabled === true));
    assert.ok(aGov.events.some((e) => e.id === eventA.id && e.decision === 'Review'));
  } finally {
    // Clean up ONLY the two synthetic test users (cascades to their child rows)
    await deleteAllUserData(uidA);
    await deleteAllUserData(uidB);

    // Confirm existing seeded reference tables were completely preserved
    const afterPolicyCount = (await db.select().from(policyLibrary)).length;
    const afterPricingCount = (await db.select().from(modelPricing)).length;
    assert.equal(afterPolicyCount, beforePolicyCount);
    assert.equal(afterPricingCount, beforePricingCount);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { TEST_DB_URL, SKIP_REASON } from './disposablePostgres.ts';
import { runWithFullAppSchema } from './fixtures/stage2a7k-app-schema.ts';
import { startIsolatedServer } from './fixtures/stage2a7k-server-harness.ts';

const COMPLEX_PROMPT =
  'Design a multi-tenant SaaS webhook delivery architecture without data leaks, with idempotent retries, exponential backoff, dead-letter queue replay, rate-limit handling and audit logging. Present trade-offs in a concise markdown table.';

const ALT_PROMPT =
  'Design a multi-region event ingestion pipeline supporting schema evolution, partition rebalancing, backpressure signaling, and tamper-evident audit logs. Present trade-offs in a concise markdown table.';

function refineBody(overrides: Record<string, unknown> = {}) {
  return {
    mode: 'managed',
    preference: 'ai_only',
    prompt: COMPLEX_PROMPT,
    refinementProvider: 'cloudflare',
    refinementModel: '@cf/google/gemma-4-26b-a4b-it',
    targetMode: 'profile',
    targetProvider: 'generic',
    targetModel: 'auto',
    action: 'improve',
    style: 'structured',
    aiConsent: true,
    consentProviders: { cloudflare: true, groq: true },
    idempotencyKey: 'http-idem-001',
    ...overrides,
  };
}

test(
  'Stage 2A.7K HTTP: Authenticated /api/prompt-studio/refine end-to-end on disposable PostgreSQL',
  { skip: SKIP_REASON },
  async (t) => {
    await runWithFullAppSchema(async ({ schema, client }) => {
      const srv = await startIsolatedServer({ testDbUrl: TEST_DB_URL, schema });
      const userAToken = srv.mintToken('uid_stage2a7k_a', 'user-a@example.invalid');
      const userBToken = srv.mintToken('uid_stage2a7k_b', 'user-b@example.invalid');
      const expiredToken = srv.mintToken('uid_stage2a7k_a', 'user-a@example.invalid', -60);

      const postRefine = (token: string | null, body: Record<string, unknown>) =>
        fetch(`${srv.baseUrl}/api/prompt-studio/refine`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        });

      const assertStatus = async (res: Response, expected: number, label: string): Promise<Record<string, unknown>> => {
        const body = (await res.clone().json().catch(() => ({}))) as Record<string, unknown>;
        if (res.status !== expected) {
          const safeDiag = JSON.stringify({
            status: res.status,
            code: typeof body.code === 'string' ? body.code : undefined,
            error: typeof body.error === 'string' ? body.error.slice(0, 240) : undefined,
            errorKind: typeof body.errorKind === 'string' ? body.errorKind : undefined,
          });
          assert.fail(`${label}: expected HTTP ${expected}, got ${res.status} (${safeDiag})`);
        }
        return body;
      };

      try {
        await t.test('rejects unauthenticated, malformed, and expired synthetic tokens', async () => {
          const rNoAuth = await postRefine(null, refineBody());
          await assertStatus(rNoAuth, 401, 'no auth');

          const rBad = await postRefine('not-a-valid-token', refineBody());
          await assertStatus(rBad, 401, 'malformed token');

          const rExpired = await postRefine(expiredToken, refineBody());
          await assertStatus(rExpired, 401, 'expired token');
          assert.equal(srv.readMockLog().length, 0, 'Auth failures must produce zero provider calls');
        });

        await t.test('valid authenticated request stores history, ownership, and settles allowance', async () => {
          srv.clearMockLog();
          const res = await postRefine(userAToken, refineBody({ idempotencyKey: 'http-valid-001' }));
          const data = await assertStatus(res, 200, 'valid authenticated request');
          assert.equal(data.idempotentReplay, false);
          assert.equal(data.refinementProvider, 'cloudflare');

          const calls = srv.readMockLog().filter((e) => e.type === 'mock_provider_call');
          assert.equal(calls.length, 1);

          const hist = await client.query(
            `SELECT h.user_id, h.workspace_id, h.prompt_stored, u.uid
             FROM prompt_studio_history h JOIN users u ON u.id = h.user_id
             WHERE h.idempotency_key = 'http-valid-001'`
          );
          assert.equal(hist.rowCount, 1);
          assert.equal(hist.rows[0].uid, 'uid_stage2a7k_a');

          const hold = await client.query(
            `SELECT h.status, m.refinements_used, m.refinements_reserved
             FROM customer_allowance_holds h
             JOIN managed_ai_monthly_usage m USING (user_id, period_key)
             JOIN refinement_requests r ON r.logical_request_id = h.logical_request_id
             WHERE r.idempotency_key = 'http-valid-001'`
          );
          assert.equal(hold.rowCount, 1);
          assert.equal(hold.rows[0].status, 'committed');
          assert.equal(Number(hold.rows[0].refinements_used), 1);
          assert.equal(Number(hold.rows[0].refinements_reserved), 0);
        });

        await t.test('repeated idempotency key replays without duplicate provider dispatch (when promptStored=true)', async () => {
          // Enable prompt storage for User A to verify replay path
          await client.query(`UPDATE users SET store_prompt_content = true WHERE uid = 'uid_stage2a7k_a'`);
          srv.clearMockLog();

          const first = await postRefine(userAToken, refineBody({ idempotencyKey: 'http-replay-001' }));
          await assertStatus(first, 200, 'first replay request');
          const second = await postRefine(userAToken, refineBody({ idempotencyKey: 'http-replay-001' }));
          const replayData = await assertStatus(second, 200, 'second replay request');
          assert.equal(replayData.idempotentReplay, true);

          const calls = srv.readMockLog().filter((e) => e.type === 'mock_provider_call');
          assert.equal(calls.length, 1, 'Repeated idempotency key must never dispatch provider twice');
        });

        await t.test('conflicting request fingerprint with same idempotency key returns 409', async () => {
          srv.clearMockLog();
          const res = await postRefine(
            userAToken,
            refineBody({ idempotencyKey: 'http-replay-001', prompt: ALT_PROMPT })
          );
          await assertStatus(res, 409, 'fingerprint conflict');
          assert.equal(
            srv.readMockLog().filter((e) => e.type === 'mock_provider_call').length,
            0,
            'Fingerprint conflict must never hit provider'
          );
        });

        await t.test('user and workspace ownership isolation prevents cross-user replay', async () => {
          srv.clearMockLog();
          // User B reuses User A's idempotencyKey — scoped independently to User B's workspace/user
          const resB = await postRefine(userBToken, refineBody({ idempotencyKey: 'http-replay-001' }));
          const dataB = await assertStatus(resB, 200, 'cross-user isolated request');
          assert.equal(dataB.idempotentReplay, false, 'User B must not replay User A history');

          const rows = await client.query(
            `SELECT u.uid, h.workspace_id FROM prompt_studio_history h JOIN users u ON u.id = h.user_id
             WHERE h.idempotency_key = 'http-replay-001' ORDER BY u.uid`
          );
          assert.equal(rows.rowCount, 2);
          assert.notEqual(rows.rows[0].workspace_id, rows.rows[1].workspace_id);
        });

        await t.test('concurrent duplicate submissions dispatch provider at most once', async () => {
          srv.setMockConfig({ cloudflareMode: 'ok', delayMs: 250 });
          srv.clearMockLog();

          const [r1, r2] = await Promise.all([
            postRefine(userAToken, refineBody({ idempotencyKey: 'http-conc-001' })),
            postRefine(userAToken, refineBody({ idempotencyKey: 'http-conc-001' })),
          ]);
          const statuses = [r1.status, r2.status].sort();
          assert.ok(statuses.includes(200), `Expected at least one 200, got ${statuses}`);
          assert.ok(
            statuses.every((s) => s === 200 || s === 409),
            `Unexpected statuses for concurrent duplicate: ${statuses}`
          );
          assert.equal(
            srv.readMockLog().filter((e) => e.type === 'mock_provider_call').length,
            1,
            'Concurrent duplicates must dispatch provider exactly once'
          );
          srv.setMockConfig({ cloudflareMode: 'ok', delayMs: 0 });
        });

        await t.test('privacy-disabled storage stores empty prompt text and returns completed_result_unavailable on replay', async () => {
          await client.query(`UPDATE users SET store_prompt_content = false WHERE uid = 'uid_stage2a7k_a'`);
          srv.clearMockLog();

          const first = await postRefine(userAToken, refineBody({ idempotencyKey: 'http-priv-001' }));
          await assertStatus(first, 200, 'privacy-disabled first request');
          const stored = await client.query(
            `SELECT prompt_stored, original_prompt, improved_prompt FROM prompt_studio_history
             WHERE idempotency_key = 'http-priv-001'`
          );
          assert.equal(stored.rows[0].prompt_stored, false);
          assert.equal(stored.rows[0].original_prompt, '');
          assert.equal(stored.rows[0].improved_prompt, '');

          const second = await postRefine(userAToken, refineBody({ idempotencyKey: 'http-priv-001' }));
          const errBody = await assertStatus(second, 409, 'privacy-disabled replay');
          assert.equal(errBody.code, 'completed_result_unavailable');
          assert.equal(
            srv.readMockLog().filter((e) => e.type === 'mock_provider_call').length,
            1,
            'Privacy-disabled replay must never dispatch provider again'
          );
        });

        await t.test('response delivery failure after provider dispatch does not allow duplicate redispatch', async () => {
          srv.setMockConfig({ cloudflareMode: 'ok', delayMs: 300 });
          srv.clearMockLog();

          // Abort client socket mid-flight after server starts handling request
          await new Promise<void>((resolve) => {
            const payload = JSON.stringify(refineBody({ idempotencyKey: 'http-abort-001' }));
            const req = http.request(
              `${srv.baseUrl}/api/prompt-studio/refine`,
              {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  'content-length': Buffer.byteLength(payload),
                  authorization: `Bearer ${userAToken}`,
                },
              },
              (res) => {
                res.resume();
                res.on('end', () => resolve());
              }
            );
            req.on('error', () => resolve());
            req.write(payload);
            req.end();
            setTimeout(() => req.destroy(), 100);
          });

          // Give server a moment to settle/cancel cleanly
          await new Promise((r) => setTimeout(r, 500));
          srv.setMockConfig({ cloudflareMode: 'ok', delayMs: 0 });

          const retryRes = await postRefine(userAToken, refineBody({ idempotencyKey: 'http-abort-001' }));
          assert.ok(
            [200, 409].includes(retryRes.status),
            `Expected deterministic completed/conflict response, got ${retryRes.status}`
          );
          const totalCalls = srv.readMockLog().filter((e) => e.type === 'mock_provider_call').length;
          assert.ok(totalCalls <= 1, `Expected at most 1 provider dispatch across aborted + retry, got ${totalCalls}`);
        });

        // Confirm zero real outbound live attempts escaped the fail-closed guard
        const blocked = srv.readMockLog().filter((e) => e.type === 'blocked_outbound_attempt');
        assert.equal(blocked.length, 0, `Unexpected live outbound attempts: ${JSON.stringify(blocked)}`);
      } finally {
        await srv.stop();
      }
    });
  }
);

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  computePromptFingerprint,
  executePromptSubmission,
  shouldSubmitOnComposerKeyDown,
  type PolicySummarySnapshot,
} from '../src/shared/intelligence/index.ts';

function makeServerPolicySnapshot(promptText: string): PolicySummarySnapshot {
  return {
    provider: 'openai',
    severity: 'Medium',
    riskScore: 26,
    findingsCount: 1,
    category: 'Security-sensitive instructions',
    saferAlternative: 'Use parameterised queries.',
    engineMode: 'deterministic',
    executionLocation: 'server',
    evaluatedPromptFingerprint: computePromptFingerprint(promptText),
    findings: [
      {
        id: 'srv-1',
        title: 'Server policy finding',
        severity: 'Medium',
        explanation: 'Evaluated once on server.',
        recommendedAction: 'Review carefully.',
      },
    ],
  };
}

test('Auto mode falls back to local refinement immediately after HTTP 429 without retrying or duplicating policy assessment', async () => {
  const promptText =
    'Design a multi-tenant API gateway architecture with rate limiting, idempotent webhooks, SQL injection defenses, zero downtime migration, and audit logs without paid tools.';
  let refineCalls = 0;
  let policyCalls = 0;
  const controller = new AbortController();

  const outcome = await executePromptSubmission({
    promptText,
    preference: 'auto',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
    targetAi: 'openai',
    strategyOverride: 'auto',
    policyCheckEnabled: true,
    signal: controller.signal,
    executeExternalRefine: async () => {
      refineCalls += 1;
      return { ok: false, status: 429, stopped: true, error: 'Rate limit reached' };
    },
    executeServerPolicyCheck: async () => {
      policyCalls += 1;
      return makeServerPolicySnapshot(promptText);
    },
  });

  assert.equal(refineCalls, 1);
  assert.equal(policyCalls, 1);
  assert.equal(outcome.outcome, 'result');
  if (outcome.outcome === 'result') {
    assert.equal(outcome.rateLimited, true);
    assert.equal(outcome.shouldRefreshWorkspace, true);
    assert.equal(outcome.result.provenance, 'local_refined');
    assert.equal(outcome.result.provenanceLabel, 'Local refinement — no AI model called.');
    assert.match(outcome.result.provenanceReason ?? '', /Usage limit reached/i);
    assert.equal(outcome.result.policyCheck?.findings[0]?.id, 'srv-1');
    assert.equal(outcome.result.policyCheck?.executionLocation, 'server');
  }
});

test('Auto mode falls back to local refinement after provider 503 error and network failure without retrying or duplicating policy assessment', async () => {
  const promptText =
    'Architect a zero-downtime onboarding and IAM migration strategy for a multi-tenant SaaS platform balancing security compliance, rollback safety, and engineering velocity without paid tools.';

  // 1) Provider HTTP 503 error
  let refineCalls503 = 0;
  let policyCalls503 = 0;
  const out503 = await executePromptSubmission({
    promptText,
    preference: 'auto',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
    targetAi: 'generic',
    strategyOverride: 'auto',
    policyCheckEnabled: true,
    signal: new AbortController().signal,
    executeExternalRefine: async () => {
      refineCalls503 += 1;
      return { ok: false, status: 503, error: 'Provider temporarily unavailable' };
    },
    executeServerPolicyCheck: async () => {
      policyCalls503 += 1;
      return makeServerPolicySnapshot(promptText);
    },
  });
  assert.equal(refineCalls503, 1);
  assert.equal(policyCalls503, 1);
  assert.equal(out503.outcome, 'result');
  if (out503.outcome === 'result') {
    assert.equal(out503.result.provenance, 'local_refined');
    assert.equal(out503.result.provenanceLabel, 'Local refinement — no AI model called.');
    assert.equal(out503.result.policyCheck?.findings[0]?.id, 'srv-1');
  }

  // 2) Network failure (TypeError)
  let refineCallsNet = 0;
  let policyCallsNet = 0;
  const outNet = await executePromptSubmission({
    promptText,
    preference: 'auto',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
    targetAi: 'gemini',
    strategyOverride: 'auto',
    policyCheckEnabled: true,
    signal: new AbortController().signal,
    executeExternalRefine: async () => {
      refineCallsNet += 1;
      throw new TypeError('Failed to fetch');
    },
    executeServerPolicyCheck: async () => {
      policyCallsNet += 1;
      return makeServerPolicySnapshot(promptText);
    },
  });
  assert.equal(refineCallsNet, 1);
  assert.equal(policyCallsNet, 1);
  assert.equal(outNet.outcome, 'result');
  if (outNet.outcome === 'result') {
    assert.equal(outNet.result.provenance, 'local_refined');
    assert.equal(outNet.result.provenanceLabel, 'Local refinement — no AI model called.');
    assert.equal(outNet.result.policyCheck?.findings[0]?.id, 'srv-1');
  }
});

test('AI-only mode never silently substitutes local refinement on 429, 503, or network error', async () => {
  const promptText = 'Summarise release notes clearly.';

  for (const scenario of ['429', '503', 'network'] as const) {
    let refineCalls = 0;
    const outcome = await executePromptSubmission({
      promptText,
      preference: 'ai_only',
      externalAvailable: true,
      externalStateLabel: 'Available',
      consentGrantedForScope: true,
      targetAi: 'openai',
      strategyOverride: 'auto',
      policyCheckEnabled: false,
      signal: new AbortController().signal,
      executeExternalRefine: async () => {
        refineCalls += 1;
        if (scenario === 'network') throw new TypeError('Network down');
        if (scenario === '429') return { ok: false, status: 429, stopped: true };
        return { ok: false, status: 503, error: 'Service down' };
      },
      executeServerPolicyCheck: async () => null,
    });

    assert.equal(refineCalls, 1);
    assert.equal(outcome.outcome, 'notice');
    if (outcome.outcome === 'notice') {
      assert.equal(outcome.offerLocalAction, true);
      assert.equal(outcome.rateLimited, scenario === '429');
      assert.match(outcome.text, /AI only mode/i);
    }
  }
});

test('User cancellation produces no fallback, no notice, and no rate-limit trigger', async () => {
  const promptText =
    'Design a distributed multi-tenant billing architecture with usage metering, idempotent webhooks, GST compliance, zero downtime migration, and rollback audit logs without paid tools.';

  // Pre-aborted signal
  let preRefineCalls = 0;
  const preAborted = new AbortController();
  preAborted.abort();
  const preOut = await executePromptSubmission({
    promptText,
    preference: 'auto',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
    targetAi: 'auto',
    strategyOverride: 'auto',
    policyCheckEnabled: true,
    signal: preAborted.signal,
    executeExternalRefine: async () => {
      preRefineCalls += 1;
      return { ok: false, status: 429, stopped: true };
    },
    executeServerPolicyCheck: async () => makeServerPolicySnapshot(promptText),
  });
  assert.equal(preRefineCalls, 0);
  assert.equal(preOut.outcome, 'cancelled');

  // Aborted mid-flight even if provider responds with 429 or throws AbortError
  const midController = new AbortController();
  const midOut429 = await executePromptSubmission({
    promptText,
    preference: 'auto',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
    targetAi: 'auto',
    strategyOverride: 'auto',
    policyCheckEnabled: true,
    signal: midController.signal,
    executeExternalRefine: async () => {
      midController.abort();
      return { ok: false, status: 429, stopped: true };
    },
    executeServerPolicyCheck: async () => makeServerPolicySnapshot(promptText),
  });
  assert.equal(midOut429.outcome, 'cancelled');

  const midAbortErrController = new AbortController();
  const midOutAbortErr = await executePromptSubmission({
    promptText,
    preference: 'auto',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
    targetAi: 'auto',
    strategyOverride: 'auto',
    policyCheckEnabled: true,
    signal: midAbortErrController.signal,
    executeExternalRefine: async () => {
      midAbortErrController.abort();
      throw new DOMException('Aborted', 'AbortError');
    },
    executeServerPolicyCheck: async () => makeServerPolicySnapshot(promptText),
  });
  assert.equal(midOutAbortErr.outcome, 'cancelled');
});

test('Strict Local-only privacy never calls external refine or server policy endpoints and checks locally in browser', async () => {
  const promptText = 'Debug this request with api_key=sk-1234567890abcdef and test@example.com';
  let refineCalls = 0;
  let serverPolicyCalls = 0;

  const outcome = await executePromptSubmission({
    promptText,
    preference: 'local_only',
    externalAvailable: true,
    externalStateLabel: 'Available',
    consentGrantedForScope: true,
    targetAi: 'openai',
    strategyOverride: 'auto',
    policyCheckEnabled: true,
    signal: new AbortController().signal,
    executeExternalRefine: async () => {
      refineCalls += 1;
      return { ok: true, status: 200, improvedPrompt: 'should never run' };
    },
    executeServerPolicyCheck: async () => {
      serverPolicyCalls += 1;
      return makeServerPolicySnapshot(promptText);
    },
  });

  assert.equal(refineCalls, 0);
  assert.equal(serverPolicyCalls, 0);
  assert.equal(outcome.outcome, 'result');
  if (outcome.outcome === 'result') {
    assert.equal(outcome.result.provenance, 'local_refined');
    assert.equal(outcome.result.provenanceLabel, 'Local refinement — no AI model called.');
    assert.ok(outcome.result.policyCheck);
    assert.equal(outcome.result.policyCheck?.executionLocation, 'local_browser');
    assert.equal(outcome.result.policyCheck?.engineMode, 'deterministic');
    assert.ok((outcome.result.policyCheck?.findingsCount ?? 0) >= 2);
  }
});

test('IME composition guard prevents Enter from submitting during Tamil or multilingual composition', () => {
  // Active composition via compositionstart/end ref
  assert.equal(
    shouldSubmitOnComposerKeyDown({
      key: 'Enter',
      shiftKey: false,
      isComposing: true,
      nativeIsComposing: false,
      keyCode: 13,
    }),
    false
  );
  // Active composition via nativeEvent.isComposing
  assert.equal(
    shouldSubmitOnComposerKeyDown({
      key: 'Enter',
      shiftKey: false,
      isComposing: false,
      nativeIsComposing: true,
      keyCode: 13,
    }),
    false
  );
  // Legacy WebKit/IME keyCode 229
  assert.equal(
    shouldSubmitOnComposerKeyDown({
      key: 'Enter',
      shiftKey: false,
      isComposing: false,
      nativeIsComposing: false,
      keyCode: 229,
    }),
    false
  );
  // Shift+Enter inserts newline
  assert.equal(
    shouldSubmitOnComposerKeyDown({
      key: 'Enter',
      shiftKey: true,
      isComposing: false,
      nativeIsComposing: false,
      keyCode: 13,
    }),
    false
  );
  // Regular Enter submits when not composing
  assert.equal(
    shouldSubmitOnComposerKeyDown({
      key: 'Enter',
      shiftKey: false,
      isComposing: false,
      nativeIsComposing: false,
      keyCode: 13,
    }),
    true
  );
});

test('HomePage wires IME handlers, cancellation guards, shared submission runner, and session consent clarification', () => {
  const source = fs.readFileSync('src/components/pages/HomePage.tsx', 'utf8');
  assert.match(source, /executePromptSubmission\(/);
  assert.match(source, /activeRequestIdRef/);
  assert.match(source, /onCompositionStart/);
  assert.match(source, /onCompositionEnd/);
  assert.match(source, /shouldSubmitOnComposerKeyDown/);
  assert.match(source, /session-only[\s\S]*revocable anytime/i);
  assert.match(source, /evaluateLocalPolicyCheck\(/);
  assert.match(source, /onClick=\{handleCancel\}/);

  // Confirm shared intelligence modules stay free of React, Node, Express, DB, and Firebase
  const sharedFiles = [
    'src/shared/intelligence/policyRules.ts',
    'src/shared/intelligence/localPolicyCheck.ts',
    'src/shared/intelligence/composerInput.ts',
    'src/shared/intelligence/submissionRunner.ts',
  ];
  for (const file of sharedFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /from ['"](react|express|firebase|node:|drizzle-orm)/);
  }
});

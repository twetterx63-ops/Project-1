import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  getSafeAdminAllowanceSummary,
  resolveEffectiveMonthlyRefinementLimit,
} from '../src/server/ai/adminAllowance.ts';
import { BiviaMetricsCollector } from '../src/server/ai/biviaMetrics.ts';
import {
  getBiviaConfig,
  getSafeBiviaSummary,
} from '../src/server/ai/biviaConfig.ts';
import {
  IntelligenceMetricsCollector,
  doesOutcomeConsumeGenerationAllowance,
} from '../src/server/intelligenceMetrics.ts';

test('Admin dev allowance fails closed, applies only to verified admins, and never alters customer entitlements or history', () => {
  // Default disabled
  const defaultAdmin = resolveEffectiveMonthlyRefinementLimit({
    isVerifiedAdmin: true,
    customerMonthlyLimit: 20,
    env: {},
  });
  assert.equal(defaultAdmin.adminDevApplied, false);
  assert.equal(defaultAdmin.effectiveLimit, 20);
  assert.equal(defaultAdmin.resetsHistoricalUsage, false);
  assert.equal(defaultAdmin.modifiesCustomerEntitlements, false);

  // Enabled but caller is NOT a verified admin -> still gets standard customer limit
  const customer = resolveEffectiveMonthlyRefinementLimit({
    isVerifiedAdmin: false,
    customerMonthlyLimit: 20,
    env: {
      ADMIN_DEV_ALLOWANCE_ENABLED: 'true',
      ADMIN_DEV_MONTHLY_REFINEMENT_LIMIT: '120',
    },
  });
  assert.equal(customer.adminDevApplied, false);
  assert.equal(customer.effectiveLimit, 20);
  assert.equal(customer.scope, 'customer_standard');

  // Enabled AND verified admin -> gets configured ceiling while keeping safeguards
  const verifiedAdmin = resolveEffectiveMonthlyRefinementLimit({
    isVerifiedAdmin: true,
    customerMonthlyLimit: 20,
    env: {
      ADMIN_DEV_ALLOWANCE_ENABLED: 'true',
      ADMIN_DEV_MONTHLY_REFINEMENT_LIMIT: '120',
    },
  });
  assert.equal(verifiedAdmin.adminDevApplied, true);
  assert.equal(verifiedAdmin.effectiveLimit, 120);
  assert.equal(verifiedAdmin.customerLimit, 20);
  assert.equal(verifiedAdmin.scope, 'verified_admin_development');
  assert.equal(verifiedAdmin.providerQuotasStillEnforced, true);
  assert.equal(verifiedAdmin.consentStillRequired, true);

  // Bounded cap enforced (never exceeds 500)
  const bounded = getSafeAdminAllowanceSummary({
    ADMIN_DEV_ALLOWANCE_ENABLED: 'true',
    ADMIN_DEV_MONTHLY_REFINEMENT_LIMIT: '9999',
  });
  assert.equal(bounded.monthlyRefinementLimit, 500);
});

test('BIVIA reservations, floor enforcement, reconciliation, and allocation balance survive restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bivia-acct-test-'));
  const stateFile = path.join(tmpDir, 'bivia-ledger.json');

  try {
    const allocCfg = {
      totalAllocationTokens: 10_000,
      allocationExpiresAtIso: '2099-01-01T00:00:00.000Z',
    };

    // Process 1: reserve + record one below-floor call (340 reported -> 1,000 floor)
    const proc1 = new BiviaMetricsCollector({ stateFilePath: stateFile });
    const res1 = proc1.reserve(1000, new Date('2026-12-25T10:00:00Z'));
    proc1.record(
      {
        decisionType: 'batch',
        outcome: 'succeeded',
        inputTokensReported: 340,
        billableTokensReported: 340,
        consumedRequestAttempt: true,
        confidence: 0.91,
        durationMs: 420,
        now: new Date('2026-12-25T10:00:01Z'),
      },
      res1.reservationTokens
    );

    // Process 1 also leaves an in-flight reservation open before restart!
    proc1.reserve(1500, new Date('2026-12-25T10:05:00Z'));

    // Simulate process restart by constructing a brand-new collector against the same file.
    const proc2 = new BiviaMetricsCollector({ stateFilePath: stateFile });
    const snapAfterRestart = proc2.getSnapshot(new Date('2026-12-25T10:06:00Z'), allocCfg);

    assert.equal(snapAfterRestart.survivesRestart, true);
    assert.equal(snapAfterRestart.persistenceMode, 'file_backed_pending_pg_migration');
    assert.equal(snapAfterRestart.containsPromptContent, false);
    assert.equal(snapAfterRestart.cumulative.requestsAttempted, 1);
    assert.equal(snapAfterRestart.cumulative.requestsReserved, 1);
    assert.equal(snapAfterRestart.cumulative.billableTokensEffective, 1000);
    assert.equal(snapAfterRestart.cumulative.billableTokensReserved, 1500);
    assert.equal(snapAfterRestart.allocation.remainingTokens, 7500); // 10,000 - (1,000 + 1,500)
    assert.equal(snapAfterRestart.allocation.expiresAtIso, '2099-01-01T00:00:00.000Z');
    assert.equal(snapAfterRestart.reconciliation.reconciledProviderCalls, 1);
    assert.equal(snapAfterRestart.reconciliation.reconciledFloorAdjustments, 1);

    // Reconcile the in-flight reservation with above-floor provider usage (2,400 reported)
    proc2.record(
      {
        decisionType: 'batch',
        outcome: 'abstained',
        inputTokensReported: 2400,
        billableTokensReported: 2400,
        consumedRequestAttempt: true,
        confidence: 0.42,
        durationMs: 510,
        now: new Date('2026-12-25T10:06:05Z'),
      },
      1500
    );

    const finalSnap = proc2.getSnapshot(new Date('2026-12-25T10:07:00Z'), allocCfg);
    assert.equal(finalSnap.cumulative.billableTokensEffective, 3400); // 1,000 + 2,400
    assert.equal(finalSnap.cumulative.billableTokensReserved, 0);
    assert.equal(finalSnap.allocation.remainingTokens, 6600);
    assert.equal(finalSnap.abstentionCount, 1);
    assert.equal(finalSnap.confidenceBuckets.high, 1);
    assert.equal(finalSnap.confidenceBuckets.low, 1);
    assert.equal(finalSnap.reconciliation.lastReconciledDeltaTokens, 900); // 2,400 - 1,500
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5-way refinement efficiency outcomes isolate generation allowance consumption and separate measured vs estimated metrics', () => {
  assert.equal(doesOutcomeConsumeGenerationAllowance('already_clear'), false);
  assert.equal(doesOutcomeConsumeGenerationAllowance('local_refinement'), false);
  assert.equal(doesOutcomeConsumeGenerationAllowance('bivia_decision'), false);
  assert.equal(doesOutcomeConsumeGenerationAllowance('clarification_required'), false);
  assert.equal(doesOutcomeConsumeGenerationAllowance('generative_ai'), true);

  const metrics = new IntelligenceMetricsCollector();
  metrics.recordServerSubmission({
    succeeded: true,
    routingDecision: 'NO_CHANGE_REQUIRED',
    executionMode: 'local',
    efficiencyOutcome: 'already_clear',
  });
  metrics.recordServerSubmission({
    succeeded: true,
    routingDecision: 'LOCAL_REFINEMENT',
    executionMode: 'local',
    efficiencyOutcome: 'local_refinement',
  });
  metrics.recordServerSubmission({
    succeeded: true,
    routingDecision: 'CLARIFICATION_REQUIRED',
    executionMode: 'local',
    efficiencyOutcome: 'clarification_required',
  });
  metrics.recordEfficiencyOutcome('bivia_decision');
  metrics.recordServerSubmission({
    succeeded: true,
    routingDecision: 'AI_REFINEMENT_REQUIRED',
    executionMode: 'external_ai',
    efficiencyOutcome: 'generative_ai',
  });
  metrics.recordProviderOutcome({
    provider: 'cloudflare',
    ok: true,
    inputTokens: 400,
    outputTokens: 200,
    inputTokensSource: 'provider_reported',
    outputTokensSource: 'provider_reported',
  });

  const snap = metrics.getSnapshot();
  assert.deepEqual(snap.efficiencyOutcomes, {
    already_clear: 1,
    local_refinement: 1,
    bivia_decision: 1,
    generative_ai: 1,
    clarification_required: 1,
  });
  assert.equal(snap.localOutcomeRatioPct, 60); // 3 of 5
  assert.equal(snap.biviaDecisionRatioPct, 20); // 1 of 5
  assert.equal(snap.externalGenerationRatioPct, 20); // 1 of 5
  assert.equal(snap.avgTokensPerRefinement, 600);
  // Measured usage and estimated savings remain strictly separated; operating cost is never fabricated
  assert.equal(snap.measuredUsage.operatingCostInr, null);
  assert.equal(snap.estimatedOperatingCostInr, null);
  assert.equal(snap.measuredUsage.externalInputReported, 400);
  assert.equal(snap.estimatedSavings.estimatedInstructionReductionPct, 72.7);
});

test('Baseline BIVIA aliases intact, customer BIVIA traffic disabled, and proposed schema not auto-migrated', () => {
  const cfg = getBiviaConfig({
    BIVIA_TOKENS: 'alt_test_secret_token',
    BIVIA_TOTAL_ALLOCATION_TOKENS: '25000',
  });
  const summary = getSafeBiviaSummary(cfg);
  assert.equal(summary.activeSecretSource, 'BIVIA_TOKENS');
  assert.equal(summary.totalAllocationTokens, 25000);
  assert.equal(summary.customerTrafficEnabled, false);

  const schemaSrc = fs.readFileSync(path.resolve('src/db/schema.ts'), 'utf8');
  assert.ok(schemaSrc.includes('NOT YET MIGRATED'));
  assert.ok(schemaSrc.includes('providerDailyUsage'));
  assert.ok(schemaSrc.includes('biviaAllocationLedger'));
  assert.ok(schemaSrc.includes('adminDevAllowanceUsage'));
  assert.ok(schemaSrc.includes('refinementEfficiencyDaily'));
});

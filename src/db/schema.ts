import {
  boolean,
  doublePrecision,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(), // Firebase Auth UID
  email: text('email').notNull(),
  displayName: text('display_name').notNull().default(''),
  aiConsentDefault: boolean('ai_consent_default').notNull().default(false),
  storePromptContent: boolean('store_prompt_content').notNull().default(false),
  promptRetentionDays: integer('prompt_retention_days').notNull().default(30),
  onboardingComplete: boolean('onboarding_complete').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const workspaces = pgTable('workspaces', {
  id: serial('id').primaryKey(),
  ownerUserId: integer('owner_user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const subscriptions = pgTable('subscriptions', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  planTier: text('plan_tier').notNull().default('starter'), // starter | professional | business
  billingCycle: text('billing_cycle').notNull().default('monthly'), // monthly | annual
  status: text('status').notNull().default('mvp_preview'), // mvp_preview (no real charge)
  monthlyAssessmentLimit: integer('monthly_assessment_limit').notNull().default(50),
  monthlyUsageRecordLimit: integer('monthly_usage_record_limit').notNull().default(250),
  maxProjects: integer('max_projects').notNull().default(3),
  assessmentsUsed: integer('assessments_used').notNull().default(0),
  usageRecordsUsed: integer('usage_records_used').notNull().default(0),
  periodStart: text('period_start').notNull(), // YYYY-MM
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const projects = pgTable('projects', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  ownerLabel: text('owner_label').notNull().default('Owner'),
  primaryProvider: text('primary_provider').notNull().default('openai'),
  monthlyBudgetInr: doublePrecision('monthly_budget_inr').notNull().default(5000),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const policyLibrary = pgTable('policy_library', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  provider: text('provider').notNull(), // openai | anthropic | gemini
  title: text('title').notNull(),
  category: text('category').notNull(),
  officialSourceUrl: text('official_source_url').notNull(),
  factualSummary: text('factual_summary').notNull(),
  lastVerifiedDate: text('last_verified_date').notNull(),
  versionOrDate: text('version_or_date').notNull(),
  verificationStatus: text('verification_status').notNull(), // portal_verified | requires_manual_review
  applicableRegion: text('applicable_region').notNull().default('Global'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const policyAssessments = pgTable('policy_assessments', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  provider: text('provider').notNull(), // openai | anthropic | gemini
  promptText: text('prompt_text').notNull().default(''),
  promptStored: boolean('prompt_stored').notNull().default(false),
  promptPreview: text('prompt_preview').notNull().default(''),
  parentAssessmentId: integer('parent_assessment_id'),
  revisionNumber: integer('revision_number').notNull().default(1),
  aiConsentUsed: boolean('ai_consent_used').notNull().default(false),
  engineMode: text('engine_mode').notNull().default('deterministic'), // deterministic | deterministic_plus_gemini
  severity: text('severity').notNull().default('Low'), // Low | Medium | High | Critical
  riskScore: integer('risk_score').notNull().default(0),
  category: text('category').notNull(),
  findingsCount: integer('findings_count').notNull().default(0),
  saferAlternative: text('safer_alternative').notNull().default(''),
  conceptualDiffsJson: text('conceptual_diffs_json').notNull().default('[]'),
  geminiSummary: text('gemini_summary').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const policyFindings = pgTable('policy_findings', {
  id: serial('id').primaryKey(),
  assessmentId: integer('assessment_id')
    .references(() => policyAssessments.id, { onDelete: 'cascade' })
    .notNull(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  findingCode: text('finding_code').notNull(),
  source: text('source').notNull().default('deterministic'), // deterministic | gemini_contextual
  category: text('category').notNull(),
  findingClass: text('finding_class').notNull(), // A | B | C | D
  severity: text('severity').notNull(), // Low | Medium | High | Critical
  title: text('title').notNull(),
  explanation: text('explanation').notNull(),
  detectedEvidence: text('detected_evidence').notNull(),
  recommendedAction: text('recommended_action').notNull(),
  saferAlternative: text('safer_alternative').notNull(),
  policyReferenceLabel: text('policy_reference_label').notNull(),
  policyReferenceUrl: text('policy_reference_url').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const modelPricing = pgTable('model_pricing', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  inputPricePerMillionUsd: doublePrecision('input_price_per_million_usd').notNull(),
  outputPricePerMillionUsd: doublePrecision('output_price_per_million_usd').notNull(),
  usdToInrRate: doublePrecision('usd_to_inr_rate').notNull().default(84),
  effectiveDate: text('effective_date').notNull(),
  sourceUrl: text('source_url').notNull(),
  lastVerificationDate: text('last_verification_date').notNull(),
  verificationNote: text('verification_note').notNull().default('Illustrative reference — verify on official pricing page'),
});

export const usageRecords = pgTable('usage_records', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  recordedCostInr: doublePrecision('recorded_cost_inr').notNull().default(0),
  costBasis: text('cost_basis').notNull().default('estimated'), // actual | estimated
  usageDate: text('usage_date').notNull(), // YYYY-MM-DD
  source: text('source').notNull().default('manual'), // manual | csv
  batchId: text('batch_id').notNull().default(''),
  note: text('note').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const budgets = pgTable('budgets', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  monthlyCapInr: doublePrecision('monthly_cap_inr').notNull().default(18000),
  threshold50Enabled: boolean('threshold_50_enabled').notNull().default(true),
  threshold75Enabled: boolean('threshold_75_enabled').notNull().default(true),
  threshold90Enabled: boolean('threshold_90_enabled').notNull().default(true),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const governanceRules = pgTable('governance_rules', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  description: text('description').notNull(),
  actionType: text('action_type').notNull(), // secret_file | db_delete | env_access | network_egress | terminal_destructive | dependency_install | code_edit | file_read
  defaultDecision: text('default_decision').notNull().default('Review'), // Allowed | Review | Blocked
  enabled: boolean('enabled').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const agentEvents = pgTable('agent_events', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
  agentName: text('agent_name').notNull(),
  provider: text('provider').notNull(),
  actionType: text('action_type').notNull(),
  actionSummary: text('action_summary').notNull(),
  detail: text('detail').notNull().default(''),
  riskSeverity: text('risk_severity').notNull().default('Medium'), // Low | Medium | High | Critical
  matchedRuleId: integer('matched_rule_id').references(() => governanceRules.id, {
    onDelete: 'set null',
  }),
  decision: text('decision').notNull().default('Review'), // Allowed | Review | Blocked
  reviewedByUid: text('reviewed_by_uid').notNull().default(''),
  reviewedAt: timestamp('reviewed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const activityLogs = pgTable('activity_logs', {
  id: serial('id').primaryKey(),
  workspaceId: integer('workspace_id')
    .references(() => workspaces.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  actorLabel: text('actor_label').notNull(),
  projectLabel: text('project_label').notNull().default(''),
  provider: text('provider').notNull().default('system'),
  activityType: text('activity_type').notNull(), // auth | policy_assessment | policy_library | usage_import | project | governance | approval | settings | privacy
  severity: text('severity').notNull().default('Low'), // Low | Medium | High | Critical
  summary: text('summary').notNull(),
  decision: text('decision').notNull().default('Allowed'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// =========================================================================
// PERSONAL AI HUB — BYOK PROVIDER CONNECTIONS & PROMPT STUDIO HISTORY
// =========================================================================

export const providerConnections = pgTable(
  'provider_connections',
  {
    id: serial('id').primaryKey(),
    workspaceId: integer('workspace_id')
      .references(() => workspaces.id, { onDelete: 'cascade' })
      .notNull(),
    ownerUserId: integer('owner_user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    credentialScope: text('credential_scope').notNull().default('personal'), // personal (extensible for future team scope)
    provider: text('provider').notNull(), // openai | anthropic | gemini
    keyCiphertext: text('key_ciphertext').notNull(),
    keyIv: text('key_iv').notNull(),
    keyAuthTag: text('key_auth_tag').notNull(),
    keyVersion: integer('key_version').notNull().default(1),
    keyLast4: text('key_last4').notNull(),
    status: text('status').notNull().default('untested'), // verified | error | untested
    lastError: text('last_error').notNull().default(''),
    lastTestedAt: timestamp('last_tested_at'),
    availableModelsJson: text('available_models_json').notNull().default('[]'),
    modelsVerifiedAt: timestamp('models_verified_at'),
    defaultModel: text('default_model').notNull().default(''),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('provider_connections_ws_owner_provider_idx').on(
      table.workspaceId,
      table.ownerUserId,
      table.provider
    ),
  ]
);

export const promptStudioHistory = pgTable(
  'prompt_studio_history',
  {
    id: serial('id').primaryKey(),
    workspaceId: integer('workspace_id')
      .references(() => workspaces.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    idempotencyKey: text('idempotency_key'),
    refinementMode: text('refinement_mode').notNull().default('byok'), // managed | byok | ollama | manual
    billingSource: text('billing_source').notNull().default('user_byok'), // free_tier_groq | local_ollama | user_byok | none
    targetMode: text('target_mode').notNull().default('verified_model'), // verified_model | profile
    refinementProvider: text('refinement_provider').notNull(), // openai | anthropic | gemini | groq | ollama
    refinementModel: text('refinement_model').notNull(),
    targetProvider: text('target_provider').notNull(), // openai | anthropic | gemini | generic
    targetModel: text('target_model').notNull(),
    actionType: text('action_type').notNull(),
    style: text('style').notNull(),
    originalPrompt: text('original_prompt').notNull().default(''),
    improvedPrompt: text('improved_prompt').notNull().default(''),
    promptStored: boolean('prompt_stored').notNull().default(false),
    promptPreview: text('prompt_preview').notNull().default(''),
    explanation: text('explanation').notNull().default(''),
    keyChangesJson: text('key_changes_json').notNull().default('[]'),
    targetedAspectsJson: text('targeted_aspects_json').notNull().default('[]'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    estimatedCostInr: doublePrecision('estimated_cost_inr'),
    aiConsentUsed: boolean('ai_consent_used').notNull().default(false),
    linkedAssessmentId: integer('linked_assessment_id').references(() => policyAssessments.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('prompt_studio_history_ws_user_idem_idx').on(
      table.workspaceId,
      table.userId,
      table.idempotencyKey
    ),
  ]
);

// Individual monthly allowance — keyed strictly by (user_id, period_key)
// so creating extra workspaces never multiplies an individual's allowance.
export const managedAiMonthlyUsage = pgTable(
  'managed_ai_monthly_usage',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    periodKey: text('period_key').notNull(), // YYYY-MM (UTC)
    refinementsUsed: integer('refinements_used').notNull().default(0),
    refinementsReserved: integer('refinements_reserved').notNull().default(0),
    inputTokensTotal: integer('input_tokens_total').notNull().default(0),
    outputTokensTotal: integer('output_tokens_total').notNull().default(0),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('managed_ai_monthly_usage_user_period_idx').on(
      table.userId,
      table.periodKey
    ),
  ]
);

// Shared organisation-level daily counter & rate-limit header snapshot for free-tier Groq
export const managedAiDailyUsage = pgTable('managed_ai_daily_usage', {
  id: serial('id').primaryKey(),
  dayKey: text('day_key').notNull().unique(), // YYYY-MM-DD (UTC)
  provider: text('provider').notNull().default('groq'),
  model: text('model').notNull().default(''),
  requestsUsed: integer('requests_used').notNull().default(0),
  requestsReserved: integer('requests_reserved').notNull().default(0),
  inputTokensTotal: integer('input_tokens_total').notNull().default(0),
  outputTokensTotal: integer('output_tokens_total').notNull().default(0),
  rateLimitHits: integer('rate_limit_hits').notNull().default(0),
  providerLimitRequests: integer('provider_limit_requests'),
  providerRemainingRequests: integer('provider_remaining_requests'),
  providerLimitTokens: integer('provider_limit_tokens'),
  providerRemainingTokens: integer('provider_remaining_tokens'),
  providerResetRequests: text('provider_reset_requests').notNull().default(''),
  providerResetTokens: text('provider_reset_tokens').notNull().default(''),
  rateLimitedUntil: timestamp('rate_limited_until'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// =========================================================================
// PROPOSED STAGE 2A.7D — PRODUCTION ACCOUNTING SCHEMA DEFINITIONS
// NOT YET MIGRATED. DO NOT APPLY LIVE MIGRATION WITHOUT EXPLICIT APPROVAL.
// Matches drizzle/0002_stage2a7d_production_accounting.sql (additive).
// Strictly zero prompt text, zero refined output, zero credentials.
// =========================================================================

// Logical request idempotency table scoped to (workspace_id, user_id, idempotency_key).
// Stores ONLY a SHA-256 request fingerprint — never raw prompt content.
export const refinementRequests = pgTable(
  'refinement_requests',
  {
    id: serial('id').primaryKey(),
    logicalRequestId: text('logical_request_id').notNull().unique(),
    workspaceId: integer('workspace_id')
      .references(() => workspaces.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(), // SHA-256 hex digest (no prompt text)
    dayKey: text('day_key').notNull(), // Original UTC YYYY-MM-DD
    periodKey: text('period_key').notNull(), // Original UTC YYYY-MM
    status: text('status').notNull().default('claimed'), // claimed | in_progress | completed_external | completed_local | rejected_local | failed | cancelled | expired_reclaimed
    allowanceHoldStatus: text('allowance_hold_status').notNull().default('none'), // none | held | committed | released | pending_recovery
    allowancePeriodKey: text('allowance_period_key'), // Original allowance period YYYY-MM
    allowanceDayKey: text('allowance_day_key'), // Original allowance day YYYY-MM-DD
    allowanceIsAdminDev: boolean('allowance_is_admin_dev').notNull().default(false),
    winningAttemptId: text('winning_attempt_id'),
    winningProvider: text('winning_provider'), // cloudflare | groq | local | bivia
    errorCategory: text('error_category').notNull().default('none'),
    expiresAt: timestamp('expires_at').notNull(),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('refinement_requests_ws_user_idem_idx').on(
      table.workspaceId,
      table.userId,
      table.idempotencyKey
    ),
    uniqueIndex('refinement_requests_logical_id_idx').on(table.logicalRequestId),
  ]
);

// Provider-wide per-UTC-day lock & aggregate quota enforcement table.
// Serializes capacity across ALL models sharing the same provider allocation via SELECT ... FOR UPDATE.
// Model-specific rows in provider_daily_usage are kept strictly for reporting.
export const providerQuotaLocks = pgTable(
  'provider_quota_locks',
  {
    id: serial('id').primaryKey(),
    dayKey: text('day_key').notNull(), // YYYY-MM-DD (UTC)
    provider: text('provider').notNull(), // cloudflare | groq | bivia
    attemptedRequests: integer('attempted_requests').notNull().default(0),
    reservedRequests: integer('reserved_requests').notNull().default(0),
    consumedUnits: doublePrecision('consumed_units').notNull().default(0),
    reservedUnits: doublePrecision('reserved_units').notNull().default(0),
    upstreamDailyExhausted: boolean('upstream_daily_exhausted').notNull().default(false),
    upstreamExhaustedReason: text('upstream_exhausted_reason').notNull().default(''),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('provider_quota_locks_day_provider_idx').on(table.dayKey, table.provider),
  ]
);

export const providerDailyUsage = pgTable(
  'provider_daily_usage',
  {
    id: serial('id').primaryKey(),
    dayKey: text('day_key').notNull(), // YYYY-MM-DD (UTC)
    provider: text('provider').notNull(), // cloudflare | groq | bivia
    model: text('model').notNull().default(''),
    attemptedRequests: integer('attempted_requests').notNull().default(0),
    succeededRequests: integer('succeeded_requests').notNull().default(0),
    failedRequests: integer('failed_requests').notNull().default(0),
    reservedRequests: integer('reserved_requests').notNull().default(0),
    inputTokensReported: integer('input_tokens_reported'),
    outputTokensReported: integer('output_tokens_reported'),
    reasoningTokensReported: integer('reasoning_tokens_reported'),
    billableTokensReported: integer('billable_tokens_reported'),
    billableTokensEffective: integer('billable_tokens_effective').notNull().default(0),
    estimatedQuotaUnits: doublePrecision('estimated_quota_units'),
    abstentionCount: integer('abstention_count').notNull().default(0),
    lowConfidenceCount: integer('low_confidence_count').notNull().default(0),
    confidenceSum: doublePrecision('confidence_sum').notNull().default(0),
    confidenceCount: integer('confidence_count').notNull().default(0),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('provider_daily_usage_day_provider_model_idx').on(
      table.dayKey,
      table.provider,
      table.model
    ),
  ]
);

export const biviaAllocationLedger = pgTable('bivia_allocation_ledger', {
  id: serial('id').primaryKey(),
  allocationKey: text('allocation_key').notNull().unique(),
  configuredTotalTokens: integer('configured_total_tokens'),
  consumedTokensEffective: integer('consumed_tokens_effective').notNull().default(0),
  reservedTokens: integer('reserved_tokens').notNull().default(0),
  expiresAtIso: text('expires_at_iso'),
  source: text('source').notNull().default('project1_server_config'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const adminDevAllowanceUsage = pgTable(
  'admin_dev_allowance_usage',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    periodKey: text('period_key').notNull(), // YYYY-MM (UTC)
    devRefinementsUsed: integer('dev_refinements_used').notNull().default(0),
    devRefinementsReserved: integer('dev_refinements_reserved').notNull().default(0),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('admin_dev_allowance_user_period_idx').on(table.userId, table.periodKey),
  ]
);

export const refinementEfficiencyDaily = pgTable('refinement_efficiency_daily', {
  id: serial('id').primaryKey(),
  dayKey: text('day_key').notNull().unique(), // YYYY-MM-DD (UTC)
  alreadyClearCount: integer('already_clear_count').notNull().default(0),
  localRefinementCount: integer('local_refinement_count').notNull().default(0),
  biviaDecisionCount: integer('bivia_decision_count').notNull().default(0),
  generativeAiCount: integer('generative_ai_count').notNull().default(0),
  clarificationRequiredCount: integer('clarification_required_count').notNull().default(0),
  rejectedAiOutputCount: integer('rejected_ai_output_count').notNull().default(0),
  adminDiagnosticCount: integer('admin_diagnostic_count').notNull().default(0),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Transactional provider attempt reservation & idempotent settlement ledger.
// Zero prompt text, zero refined output, zero credentials.
// Account deletion sets user_id = NULL while retaining anonymous aggregate operational counters.
export const providerCallReservations = pgTable(
  'provider_call_reservations',
  {
    id: serial('id').primaryKey(),
    requestId: text('request_id').notNull().unique(), // Unique attempt ID (e.g. logicalId:cloudflare)
    logicalRequestId: text('logical_request_id').notNull().default(''),
    workspaceId: integer('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
    dayKey: text('day_key').notNull(), // Original UTC YYYY-MM-DD
    periodKey: text('period_key').notNull().default(''), // Original UTC YYYY-MM
    provider: text('provider').notNull(), // cloudflare | groq | bivia
    model: text('model').notNull().default(''),
    allocationKey: text('allocation_key').notNull().default(''), // Persisted for exact settlement/recovery
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    isAdminDiagnostic: boolean('is_admin_diagnostic').notNull().default(false),
    status: text('status').notNull().default('reserved'), // reserved | settled_success | settled_failed | released_before_send | expired_reclaimed
    reservedUnits: doublePrecision('reserved_units').notNull().default(0),
    settledUnits: doublePrecision('settled_units'),
    reservedInputTokens: integer('reserved_input_tokens').notNull().default(0),
    reportedInputTokens: integer('reported_input_tokens'),
    reportedOutputTokens: integer('reported_output_tokens'),
    reportedReasoningTokens: integer('reported_reasoning_tokens'),
    reportedBillableTokens: integer('reported_billable_tokens'),
    reportedInputSource: text('reported_input_source').notNull().default('none'), // provider_reported | estimated | none
    reportedOutputSource: text('reported_output_source').notNull().default('none'), // provider_reported | estimated | none
    effectiveBillableTokens: integer('effective_billable_tokens'),
    outcomeKind: text('outcome_kind').notNull().default('pending'),
    failureCategory: text('failure_category').notNull().default('none'),
    validationRejected: boolean('validation_rejected').notNull().default(false),
    allowanceHoldStatus: text('allowance_hold_status').notNull().default('none'), // none | held | committed | released | pending_recovery
    allowanceCommitted: boolean('allowance_committed').notNull().default(false),
    settlementRetryCount: integer('settlement_retry_count').notNull().default(0),
    expiresAt: timestamp('expires_at').notNull(),
    settledAt: timestamp('settled_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('provider_call_reservations_request_id_idx').on(table.requestId),
  ]
);

// =========================================================================
// PROPOSED STAGE 2A.7F — ATOMIC CUSTOMER ALLOWANCE HOLD OWNERSHIP
// NOT YET MIGRATED. Matches drizzle/0003_stage2a7f_constraints_and_holds.sql.
// Every allowance hold belongs 1:1 to a single logical_request_id and transitions
// atomically with managed_ai_monthly_usage / managed_ai_daily_usage / admin_dev_allowance_usage.
// =========================================================================
export const customerAllowanceHolds = pgTable(
  'customer_allowance_holds',
  {
    id: serial('id').primaryKey(),
    logicalRequestId: text('logical_request_id')
      .notNull()
      .unique()
      .references(() => refinementRequests.logicalRequestId, { onDelete: 'cascade' }),
    workspaceId: integer('workspace_id')
      .references(() => workspaces.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    periodKey: text('period_key').notNull(), // Original UTC YYYY-MM
    dayKey: text('day_key').notNull(), // Original UTC YYYY-MM-DD
    isAdminDev: boolean('is_admin_dev').notNull().default(false),
    monthlyLimit: integer('monthly_limit').notNull(),
    dailyLimit: integer('daily_limit').notNull(),
    status: text('status').notNull().default('held'), // held | committed | released | expired_released
    provider: text('provider').notNull().default(''),
    model: text('model').notNull().default(''),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    expiresAt: timestamp('expires_at').notNull(),
    settledAt: timestamp('settled_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('customer_allowance_holds_logical_id_idx').on(table.logicalRequestId),
  ]
);

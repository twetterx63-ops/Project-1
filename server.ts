import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';

import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import { db } from './src/db/index.ts';
import {
  activityLogs,
  agentEvents,
  budgets,
  governanceRules,
  managedAiDailyUsage,
  managedAiMonthlyUsage,
  modelPricing,
  policyAssessments,
  policyFindings,
  policyLibrary,
  projects,
  promptStudioHistory,
  subscriptions,
  usageRecords,
  users,
  workspaces,
} from './src/db/schema.ts';
import {
  commitManagedAiSlot,
  deleteAllUserData,
  deleteAssessmentById,
  deletePromptHistoryByIdForOwner,
  deleteProviderConnectionForOwner,
  ensureReferenceDataSeeded,
  estimateModelCostInr,
  findPromptHistoryByIdempotencyKey,
  getAssessmentByIdWithFindings,
  getManagedAiUsageSnapshot,
  getOrCreateSessionContext,
  getRawProviderConnectionForOwner,
  listAssessmentsWithFindings,
  listGovernanceState,
  listPromptHistoryForOwner,
  listProviderConnectionsForOwner,
  listUsageAndSummary,
  recordAuditLog,
  recordGroqRateLimitSnapshot,
  releaseManagedAiSlot,
  reserveManagedAiSlot,
  scrubAllExpiredPromptContent,
  scrubExpiredPromptContent,
  updatePromptHistoryByIdForOwner,
  updateProviderConnectionStatusForOwner,
  updateProviderDefaultForOwner,
  upsertProviderConnectionForOwner,
  verifyProjectOwnership,
} from './src/db/queries.ts';
import {
  evaluateDeterministicRules,
  redactPromptPreview,
  type FindingClassKey,
  type ProviderKey,
  type SeverityKey,
} from './src/server/policyRules.ts';
import {
  GeminiServiceError,
  generateSaferPromptWithGemini,
  runGeminiContextualAnalysis,
} from './src/server/geminiClient.ts';
import {
  acquireInFlightLock,
  createRateLimiter,
  createRequestDedupeKey,
  errorHandler,
  logStructured,
  releaseInFlightLock,
} from './src/server/middleware.ts';
import {
  CURRENT_KEY_VERSION,
  CredentialConfigError,
  CredentialDecryptError,
  decryptCredential,
  encryptCredential,
  isEncryptionKeyConfigured,
  sanitizeErrorMessage,
} from './src/server/crypto.ts';
import {
  PROMPT_ACTIONS,
  PROMPT_REFINE_JSON_SCHEMA,
  PROMPT_REFINE_OUTPUT_SCHEMA,
  PROMPT_STYLES,
  ProviderRequestError,
  buildKnowledgeGuidedRefinementInstructions,
  getProviderAdapter,
  type VerifiedModelInfo,
} from './src/server/providers.ts';
import {
  GENERIC_TARGET_PROFILES,
  GroqRateLimitError,
  OllamaSecurityError,
  currentUtcDayKey,
  currentUtcPeriodKey,
  discoverOllamaModels,
  estimateTokens,
  getManagedAiConfig,
  getNextUtcDayResetIso,
  getNextUtcMonthResetIso,
  getStartupConfigSummary,
  isGroqTextModelEligible,
  refineWithGroq,
  refineWithOllama,
  sharedGroqLimiter,
  type DiscoveredManagedModel,
} from './src/server/managedAi.ts';
import { getProviderReadinessService } from './src/server/providerReadiness.ts';
import {
  getMultiProviderConfig,
  getSafeMultiProviderSummary,
} from './src/server/ai/providerRegistry.ts';
import { defaultHealthTracker } from './src/server/ai/providerHealth.ts';
import { defaultQuotaManager } from './src/server/ai/quotaManager.ts';
import {
  defaultIntelligenceMetrics,
  isVerifiedAdminUser,
} from './src/server/intelligenceMetrics.ts';
import {
  ALLOWED_ENGAGEMENT_EVENTS,
  ALLOWED_ROUTING_DECISIONS,
} from './src/shared/analytics/events.ts';
import { resolvePlanEntitlements } from './src/shared/entitlements.ts';
import { detectScriptInfo } from './src/shared/intelligence/multilingual.ts';
import { analyzePromptIntent } from './src/shared/intelligence/intentAnalyzer.ts';
import { routeManagedRefinement } from './src/server/ai/providerRouter.ts';
import { getBiviaConfig, getSafeBiviaSummary } from './src/server/ai/biviaConfig.ts';
import { defaultBiviaMetrics } from './src/server/ai/biviaMetrics.ts';
import { BiviaAdapter } from './src/server/ai/biviaAdapter.ts';
import { evaluatePromptWithBiviaAdvisory } from './src/server/ai/biviaRouting.ts';
import {
  buildRequestFingerprint,
  defaultPostgresAccountingStore,
  isPostgresDurableAccountingFlagEnabled,
  resolveBiviaAllocationKey,
  startDurableAccountingRecoveryLoop,
} from './src/server/ai/durableAccounting.ts';
import {
  getSafeAdminAllowanceSummary,
  resolveEffectiveMonthlyRefinementLimit,
} from './src/server/ai/adminAllowance.ts';
import { PLAN_ENTITLEMENTS } from './src/server/seedData.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));

// Global basic API rate limiter
const generalLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 120, keyPrefix: 'api' });
const aiLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 20, keyPrefix: 'ai' });

// Stage 2A.7D: Server-level BIVIA adapter wired to PostgreSQL durable accounting store.
const serverBiviaAdapter = new BiviaAdapter({
  durableStore: defaultPostgresAccountingStore,
});

// Health endpoint (non-sensitive)
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'policyguard-api' });
});

// Public read-only Policy Library (official portals + factual summaries)
app.get('/api/policy-library', generalLimiter, async (req, res, next) => {
  try {
    await ensureReferenceDataSeeded();
    const provider = typeof req.query.provider === 'string' ? req.query.provider : 'all';
    const category = typeof req.query.category === 'string' ? req.query.category : 'all';
    const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

    const rows = await db.select().from(policyLibrary).orderBy(policyLibrary.provider, policyLibrary.title);
    const filtered = rows.filter((item) => {
      const okProv = provider === 'all' || item.provider === provider;
      const okCat = category === 'all' || item.category === category;
      const okQ =
        !search ||
        item.title.toLowerCase().includes(search) ||
        item.factualSummary.toLowerCase().includes(search) ||
        item.category.toLowerCase().includes(search);
      return okProv && okCat && okQ;
    });

    res.json({ policies: filtered });
  } catch (err) {
    next(err);
  }
});

// Public read-only Model Pricing reference table
app.get('/api/model-pricing', generalLimiter, async (_req, res, next) => {
  try {
    await ensureReferenceDataSeeded();
    const rows = await db.select().from(modelPricing).orderBy(modelPricing.provider, modelPricing.model);
    res.json({ pricing: rows });
  } catch (err) {
    next(err);
  }
});

// Authenticated session & workspace bootstrap
app.get('/api/me', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? '';
    const displayName = typeof req.user!.name === 'string' ? req.user!.name : undefined;
    const ctx = await getOrCreateSessionContext(uid, email, displayName);
    res.json({
      ...ctx,
      isAdmin: isVerifiedAdminUser(req.user),
    });
  } catch (err) {
    next(err);
  }
});

// Update user privacy / retention / consent preferences
const profileSchema = z.object({
  displayName: z.string().min(1).max(80).optional(),
  workspaceName: z.string().min(2).max(80).optional(),
  aiConsentDefault: z.boolean().optional(),
  storePromptContent: z.boolean().optional(),
  promptRetentionDays: z.number().int().min(1).max(365).optional(),
  onboardingComplete: z.boolean().optional(),
});

app.patch('/api/me/settings', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsed = profileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid settings input.', details: parsed.error.flatten() });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const data = parsed.data;

    await db
      .update(users)
      .set({
        displayName: data.displayName ?? ctx.user.displayName,
        aiConsentDefault: data.aiConsentDefault ?? ctx.user.aiConsentDefault,
        storePromptContent: data.storePromptContent ?? ctx.user.storePromptContent,
        promptRetentionDays: data.promptRetentionDays ?? ctx.user.promptRetentionDays,
        onboardingComplete: data.onboardingComplete ?? ctx.user.onboardingComplete,
        updatedAt: new Date(),
      })
      .where(eq(users.id, ctx.user.id));

    if (data.workspaceName) {
      await db
        .update(workspaces)
        .set({ name: data.workspaceName })
        .where(and(eq(workspaces.id, ctx.workspace.id), eq(workspaces.ownerUserId, ctx.user.id)));
    }

    // Immediately enforce new retention window when shortened or updated
    let scrubbedNow = 0;
    if (data.promptRetentionDays !== undefined) {
      scrubbedNow = await scrubExpiredPromptContent(ctx.workspace.id, data.promptRetentionDays);
    }

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      activityType: 'settings',
      severity: 'Low',
      summary:
        scrubbedNow > 0
          ? `Updated privacy/retention settings and scrubbed ${scrubbedNow} expired prompt(s).`
          : 'Updated workspace privacy and retention settings.',
    });

    const refreshed = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    res.json(refreshed);
  } catch (err) {
    next(err);
  }
});

// GDPR / privacy data deletion (deletes all user workspaces & child rows via FK cascade)
app.delete('/api/me/data', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const deleted = await deleteAllUserData(req.user!.uid);
    logStructured('info', 'user_data_deleted', { deleted });
    res.json({ deleted: true, message: 'All workspace data for this account has been deleted.' });
  } catch (err) {
    next(err);
  }
});

// Change MVP preview plan tier (no real charges — quota/entitlement preview only)
const planSchema = z.object({
  planTier: z.enum(['starter', 'professional', 'business']),
  billingCycle: z.enum(['monthly', 'annual']).optional(),
});

app.patch('/api/subscription', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    if (!isVerifiedAdminUser(req.user)) {
      res.status(403).json({
        error: 'Verified administrator access is required to modify plan entitlements.',
      });
      return;
    }
    const parsed = planSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid plan selection.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const ent = PLAN_ENTITLEMENTS[parsed.data.planTier];
    const [updated] = await db
      .update(subscriptions)
      .set({
        planTier: parsed.data.planTier,
        billingCycle: parsed.data.billingCycle ?? ctx.subscription.billingCycle,
        monthlyAssessmentLimit: ent.monthlyAssessmentLimit,
        monthlyUsageRecordLimit: ent.monthlyUsageRecordLimit,
        maxProjects: ent.maxProjects,
        updatedAt: new Date(),
      })
      .where(eq(subscriptions.workspaceId, ctx.workspace.id))
      .returning();

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      activityType: 'settings',
      severity: 'Low',
      summary: `Preview plan switched to ${ent.label} (no real billing).`,
    });

    res.json({ subscription: updated });
  } catch (err) {
    next(err);
  }
});

// Overview dashboard snapshot from real PostgreSQL workspace data
app.get('/api/overview', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const [assessments, usageData, govState, logs] = await Promise.all([
      listAssessmentsWithFindings(ctx.workspace.id, ctx.user.promptRetentionDays),
      listUsageAndSummary(ctx.workspace.id),
      listGovernanceState(ctx.workspace.id),
      db
        .select()
        .from(activityLogs)
        .where(eq(activityLogs.workspaceId, ctx.workspace.id))
        .orderBy(desc(activityLogs.createdAt))
        .limit(8),
    ]);

    res.json({
      workspace: ctx.workspace,
      subscription: ctx.subscription,
      budget: ctx.budget,
      assessmentsCount: assessments.length,
      highRiskCount: assessments.filter((a) => a.severity === 'High' || a.severity === 'Critical').length,
      recentAssessments: assessments.slice(0, 5),
      usageRecords: usageData.records,
      projectsCount: usageData.projects.length,
      recentEvents: govState.events.slice(0, 5),
      pendingApprovalsCount: govState.events.filter((e) => e.decision === 'Review').length,
      recentLogs: logs,
    });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// PHASE 2 & 4 — POLICY ASSESSMENTS (Deterministic + Consent-Gated Gemini)
// =========================================================================
const previewSchema = z.object({
  provider: z.enum(['openai', 'anthropic', 'gemini']),
  promptText: z.string().min(3, 'Prompt must be at least 3 characters.').max(12000),
});

// Public server-side deterministic preview (NO auth, NO DB persistence, NEVER invokes Gemini)
app.post('/api/assessments/preview', generalLimiter, (req, res) => {
  const parsed = previewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid assessment input.' });
    return;
  }
  const { provider, promptText } = parsed.data;
  const det = evaluateDeterministicRules(provider as ProviderKey, promptText);
  const redactedPreview = redactPromptPreview(promptText);

  res.json({
    preview: {
      provider,
      promptPreview: redactedPreview,
      engineMode: 'deterministic',
      aiConsentUsed: false,
      severity: det.severity,
      riskScore: det.riskScore,
      category: det.category,
      findingsCount: det.findings.length,
      saferAlternative: det.saferAlternative,
      conceptualDiffs: det.conceptualDiffs,
      findings: det.findings.map((f, idx) => ({
        id: -(idx + 1),
        source: 'deterministic',
        ...f,
      })),
      createdAt: new Date().toISOString(),
    },
  });
});

const assessSchema = z.object({
  provider: z.enum(['openai', 'anthropic', 'gemini']),
  promptText: z.string().min(3, 'Prompt must be at least 3 characters.').max(12000),
  aiConsent: z.boolean().default(false),
  parentAssessmentId: z.number().int().positive().nullable().optional(),
});

app.get('/api/assessments', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const rows = await listAssessmentsWithFindings(ctx.workspace.id, ctx.user.promptRetentionDays);
    res.json({ assessments: rows });
  } catch (err) {
    next(err);
  }
});

app.post('/api/assessments', aiLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  let dedupeKey: string | null = null;
  try {
    const parsed = assessSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid assessment input.' });
      return;
    }

    const { provider, promptText, aiConsent, parentAssessmentId } = parsed.data;
    const idempotencyHeader =
      typeof req.headers['idempotency-key'] === 'string' && req.headers['idempotency-key'].trim()
        ? req.headers['idempotency-key'].trim().slice(0, 128)
        : null;
    dedupeKey = createRequestDedupeKey(
      'assess',
      req.user!.uid,
      idempotencyHeader ?? { provider, promptText, aiConsent, parentAssessmentId: parentAssessmentId ?? null }
    );
    if (!acquireInFlightLock(dedupeKey)) {
      dedupeKey = null;
      res.status(409).json({
        error: 'An identical assessment request is already in progress. Please wait for it to finish.',
      });
      return;
    }

    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');

    // Enforce plan quota
    if (ctx.subscription.assessmentsUsed >= ctx.subscription.monthlyAssessmentLimit) {
      res.status(429).json({
        error: `Monthly assessment quota reached (${ctx.subscription.monthlyAssessmentLimit} on ${ctx.subscription.planTier} preview plan).`,
      });
      return;
    }

    // Validate reassessment parent lineage belongs to caller's workspace
    let validatedParentId: number | null = null;
    let revisionNumber = 1;
    if (parentAssessmentId) {
      const parentRows = await db
        .select({
          id: policyAssessments.id,
          revisionNumber: policyAssessments.revisionNumber,
        })
        .from(policyAssessments)
        .where(
          and(
            eq(policyAssessments.id, parentAssessmentId),
            eq(policyAssessments.workspaceId, ctx.workspace.id)
          )
        )
        .limit(1);
      if (!parentRows[0]) {
        res.status(404).json({ error: 'Parent assessment not found in your workspace.' });
        return;
      }
      validatedParentId = parentRows[0].id;
      revisionNumber = parentRows[0].revisionNumber + 1;
    }

    const det = evaluateDeterministicRules(provider as ProviderKey, promptText);

    let engineMode: 'deterministic' | 'deterministic_plus_gemini' = 'deterministic';
    let geminiSummary = '';
    let finalSaferAlternative = det.saferAlternative;
    let finalSeverity: SeverityKey = det.severity;
    let finalScore = det.riskScore;
    const combinedFindings = det.findings.map((f) => ({
      ...f,
      source: 'deterministic' as 'deterministic' | 'gemini_contextual',
    }));

    const severityRank: Record<SeverityKey, number> = { Low: 1, Medium: 2, High: 3, Critical: 4 };

    // Only invoke external Gemini when user explicitly consented AND zero-budget mode permits it
    const allowPaidGeminiPolicy =
      !getMultiProviderConfig().freeOnly ||
      process.env.ALLOW_PAID_GEMINI_POLICY_ANALYSIS === 'true';
    if (aiConsent === true && !allowPaidGeminiPolicy) {
      geminiSummary =
        'External contextual AI analysis is disabled in zero-budget mode. Deterministic policy rules were evaluated locally on the server with zero external AI calls.';
    } else if (aiConsent === true) {
      try {
        const aiResult = await runGeminiContextualAnalysis(
          provider as ProviderKey,
          promptText,
          det.findings.map((f) => f.category)
        );
        engineMode = 'deterministic_plus_gemini';
        geminiSummary = aiResult.summary;
        if (aiResult.saferPromptSuggestion?.trim()) {
          finalSaferAlternative = aiResult.saferPromptSuggestion.trim();
        }
        if (severityRank[aiResult.contextualSeverity] > severityRank[finalSeverity]) {
          finalSeverity = aiResult.contextualSeverity;
        }
        // Blend contextual findings without duplicating deterministic categories
        const existingCats = new Set(combinedFindings.map((f) => f.category.toLowerCase()));
        let added = 0;
        for (const f of aiResult.additionalFindings.slice(0, 4)) {
          if (!existingCats.has(f.category.toLowerCase())) {
            combinedFindings.push({
              findingCode: `PG-AI-${String(added + 1).padStart(3, '0')}`,
              source: 'gemini_contextual',
              category: f.category,
              findingClass: f.findingClass as FindingClassKey,
              severity: f.severity,
              title: f.title,
              explanation: f.explanation,
              detectedEvidence: 'Contextual review (Gemini)',
              recommendedAction: f.recommendedAction,
              saferAlternative: finalSaferAlternative,
              policyReferenceLabel:
                provider === 'openai'
                  ? 'OpenAI Usage Policies (official portal)'
                  : provider === 'anthropic'
                    ? 'Anthropic Usage Policy (official portal)'
                    : 'Google Generative AI Prohibited Use (official portal)',
              policyReferenceUrl:
                provider === 'openai'
                  ? 'https://openai.com/policies/usage-policies/'
                  : provider === 'anthropic'
                    ? 'https://www.anthropic.com/legal/aup'
                    : 'https://policies.google.com/terms/generative-ai/use-policy',
            });
            added += 1;
          }
        }
        if (aiResult.contextualSeverity === 'Critical' && finalScore < 78) finalScore = 78;
        else if (aiResult.contextualSeverity === 'High' && finalScore < 58) finalScore = 58;
        else if (aiResult.contextualSeverity === 'Medium' && finalScore < 32) finalScore = 32;
      } catch (aiErr) {
        const status = aiErr instanceof GeminiServiceError ? aiErr.statusCode : 502;
        const attempts = aiErr instanceof GeminiServiceError ? aiErr.attempts : 1;
        logStructured('warn', 'gemini_contextual_analysis_failed', {
          status,
          attempts,
          reason: aiErr instanceof Error ? aiErr.message : 'Unknown error',
        });
        res.status(status).json({
          error:
            aiErr instanceof Error
              ? `Contextual AI analysis failed: ${aiErr.message} Uncheck external AI consent to run deterministic rules only.`
              : 'Contextual AI analysis failed. Please try again or run deterministic rules only.',
        });
        return;
      }
    }

    const storeFull = ctx.user.storePromptContent;
    const redactedPreview = redactPromptPreview(promptText);

    const [saved] = await db
      .insert(policyAssessments)
      .values({
        workspaceId: ctx.workspace.id,
        userId: ctx.user.id,
        provider,
        promptText: storeFull ? promptText : '',
        promptStored: storeFull,
        promptPreview: redactedPreview,
        parentAssessmentId: validatedParentId,
        revisionNumber,
        aiConsentUsed: aiConsent === true,
        engineMode,
        severity: finalSeverity,
        riskScore: Math.min(96, finalScore),
        category: det.findings.length > 0 ? det.category : combinedFindings[0]?.category ?? det.category,
        findingsCount: combinedFindings.length,
        saferAlternative: finalSaferAlternative,
        conceptualDiffsJson: JSON.stringify(det.conceptualDiffs),
        geminiSummary,
      })
      .returning();

    if (combinedFindings.length > 0) {
      await db.insert(policyFindings).values(
        combinedFindings.map((f) => ({
          assessmentId: saved.id,
          workspaceId: ctx.workspace.id,
          ...f,
        }))
      );
    }

    await db
      .update(subscriptions)
      .set({
        assessmentsUsed: sql`${subscriptions.assessmentsUsed} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(subscriptions.id, ctx.subscription.id));

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      projectLabel: ctx.workspace.name,
      provider,
      activityType: 'policy_assessment',
      severity: finalSeverity,
      summary: `Policy assessment (${engineMode}${revisionNumber > 1 ? `, rev #${revisionNumber}` : ''}): ${saved.category} · ${combinedFindings.length} finding(s).`,
      decision: finalSeverity === 'Critical' || finalSeverity === 'High' ? 'Blocked' : finalSeverity === 'Medium' ? 'Review' : 'Allowed',
    });

    const fullFindings = await db
      .select()
      .from(policyFindings)
      .where(eq(policyFindings.assessmentId, saved.id));

    res.status(201).json({
      assessment: {
        ...saved,
        conceptualDiffs: det.conceptualDiffs,
        findings: fullFindings,
      },
    });
  } catch (err) {
    next(err);
  } finally {
    if (dedupeKey) releaseInFlightLock(dedupeKey);
  }
});

// Dedicated consent-gated safer prompt generator for a saved assessment
const saferPromptSchema = z.object({
  aiConsent: z.boolean().default(false),
  customContext: z.string().max(400).optional(),
  overridePromptText: z.string().min(3).max(12000).optional(),
});

app.post('/api/assessments/:id/safer-prompt', aiLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  let dedupeKey: string | null = null;
  try {
    const assessmentId = Number(req.params.id);
    if (!Number.isInteger(assessmentId) || assessmentId <= 0) {
      res.status(400).json({ error: 'Invalid assessment ID.' });
      return;
    }
    const parsed = saferPromptSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid safer prompt request.' });
      return;
    }

    const idempotencyHeader =
      typeof req.headers['idempotency-key'] === 'string' && req.headers['idempotency-key'].trim()
        ? req.headers['idempotency-key'].trim().slice(0, 128)
        : null;
    dedupeKey = createRequestDedupeKey(
      `safer-prompt:${assessmentId}`,
      req.user!.uid,
      idempotencyHeader ?? {
        aiConsent: parsed.data.aiConsent,
        customContext: parsed.data.customContext ?? '',
        overridePromptText: parsed.data.overridePromptText ?? '',
      }
    );
    if (!acquireInFlightLock(dedupeKey)) {
      dedupeKey = null;
      res.status(409).json({
        error: 'An identical safer-prompt request is already in progress. Please wait for it to finish.',
      });
      return;
    }

    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const existing = await getAssessmentByIdWithFindings(
      ctx.workspace.id,
      assessmentId,
      ctx.user.promptRetentionDays
    );
    if (!existing) {
      res.status(404).json({ error: 'Assessment not found.' });
      return;
    }

    const sourcePrompt =
      parsed.data.overridePromptText?.trim() ||
      (existing.promptStored && existing.promptText ? existing.promptText : existing.promptPreview);

    if (!sourcePrompt || sourcePrompt.trim().length < 3) {
      res.status(400).json({
        error: 'No stored prompt text available. Re-enter the prompt in the editor to generate a safer rewrite.',
      });
      return;
    }

    const allowPaidGeminiPolicy =
      !getMultiProviderConfig().freeOnly ||
      process.env.ALLOW_PAID_GEMINI_POLICY_ANALYSIS === 'true';
    if (parsed.data.aiConsent !== true || !allowPaidGeminiPolicy) {
      const det = evaluateDeterministicRules(existing.provider as ProviderKey, sourcePrompt);
      res.json({
        saferAlternative: det.saferAlternative || existing.saferAlternative,
        explanation:
          parsed.data.aiConsent === true && !allowPaidGeminiPolicy
            ? 'Deterministic rule-based rewrite suggestion. External Gemini contextual rewriting is disabled while zero-budget mode is active.'
            : 'Deterministic rule-based rewrite suggestion. Enable explicit AI consent to refine further with Gemini.',
        keyChanges: det.conceptualDiffs.map((d) => `${d.area}: ${d.saferApproach}`),
        engineUsed: 'deterministic',
      });
      return;
    }

    try {
      const aiRewrite = await generateSaferPromptWithGemini(
        existing.provider as ProviderKey,
        sourcePrompt,
        existing.findings.map((f) => f.category),
        parsed.data.customContext
      );

      await db
        .update(policyAssessments)
        .set({ saferAlternative: aiRewrite.saferPrompt })
        .where(
          and(
            eq(policyAssessments.id, existing.id),
            eq(policyAssessments.workspaceId, ctx.workspace.id)
          )
        );

      await recordAuditLog({
        workspaceId: ctx.workspace.id,
        userId: ctx.user.id,
        actorLabel: ctx.user.displayName || ctx.user.email,
        projectLabel: ctx.workspace.name,
        provider: existing.provider,
        activityType: 'policy_assessment',
        severity: 'Low',
        summary: `Generated consent-gated Gemini safer prompt rewrite for assessment #${existing.id}.`,
        decision: 'Allowed',
      });

      res.json({
        saferAlternative: aiRewrite.saferPrompt,
        explanation: aiRewrite.explanation,
        keyChanges: aiRewrite.keyChanges,
        engineUsed: 'gemini',
      });
    } catch (aiErr) {
      const status = aiErr instanceof GeminiServiceError ? aiErr.statusCode : 502;
      const attempts = aiErr instanceof GeminiServiceError ? aiErr.attempts : 1;
      logStructured('warn', 'gemini_safer_prompt_failed', {
        status,
        attempts,
        reason: aiErr instanceof Error ? aiErr.message : 'Unknown error',
      });
      res.status(status).json({
        error:
          aiErr instanceof Error
            ? `Safer prompt AI generation failed: ${aiErr.message}`
            : 'Safer prompt AI generation failed. Please try again.',
      });
    }
  } catch (err) {
    next(err);
  } finally {
    if (dedupeKey) releaseInFlightLock(dedupeKey);
  }
});

// Workspace-scoped assessment deletion (cascades to policy_findings)
app.delete('/api/assessments/:id', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const assessmentId = Number(req.params.id);
    if (!Number.isInteger(assessmentId) || assessmentId <= 0) {
      res.status(400).json({ error: 'Invalid assessment ID.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const deleted = await deleteAssessmentById(ctx.workspace.id, assessmentId);
    if (!deleted) {
      res.status(404).json({ error: 'Assessment not found.' });
      return;
    }

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      projectLabel: ctx.workspace.name,
      provider: deleted.provider,
      activityType: 'policy_assessment',
      severity: 'Medium',
      summary: `Deleted assessment #${deleted.id} (${deleted.category}).`,
      decision: 'Allowed',
    });

    res.json({ deleted: true, id: deleted.id });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// PROJECTS CRUD
// =========================================================================
const projectSchema = z.object({
  name: z.string().min(2).max(80),
  description: z.string().max(300).optional(),
  ownerLabel: z.string().max(80).optional(),
  primaryProvider: z.enum(['openai', 'anthropic', 'gemini']).optional(),
  monthlyBudgetInr: z.number().min(0).max(10_000_000).optional(),
});

app.get('/api/projects', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const rows = await db
      .select()
      .from(projects)
      .where(eq(projects.workspaceId, ctx.workspace.id))
      .orderBy(desc(projects.createdAt));
    res.json({ projects: rows });
  } catch (err) {
    next(err);
  }
});

app.post('/api/projects', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsed = projectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid project input.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const existing = await db
      .select()
      .from(projects)
      .where(eq(projects.workspaceId, ctx.workspace.id));

    if (existing.length >= ctx.subscription.maxProjects) {
      res.status(429).json({
        error: `Project limit reached (${ctx.subscription.maxProjects} on ${ctx.subscription.planTier} preview plan).`,
      });
      return;
    }

    const [created] = await db
      .insert(projects)
      .values({
        workspaceId: ctx.workspace.id,
        name: parsed.data.name,
        description: parsed.data.description ?? '',
        ownerLabel: parsed.data.ownerLabel || ctx.user.displayName || ctx.user.email,
        primaryProvider: parsed.data.primaryProvider ?? 'openai',
        monthlyBudgetInr: parsed.data.monthlyBudgetInr ?? 5000,
      })
      .returning();

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      projectLabel: created.name,
      provider: created.primaryProvider,
      activityType: 'project',
      summary: `Created project "${created.name}".`,
    });

    res.status(201).json({ project: created });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/projects/:id', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const projectId = Number(req.params.id);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const deleted = await db
      .delete(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, ctx.workspace.id)))
      .returning();
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      projectLabel: deleted[0].name,
      activityType: 'project',
      severity: 'Medium',
      summary: `Deleted project "${deleted[0].name}".`,
    });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// PHASE 5 — USAGE INTELLIGENCE (Manual + CSV Import + Budget)
// =========================================================================
const usageItemSchema = z.object({
  projectId: z.number().int().positive().nullable().optional(),
  provider: z.enum(['openai', 'anthropic', 'gemini']),
  model: z.string().min(1).max(100),
  inputTokens: z.number().int().min(0).max(100_000_000),
  outputTokens: z.number().int().min(0).max(100_000_000),
  recordedCostInr: z.number().min(0).max(10_000_000).optional(),
  costBasis: z.enum(['actual', 'estimated']).default('estimated'),
  usageDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format.'),
  note: z.string().max(240).optional(),
});

async function computeEstimatedCostInr(
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens: number
): Promise<number> {
  const rows = await db
    .select()
    .from(modelPricing)
    .where(and(eq(modelPricing.provider, provider), eq(modelPricing.model, model)))
    .limit(1);
  if (!rows[0]) return 0;
  const p = rows[0];
  const usd =
    (inputTokens / 1_000_000) * p.inputPricePerMillionUsd +
    (outputTokens / 1_000_000) * p.outputPricePerMillionUsd;
  return Math.round(usd * p.usdToInrRate * 100) / 100;
}

app.get('/api/usage', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const data = await listUsageAndSummary(ctx.workspace.id);
    res.json(data);
  } catch (err) {
    next(err);
  }
});

app.post('/api/usage', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsed = usageItemSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid usage record.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');

    if (ctx.subscription.usageRecordsUsed >= ctx.subscription.monthlyUsageRecordLimit) {
      res.status(429).json({
        error: `Monthly usage record quota reached (${ctx.subscription.monthlyUsageRecordLimit}).`,
      });
      return;
    }

    const d = parsed.data;
    const validProject = await verifyProjectOwnership(ctx.workspace.id, d.projectId ?? null);
    if (d.projectId && !validProject) {
      res.status(404).json({ error: 'Project not found in your workspace.' });
      return;
    }

    let costInr = d.recordedCostInr ?? 0;
    let costBasis = d.costBasis;
    if (d.recordedCostInr === undefined || d.costBasis === 'estimated') {
      const est = await computeEstimatedCostInr(d.provider, d.model, d.inputTokens, d.outputTokens);
      if (d.recordedCostInr === undefined) {
        costInr = est;
        costBasis = 'estimated';
      }
    }

    const [created] = await db
      .insert(usageRecords)
      .values({
        workspaceId: ctx.workspace.id,
        projectId: validProject?.id ?? null,
        provider: d.provider,
        model: d.model,
        inputTokens: d.inputTokens,
        outputTokens: d.outputTokens,
        recordedCostInr: costInr,
        costBasis,
        usageDate: d.usageDate,
        source: 'manual',
        note: d.note ?? '',
      })
      .returning();

    await db
      .update(subscriptions)
      .set({
        usageRecordsUsed: sql`${subscriptions.usageRecordsUsed} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(subscriptions.id, ctx.subscription.id));

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      projectLabel: validProject?.name ?? '',
      provider: d.provider,
      activityType: 'usage_import',
      summary: `Logged ${d.model} usage (${d.inputTokens} in / ${d.outputTokens} out, ${costBasis}).`,
    });

    res.status(201).json({ record: created });
  } catch (err) {
    next(err);
  }
});

const csvImportSchema = z.object({
  rows: z.array(usageItemSchema).min(1).max(200),
});

app.post('/api/usage/import', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsed = csvImportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid CSV rows.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const batchId = `csv-${Date.now()}`;

    const toInsert = [];
    for (const r of parsed.data.rows) {
      const validProject = await verifyProjectOwnership(ctx.workspace.id, r.projectId ?? null);
      if (r.projectId && !validProject) {
        res.status(404).json({ error: 'One or more referenced projects do not belong to your workspace.' });
        return;
      }
      const costInr =
        r.recordedCostInr !== undefined
          ? r.recordedCostInr
          : await computeEstimatedCostInr(r.provider, r.model, r.inputTokens, r.outputTokens);
      toInsert.push({
        workspaceId: ctx.workspace.id,
        projectId: validProject?.id ?? null,
        provider: r.provider,
        model: r.model,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        recordedCostInr: costInr,
        costBasis: r.recordedCostInr !== undefined ? r.costBasis : 'estimated',
        usageDate: r.usageDate,
        source: 'csv',
        batchId,
        note: r.note ?? '',
      });
    }

    const inserted = await db.insert(usageRecords).values(toInsert).returning();

    await db
      .update(subscriptions)
      .set({
        usageRecordsUsed: sql`${subscriptions.usageRecordsUsed} + ${inserted.length}`,
        updatedAt: new Date(),
      })
      .where(eq(subscriptions.id, ctx.subscription.id));

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      activityType: 'usage_import',
      summary: `Imported ${inserted.length} usage record(s) from CSV (batch ${batchId}).`,
    });

    res.status(201).json({ importedCount: inserted.length, batchId });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/usage/:id', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid record ID.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const deleted = await db
      .delete(usageRecords)
      .where(and(eq(usageRecords.id, id), eq(usageRecords.workspaceId, ctx.workspace.id)))
      .returning();
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Record not found.' });
      return;
    }
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

const budgetSchema = z.object({
  monthlyCapInr: z.number().min(500).max(50_000_000),
  threshold50Enabled: z.boolean().optional(),
  threshold75Enabled: z.boolean().optional(),
  threshold90Enabled: z.boolean().optional(),
});

app.patch('/api/budget', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsed = budgetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid budget value (minimum ₹500).' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const [updated] = await db
      .update(budgets)
      .set({
        monthlyCapInr: parsed.data.monthlyCapInr,
        threshold50Enabled: parsed.data.threshold50Enabled ?? ctx.budget.threshold50Enabled,
        threshold75Enabled: parsed.data.threshold75Enabled ?? ctx.budget.threshold75Enabled,
        threshold90Enabled: parsed.data.threshold90Enabled ?? ctx.budget.threshold90Enabled,
        updatedAt: new Date(),
      })
      .where(eq(budgets.workspaceId, ctx.workspace.id))
      .returning();

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      activityType: 'settings',
      summary: `Updated monthly budget cap to ₹${Math.round(parsed.data.monthlyCapInr)}.`,
    });

    res.json({ budget: updated });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// PHASE 6 — AGENT GOVERNANCE (Rules + Simulated Event Approvals)
// =========================================================================
app.get('/api/governance', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const state = await listGovernanceState(ctx.workspace.id);
    res.json(state);
  } catch (err) {
    next(err);
  }
});

const ruleSchema = z.object({
  projectId: z.number().int().positive().nullable().optional(),
  name: z.string().min(3).max(120),
  description: z.string().max(300).default(''),
  actionType: z.enum([
    'secret_file',
    'db_delete',
    'env_access',
    'network_egress',
    'terminal_destructive',
    'dependency_install',
    'code_edit',
    'file_read',
  ]),
  defaultDecision: z.enum(['Allowed', 'Review', 'Blocked']).default('Review'),
});

app.post('/api/governance/rules', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsed = ruleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid rule input.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const proj = await verifyProjectOwnership(ctx.workspace.id, parsed.data.projectId ?? null);
    if (parsed.data.projectId && !proj) {
      res.status(404).json({ error: 'Project not found in your workspace.' });
      return;
    }

    const [created] = await db
      .insert(governanceRules)
      .values({
        workspaceId: ctx.workspace.id,
        projectId: proj?.id ?? null,
        name: parsed.data.name,
        description: parsed.data.description,
        actionType: parsed.data.actionType,
        defaultDecision: parsed.data.defaultDecision,
        enabled: true,
      })
      .returning();

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      projectLabel: proj?.name ?? '',
      activityType: 'governance',
      summary: `Created governance rule "${created.name}".`,
    });

    res.status(201).json({ rule: created });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/governance/rules/:id', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const ruleId = Number(req.params.id);
    const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!Number.isInteger(ruleId) || !parsed.success) {
      res.status(400).json({ error: 'Invalid rule update.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const [updated] = await db
      .update(governanceRules)
      .set({ enabled: parsed.data.enabled })
      .where(and(eq(governanceRules.id, ruleId), eq(governanceRules.workspaceId, ctx.workspace.id)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Rule not found.' });
      return;
    }

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      activityType: 'governance',
      summary: `${updated.enabled ? 'Enabled' : 'Disabled'} governance rule "${updated.name}".`,
    });

    res.json({ rule: updated });
  } catch (err) {
    next(err);
  }
});

const eventSchema = z.object({
  projectId: z.number().int().positive().nullable().optional(),
  agentName: z.string().min(2).max(80),
  provider: z.enum(['openai', 'anthropic', 'gemini']),
  actionType: z.enum([
    'secret_file',
    'db_delete',
    'env_access',
    'network_egress',
    'terminal_destructive',
    'dependency_install',
    'code_edit',
    'file_read',
  ]),
  actionSummary: z.string().min(3).max(160),
  detail: z.string().max(300).default(''),
});

app.post('/api/governance/events', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsed = eventSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid agent event.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const proj = await verifyProjectOwnership(ctx.workspace.id, parsed.data.projectId ?? null);
    if (parsed.data.projectId && !proj) {
      res.status(404).json({ error: 'Project not found in your workspace.' });
      return;
    }

    // Evaluate against active workspace governance rules
    const activeRules = await db
      .select()
      .from(governanceRules)
      .where(
        and(
          eq(governanceRules.workspaceId, ctx.workspace.id),
          eq(governanceRules.enabled, true),
          eq(governanceRules.actionType, parsed.data.actionType)
        )
      );

    const matchedRule = activeRules[0] ?? null;
    const highRiskTypes = new Set(['secret_file', 'db_delete', 'terminal_destructive']);
    const riskSeverity: SeverityKey = highRiskTypes.has(parsed.data.actionType)
      ? 'High'
      : parsed.data.actionType === 'env_access' || parsed.data.actionType === 'network_egress'
        ? 'Medium'
        : 'Low';

    const decision = matchedRule ? matchedRule.defaultDecision : riskSeverity === 'Low' ? 'Allowed' : 'Review';

    const [created] = await db
      .insert(agentEvents)
      .values({
        workspaceId: ctx.workspace.id,
        projectId: proj?.id ?? null,
        agentName: parsed.data.agentName,
        provider: parsed.data.provider,
        actionType: parsed.data.actionType,
        actionSummary: parsed.data.actionSummary,
        detail: redactPromptPreview(parsed.data.detail),
        riskSeverity,
        matchedRuleId: matchedRule?.id ?? null,
        decision,
      })
      .returning();

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: parsed.data.agentName,
      projectLabel: proj?.name ?? '',
      provider: parsed.data.provider,
      activityType: 'governance',
      severity: riskSeverity,
      summary: `Simulated event evaluated: ${parsed.data.actionSummary} -> ${decision}.`,
      decision: decision as 'Allowed' | 'Review' | 'Blocked',
    });

    res.status(201).json({ event: created });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/governance/events/:id/decision', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    const parsed = z.object({ decision: z.enum(['Allowed', 'Review', 'Blocked']) }).safeParse(req.body);
    if (!Number.isInteger(id) || !parsed.success) {
      res.status(400).json({ error: 'Invalid decision request.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const [updated] = await db
      .update(agentEvents)
      .set({
        decision: parsed.data.decision,
        reviewedByUid: ctx.user.uid,
        reviewedAt: new Date(),
      })
      .where(and(eq(agentEvents.id, id), eq(agentEvents.workspaceId, ctx.workspace.id)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Agent event not found.' });
      return;
    }

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      provider: updated.provider,
      activityType: 'approval',
      severity: updated.riskSeverity as SeverityKey,
      summary: `Simulated agent action "${updated.actionSummary}" marked ${parsed.data.decision}.`,
      decision: parsed.data.decision,
    });

    res.json({ event: updated });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// PHASE 7 — PERSISTENT ACTIVITY LOGS
// =========================================================================
app.get('/api/activity-logs', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const rows = await db
      .select()
      .from(activityLogs)
      .where(eq(activityLogs.workspaceId, ctx.workspace.id))
      .orderBy(desc(activityLogs.createdAt))
      .limit(200);
    res.json({ logs: rows });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// PERSONAL AI HUB — BYOK PROVIDER CONNECTIONS (INDIVIDUAL OWNERSHIP)
// =========================================================================

const providerParamSchema = z.enum(['openai', 'anthropic', 'gemini']);

app.get('/api/providers', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const connections = await listProviderConnectionsForOwner(ctx.workspace.id, ctx.user.id);
    res.json({
      byokEnabled: getManagedAiConfig().byokEnabled,
      encryptionConfigured: isEncryptionKeyConfigured(),
      connections,
    });
  } catch (err) {
    next(err);
  }
});

const connectProviderSchema = z.object({
  apiKey: z.string().trim().min(10, 'API key is too short.').max(300),
  testNow: z.boolean().optional().default(true),
  setAsDefault: z.boolean().optional(),
  defaultModel: z.string().trim().max(120).optional(),
});

app.post('/api/providers/:provider/connect', aiLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  let plainKey = '';
  try {
    if (!getManagedAiConfig().byokEnabled) {
      res.status(403).json({
        error:
          'BYOK provider connections (OpenAI, Anthropic, and Gemini) are disabled in this Groq-only free-tier configuration.',
      });
      return;
    }

    const pParsed = providerParamSchema.safeParse(req.params.provider);
    if (!pParsed.success) {
      res.status(400).json({ error: 'Unsupported AI provider.' });
      return;
    }
    const provider = pParsed.data as ProviderKey;

    if (!isEncryptionKeyConfigured()) {
      res.status(503).json({
        error:
          'Server credential encryption key (CREDENTIALS_ENCRYPTION_KEY) is not configured. Set it in server environment secrets before connecting API keys.',
      });
      return;
    }

    const parsed = connectProviderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid provider connection request.', details: parsed.error.flatten() });
      return;
    }

    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    plainKey = parsed.data.apiKey;

    // Test connection & discover real usable models before saving (when requested)
    let status: 'verified' | 'error' | 'untested' = 'untested';
    let lastError = '';
    let lastTestedAt: Date | null = null;
    let verifiedModels: VerifiedModelInfo[] = [];
    let modelsVerifiedAt: Date | null = null;
    let chosenDefaultModel = '';

    if (parsed.data.testNow) {
      const adapter = getProviderAdapter(provider);
      const testRes = await adapter.testConnection(plainKey);
      lastTestedAt = new Date();
      status = testRes.status;
      lastError = sanitizeErrorMessage(testRes.errorMessage, plainKey);
      if (testRes.ok) {
        verifiedModels = testRes.models;
        modelsVerifiedAt = new Date();
        if (parsed.data.defaultModel && verifiedModels.some((m) => m.id === parsed.data.defaultModel)) {
          chosenDefaultModel = parsed.data.defaultModel;
        } else {
          chosenDefaultModel = verifiedModels[0]?.id ?? '';
        }
      }
    }

    const encrypted = encryptCredential(plainKey, {
      workspaceId: ctx.workspace.id,
      ownerUserId: ctx.user.id,
      provider,
      keyVersion: CURRENT_KEY_VERSION,
    });

    const saved = await upsertProviderConnectionForOwner({
      workspaceId: ctx.workspace.id,
      ownerUserId: ctx.user.id,
      provider,
      keyCiphertext: encrypted.ciphertext,
      keyIv: encrypted.iv,
      keyAuthTag: encrypted.authTag,
      keyVersion: encrypted.keyVersion,
      keyLast4: encrypted.last4,
      status,
      lastError,
      lastTestedAt,
      availableModelsJson: JSON.stringify(verifiedModels),
      modelsVerifiedAt,
      defaultModel: chosenDefaultModel,
      setAsDefault: parsed.data.setAsDefault,
    });

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      provider,
      activityType: 'settings',
      severity: 'Low',
      summary: `Connected personal ${provider} BYOK credential (${saved.status})`,
      decision: 'Allowed',
    });

    res.status(200).json({
      connection: saved,
      testOk: status === 'verified',
    });
  } catch (err) {
    if (err instanceof CredentialConfigError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    next(err);
  } finally {
    plainKey = '';
  }
});

const testProviderSchema = z.object({
  apiKey: z.string().trim().min(10).max(300).optional(),
});

app.post('/api/providers/:provider/test', aiLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  let plainKey = '';
  try {
    if (!getManagedAiConfig().byokEnabled) {
      res.status(403).json({
        error:
          'BYOK provider testing (OpenAI, Anthropic, and Gemini) is disabled in this Groq-only free-tier configuration.',
      });
      return;
    }

    const pParsed = providerParamSchema.safeParse(req.params.provider);
    if (!pParsed.success) {
      res.status(400).json({ error: 'Unsupported AI provider.' });
      return;
    }
    const provider = pParsed.data as ProviderKey;
    const parsed = testProviderSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid test request body.' });
      return;
    }

    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const adapter = getProviderAdapter(provider);

    if (parsed.data.apiKey) {
      // Ad-hoc test of unsaved key without persisting it
      plainKey = parsed.data.apiKey;
      const testRes = await adapter.testConnection(plainKey);
      res.json({
        ok: testRes.ok,
        status: testRes.status,
        models: testRes.models,
        errorMessage: sanitizeErrorMessage(testRes.errorMessage, plainKey),
        persisted: false,
      });
      return;
    }

    // Re-test the authenticated owner's saved personal credential
    const raw = await getRawProviderConnectionForOwner(ctx.workspace.id, ctx.user.id, provider);
    if (!raw) {
      res.status(404).json({ error: `No personal ${provider} API key is connected for your account.` });
      return;
    }

    plainKey = decryptCredential(
      {
        ciphertext: raw.keyCiphertext,
        iv: raw.keyIv,
        authTag: raw.keyAuthTag,
        keyVersion: raw.keyVersion,
      },
      {
        workspaceId: ctx.workspace.id,
        ownerUserId: ctx.user.id,
        provider,
        keyVersion: raw.keyVersion,
      }
    );

    const testRes = await adapter.testConnection(plainKey);
    const now = new Date();
    const safeError = sanitizeErrorMessage(testRes.errorMessage, plainKey);
    let nextDefaultModel = raw.defaultModel;
    if (testRes.ok && (!nextDefaultModel || !testRes.models.some((m) => m.id === nextDefaultModel))) {
      nextDefaultModel = testRes.models[0]?.id ?? '';
    }

    const updated = await updateProviderConnectionStatusForOwner({
      workspaceId: ctx.workspace.id,
      ownerUserId: ctx.user.id,
      provider,
      status: testRes.status,
      lastError: safeError,
      lastTestedAt: now,
      availableModelsJson: testRes.ok ? JSON.stringify(testRes.models) : undefined,
      modelsVerifiedAt: testRes.ok ? now : undefined,
      defaultModel: testRes.ok ? nextDefaultModel : undefined,
    });

    res.json({
      ok: testRes.ok,
      status: testRes.status,
      models: testRes.models,
      errorMessage: safeError,
      connection: updated,
      persisted: true,
    });
  } catch (err) {
    if (err instanceof CredentialConfigError || err instanceof CredentialDecryptError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    next(err);
  } finally {
    plainKey = '';
  }
});

const patchProviderSchema = z.object({
  isDefault: z.boolean().optional(),
  defaultModel: z.string().trim().min(1).max(120).optional(),
});

app.patch('/api/providers/:provider', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    if (!getManagedAiConfig().byokEnabled) {
      res.status(403).json({
        error:
          'BYOK provider settings (OpenAI, Anthropic, and Gemini) are disabled in this Groq-only free-tier configuration.',
      });
      return;
    }

    const pParsed = providerParamSchema.safeParse(req.params.provider);
    if (!pParsed.success) {
      res.status(400).json({ error: 'Unsupported AI provider.' });
      return;
    }
    const provider = pParsed.data as ProviderKey;
    const parsed = patchProviderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid provider update payload.', details: parsed.error.flatten() });
      return;
    }

    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const raw = await getRawProviderConnectionForOwner(ctx.workspace.id, ctx.user.id, provider);
    if (!raw) {
      res.status(404).json({ error: `No personal ${provider} connection found for your account.` });
      return;
    }

    if (parsed.data.defaultModel) {
      let verifiedModels: VerifiedModelInfo[] = [];
      try {
        const parsedModels = JSON.parse(raw.availableModelsJson);
        if (Array.isArray(parsedModels)) verifiedModels = parsedModels;
      } catch {
        verifiedModels = [];
      }
      if (!verifiedModels.some((m) => m.id === parsed.data.defaultModel)) {
        res.status(400).json({
          error:
            'Selected model is not in the verified model list for this connection. Run Test connection to refresh available models.',
        });
        return;
      }
    }

    const updated = await updateProviderDefaultForOwner({
      workspaceId: ctx.workspace.id,
      ownerUserId: ctx.user.id,
      provider,
      isDefault: parsed.data.isDefault,
      defaultModel: parsed.data.defaultModel,
    });

    res.json({ connection: updated });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/providers/:provider', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const pParsed = providerParamSchema.safeParse(req.params.provider);
    if (!pParsed.success) {
      res.status(400).json({ error: 'Unsupported AI provider.' });
      return;
    }
    const provider = pParsed.data as ProviderKey;
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const deleted = await deleteProviderConnectionForOwner(ctx.workspace.id, ctx.user.id, provider);
    if (!deleted) {
      res.status(404).json({ error: `No personal ${provider} connection found to disconnect.` });
      return;
    }

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      provider,
      activityType: 'settings',
      severity: 'Low',
      summary: `Disconnected and deleted personal ${provider} BYOK credential`,
      decision: 'Allowed',
    });

    res.json({ deleted: true, provider });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// ZERO-BUDGET MANAGED AI STATUS & DISCOVERY (GROQ FREE TIER + DEV OLLAMA)
// - Never exposes GROQ_API_KEY or OLLAMA_BASE_URL to clients or logs.
// - Never reuses Stage 2 GEMINI_API_KEY or user BYOK credentials.
// =========================================================================

// Central readiness service (in-memory cache with TTL, single-flight lock, retry cooldown)
const providerReadiness = getProviderReadinessService();
let cachedOllamaModels: { models: DiscoveredManagedModel[]; discoveredAt: string } | null = null;

async function buildManagedAiStatusPayload(userId: number, isVerifiedAdmin = false) {
  const cfg = getManagedAiConfig();
  const periodKey = currentUtcPeriodKey();
  const dayKey = currentUtcDayKey();
  const usage = await getManagedAiUsageSnapshot({ userId, periodKey, dayKey });
  const allowance = resolveEffectiveMonthlyRefinementLimit({
    isVerifiedAdmin,
    customerMonthlyLimit: cfg.devMonthlyLimit,
  });

  const monthlyRemaining = Math.max(
    0,
    allowance.effectiveLimit - (usage.monthly.refinementsUsed + usage.monthly.refinementsReserved)
  );
  const dailyRemaining = Math.max(
    0,
    cfg.globalDailyRequestCap - (usage.daily.requestsUsed + usage.daily.requestsReserved)
  );

  const readiness = providerReadiness.getReadinessSnapshot(cfg, {
    monthlyRemaining,
    dailyRemaining,
    providerRateLimitedUntil: usage.daily.rateLimitedUntil,
  });

    const mpCfg = getMultiProviderConfig();
    const cfHealth = defaultHealthTracker.getProviderHealth('cloudflare', mpCfg, defaultQuotaManager, {
      userMonthlyRemaining: monthlyRemaining,
    });
    const groqHealth = defaultHealthTracker.getProviderHealth('groq', mpCfg, defaultQuotaManager, {
      userMonthlyRemaining: monthlyRemaining,
    });
    const cfQuota = defaultQuotaManager.getSnapshot('cloudflare');
    const groqQuota = defaultQuotaManager.getSnapshot('groq');

    const cfUsable =
      cfHealth.state === 'Available' || cfHealth.state === 'Configured but unverified';
    const groqUsable =
      mpCfg.fallbackEnabled &&
      (groqHealth.state === 'Available' || groqHealth.state === 'Configured but unverified');

    const activePrimaryProvider: 'cloudflare' | 'groq' | 'local' = cfUsable
      ? 'cloudflare'
      : groqUsable
        ? 'groq'
        : 'local';

    const topLevelStatus = cfUsable
      ? 'ready'
      : groqUsable
        ? readiness.status
        : cfHealth.state === 'Internal usage limit reached' ||
            groqHealth.state === 'Internal usage limit reached'
          ? 'monthly_quota_reached'
          : cfHealth.state === 'Daily quota exhausted'
            ? 'daily_cap_reached'
            : readiness.status;

    const topLevelModel = cfUsable
      ? cfHealth.model
      : groqUsable
        ? groqHealth.model || readiness.resolvedModel
        : mpCfg.cloudflare.configured
          ? cfHealth.model
          : readiness.resolvedModel;

    const topLevelInferenceVerified = cfUsable
      ? cfHealth.state === 'Available'
      : groqUsable
        ? groqHealth.state === 'Available' || readiness.inferenceVerified
        : false;

    const cfReadyToConfigure =
      mpCfg.cloudflare.enabled &&
      mpCfg.cloudflare.configured &&
      mpCfg.cloudflare.freePlanConfirmed &&
      mpCfg.cloudflare.modelAllowed;

    return {
    provider: activePrimaryProvider,
    managedAiProvider: cfg.managedAiProvider,
    isGroqManagedProvider: cfg.isGroqManagedProvider,
    byokEnabled: cfg.byokEnabled,
    singleModelMode: cfg.singleModelMode,
    allowlistIsExplicit: cfg.allowlistIsExplicit,
    billingLabel: 'Free-tier development access (no paid billing)',
    configured: cfReadyToConfigure || (mpCfg.groqEnabled && cfg.groqConfigured),
    status: topLevelStatus,
    configuredModel: topLevelModel,
    resolvedModel: topLevelModel,
    resolutionSource: cfUsable ? ('explicit_env' as const) : readiness.resolutionSource,
    discoveryVerified: cfUsable ? false : readiness.discoveryVerified,
    inferenceVerified: topLevelInferenceVerified,
    readiness: {
      status: readiness.status,
      resolvedModel: readiness.resolvedModel,
      resolutionSource: readiness.resolutionSource,
      discoveryVerified: readiness.discoveryVerified,
      inferenceVerified: readiness.inferenceVerified,
      cacheExpiresAt: readiness.cacheExpiresAt,
      cacheExpired: readiness.cacheExpired,
      needsDiscoveryRefresh: readiness.needsDiscoveryRefresh,
      cooldownActive: readiness.cooldownActive,
      retryAfterAt: readiness.retryAfterAt,
      lastDiscoveryError: readiness.lastDiscoveryError,
      lastDiscoveryErrorCode: readiness.lastDiscoveryErrorCode,
      lastInferenceError: readiness.lastInferenceError,
      lastInferenceVerifiedAt: readiness.lastInferenceVerifiedAt,
      primaryModelIssue: readiness.primaryModelIssue,
    },
    multiProvider: {
      summary: getSafeMultiProviderSummary(mpCfg),
      providers: {
        cloudflare: {
          health: cfHealth,
          quota: cfQuota,
        },
        groq: {
          health: groqHealth,
          quota: groqQuota,
        },
      },
      resetAtUtc: getNextUtcDayResetIso(),
      primaryProvider: 'cloudflare' as const,
      secondaryProvider: 'groq' as const,
      finalFallback: 'local' as const,
      applicationLimits: {
        monthlyUserLimit: allowance.effectiveLimit,
        monthlyCustomerStandardLimit: allowance.customerLimit,
        adminDevAllowanceApplied: allowance.adminDevApplied,
        monthlyUserRemaining: monthlyRemaining,
        monthlyResetAt: getNextUtcMonthResetIso(),
        globalDailyCap: cfg.globalDailyRequestCap,
        globalDailyRemaining: dailyRemaining,
        globalDailyResetAt: getNextUtcDayResetIso(),
      },
    },
    configSummary: getStartupConfigSummary(cfg),
    allowlist: cfg.groqAllowlist,
    discoveredModels: readiness.discoveredModels,
    modelsDiscoveredAt: readiness.modelsDiscoveredAt,
    quotas: {
      scope: allowance.adminDevApplied
        ? ('verified_admin_development' as const)
        : ('development_single_allowance' as const),
      monthlyLimit: allowance.effectiveLimit,
      customerMonthlyLimit: allowance.customerLimit,
      adminDevAllowanceApplied: allowance.adminDevApplied,
      monthlyUsed: usage.monthly.refinementsUsed,
      monthlyReserved: usage.monthly.refinementsReserved,
      monthlyRemaining,
      monthlyResetAt: getNextUtcMonthResetIso(),
      globalDailyCap: cfg.globalDailyRequestCap,
      globalDailyUsed: usage.daily.requestsUsed,
      globalDailyReserved: usage.daily.requestsReserved,
      globalDailyRemaining: dailyRemaining,
      globalDailyResetAt: getNextUtcDayResetIso(),
      globalRpm: cfg.globalRpm,
      globalTpm: cfg.globalTpm,
      perUserRpm: cfg.perUserRpm,
      maxInputTokens: cfg.maxInputTokens,
      maxOutputTokens: cfg.maxOutputTokens,
    },
    providerRateLimit: {
      limitRequests: usage.daily.providerLimitRequests,
      remainingRequests: usage.daily.providerRemainingRequests,
      limitTokens: usage.daily.providerLimitTokens,
      remainingTokens: usage.daily.providerRemainingTokens,
      resetRequests: usage.daily.providerResetRequests,
      resetTokens: usage.daily.providerResetTokens,
      rateLimitHitsToday: usage.daily.rateLimitHits,
      rateLimitedUntil: usage.daily.rateLimitedUntil,
    },
    ollama: {
      available: cfg.ollamaEnabled,
      configuredModel: cfg.ollamaEnabled ? cfg.ollamaModel : '',
      discoveredModels: cfg.ollamaEnabled ? (cachedOllamaModels?.models ?? []) : [],
      modelsDiscoveredAt: cfg.ollamaEnabled ? (cachedOllamaModels?.discoveredAt ?? null) : null,
    },
    targetProfiles: GENERIC_TARGET_PROFILES,
  };
}

app.get('/api/managed-ai/status', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const status = await buildManagedAiStatusPayload(
      ctx.user.id,
      isVerifiedAdminUser(req.user)
    );
    res.json(status);
  } catch (err) {
    next(err);
  }
});

// Privacy-safe allowlisted engagement event endpoint (Stage 2A.6).
// Rejects any unexpected fields via strict Zod object — ZERO prompt content accepted or stored.
const analyticsEventSchema = z
  .object({
    event: z.enum(ALLOWED_ENGAGEMENT_EVENTS),
    routingDecision: z.enum(ALLOWED_ROUTING_DECISIONS).optional(),
    executionMode: z.enum(['local', 'external_ai']).optional(),
    language: z.enum(['en', 'ta', 'mixed_ta_en', 'other']).optional(),
    inputTokens: z.number().int().min(0).max(100_000).optional(),
    outputTokens: z.number().int().min(0).max(100_000).optional(),
  })
  .strict();

app.post('/api/analytics/event', generalLimiter, requireAuth, (req: AuthRequest, res) => {
  const parsed = analyticsEventSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid analytics event payload.' });
    return;
  }
  defaultIntelligenceMetrics.recordEngagement({
    event: parsed.data.event,
    routingDecision: parsed.data.routingDecision,
    executionMode: parsed.data.executionMode,
    language: parsed.data.language,
  });
  res.status(204).end();
});

// Admin-only background usage, routing ratio, provider health & entitlement summary (Stage 2A.6.1).
// Strictly blocked (403) unless req.user.email_verified === true AND email is in ADMIN_EMAILS.
app.get('/api/admin/intelligence-metrics', generalLimiter, requireAuth, async (req: AuthRequest, res) => {
  if (!isVerifiedAdminUser(req.user)) {
    res.status(403).json({ error: 'Verified administrator access required.' });
    return;
  }
  const multiCfg = getMultiProviderConfig();
  const now = new Date();
  const dayKey = currentUtcDayKey();
  const periodKey = currentUtcPeriodKey();
  const cfQuota = defaultQuotaManager.getSnapshot('cloudflare', now);
  const groqQuota = defaultQuotaManager.getSnapshot('groq', now);

  let customerDbStats: {
    source: 'database';
    registeredUsers: number | null;
    activeUsers24h: number | null;
    activeUsers7d: number | null;
    freePlanUsers: number | null;
    planCounts: { starter: number; professional: number; business: number } | null;
    completedRefinementsDb: number | null;
    dailyUsageDb: {
      dayKey: string;
      provider: string;
      model: string;
      requestsUsed: number;
      inputTokensTotal: number;
      outputTokensTotal: number;
      rateLimitHits: number;
      providerLimitRequests: number | null;
      providerRemainingRequests: number | null;
      providerLimitTokens: number | null;
      providerRemainingTokens: number | null;
      providerResetRequests: string | null;
      providerResetTokens: string | null;
    } | null;
    monthlyUsageDb: {
      periodKey: string;
      totalRefinementsUsed: number;
      totalInputTokens: number;
      totalOutputTokens: number;
      activeUsersInPeriod: number;
    } | null;
  } = {
    source: 'database',
    registeredUsers: null,
    activeUsers24h: null,
    activeUsers7d: null,
    freePlanUsers: null,
    planCounts: null,
    completedRefinementsDb: null,
    dailyUsageDb: null,
    monthlyUsageDb: null,
  };

  try {
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [
      userCountRows,
      planTierRows,
      historyCountRows,
      active24hRows,
      active7dRows,
      dailyRows,
      monthlyRows,
    ] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int` }).from(users),
      db
        .select({
          planTier: subscriptions.planTier,
          count: sql<number>`count(*)::int`,
        })
        .from(subscriptions)
        .groupBy(subscriptions.planTier),
      db.select({ count: sql<number>`count(*)::int` }).from(promptStudioHistory),
      db
        .select({ count: sql<number>`count(distinct ${promptStudioHistory.userId})::int` })
        .from(promptStudioHistory)
        .where(gte(promptStudioHistory.createdAt, oneDayAgo)),
      db
        .select({ count: sql<number>`count(distinct ${promptStudioHistory.userId})::int` })
        .from(promptStudioHistory)
        .where(gte(promptStudioHistory.createdAt, sevenDaysAgo)),
      db
        .select()
        .from(managedAiDailyUsage)
        .where(eq(managedAiDailyUsage.dayKey, dayKey))
        .limit(1),
      db
        .select({
          totalRefinementsUsed: sql<number>`coalesce(sum(${managedAiMonthlyUsage.refinementsUsed}), 0)::int`,
          totalInputTokens: sql<number>`coalesce(sum(${managedAiMonthlyUsage.inputTokensTotal}), 0)::int`,
          totalOutputTokens: sql<number>`coalesce(sum(${managedAiMonthlyUsage.outputTokensTotal}), 0)::int`,
          activeUsersInPeriod: sql<number>`count(*)::int`,
        })
        .from(managedAiMonthlyUsage)
        .where(eq(managedAiMonthlyUsage.periodKey, periodKey)),
    ]);

    const planCounts = { starter: 0, professional: 0, business: 0 };
    for (const row of planTierRows) {
      if (row.planTier === 'starter') planCounts.starter = row.count;
      else if (row.planTier === 'professional') planCounts.professional = row.count;
      else if (row.planTier === 'business') planCounts.business = row.count;
    }

    const daily = dailyRows[0];
    const monthly = monthlyRows[0];
    customerDbStats = {
      source: 'database',
      registeredUsers: userCountRows[0]?.count ?? null,
      activeUsers24h: active24hRows[0]?.count ?? null,
      activeUsers7d: active7dRows[0]?.count ?? null,
      freePlanUsers: planCounts.starter,
      planCounts,
      completedRefinementsDb: historyCountRows[0]?.count ?? null,
      dailyUsageDb: daily
        ? {
            dayKey: daily.dayKey,
            provider: daily.provider,
            model: daily.model,
            requestsUsed: daily.requestsUsed,
            inputTokensTotal: daily.inputTokensTotal,
            outputTokensTotal: daily.outputTokensTotal,
            rateLimitHits: daily.rateLimitHits,
            providerLimitRequests: daily.providerLimitRequests ?? null,
            providerRemainingRequests: daily.providerRemainingRequests ?? null,
            providerLimitTokens: daily.providerLimitTokens ?? null,
            providerRemainingTokens: daily.providerRemainingTokens ?? null,
            providerResetRequests: daily.providerResetRequests || null,
            providerResetTokens: daily.providerResetTokens || null,
          }
        : null,
      monthlyUsageDb: monthly
        ? {
            periodKey,
            totalRefinementsUsed: monthly.totalRefinementsUsed,
            totalInputTokens: monthly.totalInputTokens,
            totalOutputTokens: monthly.totalOutputTokens,
            activeUsersInPeriod: monthly.activeUsersInPeriod,
          }
        : null,
    };
  } catch (dbErr) {
    logStructured('warn', 'admin_metrics_db_aggregate_unavailable', {
      reason: dbErr instanceof Error ? dbErr.message : 'Database unavailable',
    });
  }

  const durableAccounting = await defaultPostgresAccountingStore.checkReadiness();

  res.json({
    persistenceMode: durableAccounting.ready
      ? 'postgres_durable'
      : 'session_only_pending_migration',
    durableAccounting,
    freeOnlyMode: multiCfg.freeOnly,
    policyGeminiAllowed:
      !multiCfg.freeOnly || process.env.ALLOW_PAID_GEMINI_POLICY_ANALYSIS === 'true',
    metrics: defaultIntelligenceMetrics.getSnapshot(),
    providers: getSafeMultiProviderSummary(multiCfg),
    providerHealth: {
      cloudflare: defaultHealthTracker.getProviderHealth('cloudflare', multiCfg, defaultQuotaManager, { now }),
      groq: defaultHealthTracker.getProviderHealth('groq', multiCfg, defaultQuotaManager, { now }),
    },
    providerQuotas: {
      cloudflare: {
        dayKey: cfQuota.dayKey,
        requestsUsed: cfQuota.requestsUsed,
        dailyRequestCap: multiCfg.cloudflare.dailyRequestCap,
        remainingRequests: Math.max(0, multiCfg.cloudflare.dailyRequestCap - cfQuota.requestsUsed),
        unitsUsed: cfQuota.unitsUsed,
        unitsLabel: 'neurons (est.)',
        dailyUnitCap: multiCfg.cloudflare.dailyNeuronCap,
        remainingUnits: Math.max(0, multiCfg.cloudflare.dailyNeuronCap - cfQuota.unitsUsed),
        officialDailyFreeNeurons: 10_000,
        dailyExhausted: cfQuota.dailyExhausted,
        resetAtIso: getNextUtcDayResetIso(),
        usageSource: 'estimated_internal_counter',
      },
      groq: {
        dayKey: groqQuota.dayKey,
        requestsUsed: groqQuota.requestsUsed,
        dailyRequestCap: multiCfg.groq.globalDailyRequestCap,
        remainingRequests: Math.max(0, multiCfg.groq.globalDailyRequestCap - groqQuota.requestsUsed),
        unitsUsed: groqQuota.unitsUsed,
        unitsLabel: 'requests',
        dailyUnitCap: multiCfg.groq.globalDailyRequestCap,
        remainingUnits: Math.max(0, multiCfg.groq.globalDailyRequestCap - groqQuota.requestsUsed),
        dailyExhausted: groqQuota.dailyExhausted,
        resetAtIso: getNextUtcDayResetIso(),
        usageSource: 'estimated_internal_counter',
      },
    },
    customerIntelligence: {
      ...customerDbStats,
      returningUsers: null,
      explicitCustomerFeedback: null,
      advancedFeatureInterest: null,
      conversionRatePct: null,
      uncollectedReason:
        'Dedicated engagement, returning-user, feedback, and conversion tables are pending database migration approval.',
    },
    bivia: (() => {
      const biviaCfg = getBiviaConfig();
      return {
        config: getSafeBiviaSummary(biviaCfg, now),
        metrics: defaultBiviaMetrics.getSnapshot(now, {
          totalAllocationTokens: biviaCfg.totalAllocationTokens,
          allocationExpiresAtIso: biviaCfg.allocationExpiresAtIso,
        }),
      };
    })(),
    adminDevAllowance: getSafeAdminAllowanceSummary(),
    entitlements: {
      free: resolvePlanEntitlements('free'),
      pro: resolvePlanEntitlements('pro'),
    },
  });
});

// Admin-only consolidated API & integration management summary (Stage 2A.6.4).
// Never returns any secret values or credentials; only configured/missing booleans & metadata.
app.get('/api/admin/api-management', generalLimiter, requireAuth, async (req: AuthRequest, res) => {
  if (!isVerifiedAdminUser(req.user)) {
    res.status(403).json({ error: 'Verified administrator access required.' });
    return;
  }
  const now = new Date();
  const multiCfg = getMultiProviderConfig();
  const safeProviders = getSafeMultiProviderSummary(multiCfg);
  const biviaCfg = getBiviaConfig();
  const biviaSummary = getSafeBiviaSummary(biviaCfg, now);
  const biviaSnapshot = defaultBiviaMetrics.getSnapshot(now, {
    totalAllocationTokens: biviaCfg.totalAllocationTokens,
    allocationExpiresAtIso: biviaCfg.allocationExpiresAtIso,
  });
  const cfQuota = defaultQuotaManager.getSnapshot('cloudflare', now);
  const groqQuota = defaultQuotaManager.getSnapshot('groq', now);
  const cfHealth = defaultHealthTracker.getProviderHealth('cloudflare', multiCfg, defaultQuotaManager, { now });
  const groqHealth = defaultHealthTracker.getProviderHealth('groq', multiCfg, defaultQuotaManager, { now });
  const durableReadiness = await defaultPostgresAccountingStore.checkReadiness();

  const geminiKeyConfigured = Boolean((process.env.GEMINI_API_KEY ?? '').trim());
  const allowPaidGeminiPolicy = process.env.ALLOW_PAID_GEMINI_POLICY_ANALYSIS === 'true';
  const geminiEnabled = geminiKeyConfigured && (!multiCfg.freeOnly || allowPaidGeminiPolicy);

  const byokEnabled = process.env.ENABLE_BYOK === 'true';
  const encryptionKeyConfigured = Boolean((process.env.CREDENTIALS_ENCRYPTION_KEY ?? '').trim());

  const evaluateDispatchStatus = (params: {
    enabled: boolean;
    credentialsConfigured: boolean;
    freeConfirmed?: boolean;
    providerReady: boolean;
    providerDetail: string;
    extraBlockReason?: string | null;
  }) => {
    if (!durableReadiness.flagEnabled) {
      return {
        eligible: false,
        label: 'Dispatch blocked' as const,
        decidingReason: 'DURABLE_ACCOUNTING_ENABLED is false (safe default).',
      };
    }
    if (!durableReadiness.dbConnected) {
      return {
        eligible: false,
        label: 'Dispatch blocked' as const,
        decidingReason: 'PostgreSQL database is unavailable.',
      };
    }
    if (!durableReadiness.ready || !durableReadiness.schemaVerified) {
      return {
        eligible: false,
        label: 'Dispatch blocked' as const,
        decidingReason: durableReadiness.reason,
      };
    }
    if (!params.enabled) {
      return {
        eligible: false,
        label: 'Dispatch blocked' as const,
        decidingReason: 'Provider is disabled in server configuration.',
      };
    }
    if (!params.credentialsConfigured) {
      return {
        eligible: false,
        label: 'Dispatch blocked' as const,
        decidingReason: 'Required server credentials are missing.',
      };
    }
    if (params.freeConfirmed === false) {
      return {
        eligible: false,
        label: 'Dispatch blocked' as const,
        decidingReason: 'Free-plan / free-allocation confirmation flag is not enabled.',
      };
    }
    if (params.extraBlockReason) {
      return {
        eligible: false,
        label: 'Dispatch blocked' as const,
        decidingReason: params.extraBlockReason,
      };
    }
    if (!params.providerReady) {
      return {
        eligible: false,
        label: 'Dispatch blocked' as const,
        decidingReason: params.providerDetail,
      };
    }
    return {
      eligible: true,
      label: 'Dispatch eligible' as const,
      decidingReason: 'Accounting, schema compatibility, credentials, and provider checks passed.',
    };
  };

  const biviaAllocExpired =
    biviaCfg.allocationExpiresAtIso !== null &&
    Date.parse(biviaCfg.allocationExpiresAtIso) <= now.getTime();
  const biviaDispatch = evaluateDispatchStatus({
    enabled: biviaCfg.enabled,
    credentialsConfigured: biviaCfg.apiKeyConfigured,
    freeConfirmed: biviaCfg.freeAllocationConfirmed,
    providerReady: true,
    providerDetail: biviaSummary.verificationDetail,
    extraBlockReason:
      biviaCfg.totalAllocationTokens == null
        ? 'BIVIA total allocation cap is not configured (fails closed).'
        : biviaAllocExpired
          ? 'BIVIA allocation window has expired.'
          : null,
  });
  const isProviderReady = (state: string) =>
    state === 'Available' || state === 'Configured but unverified';
  const cfDispatch = evaluateDispatchStatus({
    enabled: safeProviders.cloudflare.enabled,
    credentialsConfigured:
      safeProviders.cloudflare.tokenConfigured && safeProviders.cloudflare.accountIdConfigured,
    freeConfirmed: safeProviders.cloudflare.freePlanConfirmed,
    providerReady: isProviderReady(cfHealth.state),
    providerDetail: cfHealth.detail,
  });
  const groqDispatch = evaluateDispatchStatus({
    enabled: safeProviders.groq.enabled && safeProviders.fallbackEnabled,
    credentialsConfigured: safeProviders.groq.keyConfigured,
    providerReady: isProviderReady(groqHealth.state),
    providerDetail: groqHealth.detail,
    extraBlockReason: !safeProviders.fallbackEnabled
      ? 'Fallback routing is disabled (ENABLE_MANAGED_PROVIDER_FALLBACK=false).'
      : null,
  });

  const overallEligible = cfDispatch.eligible || groqDispatch.eligible;
  const overallDispatch = {
    eligible: overallEligible,
    label: overallEligible ? ('Dispatch eligible' as const) : ('Dispatch blocked' as const),
    decidingReason: overallEligible
      ? cfDispatch.eligible
        ? 'Primary provider (Cloudflare) is eligible for managed dispatch when consent is granted.'
        : 'Fallback provider (Groq) is eligible only after confirmed Cloudflare daily quota exhaustion.'
      : cfDispatch.decidingReason,
  };

  res.json({
    secretsGuide: {
      location: 'AI Studio Secrets (server-only environment variables)',
      instructions:
        'Add or rotate keys strictly via AI Studio Secrets. Never commit secrets to source code, never prefix them with VITE_, and restart the server after updating a secret.',
      neverExposedToBrowser: true,
    },
    dispatchStatus: overallDispatch,
    durableAccounting: {
      ...durableReadiness,
      migrationFile: 'drizzle/0003_stage2a7f_constraints_and_holds.sql',
    },
    sections: {
      bivia: {
        ...biviaSummary,
        dispatchStatus: biviaDispatch,
        usage: biviaSnapshot,
        durableAccounting: {
          postgresEnabled: durableReadiness.flagEnabled,
          ready: durableReadiness.ready,
          dbConnected: durableReadiness.dbConnected,
          schemaVerified: durableReadiness.schemaVerified,
          schemaVersion: durableReadiness.schemaVersion,
          reason: durableReadiness.reason,
          migrationFile: 'drizzle/0003_stage2a7f_constraints_and_holds.sql',
        },
      },
      cloudflare: {
        dispatchStatus: cfDispatch,
        provider: 'cloudflare',
        vendor: 'Cloudflare Workers AI',
        role: 'Primary managed generation',
        purpose:
          'Generates refined prompts for English, Tamil, and mixed-language inputs whenever eligible under free-tier guardrails.',
        enabled: safeProviders.cloudflare.enabled,
        credentialsConfigured:
          safeProviders.cloudflare.tokenConfigured && safeProviders.cloudflare.accountIdConfigured,
        tokenConfigured: safeProviders.cloudflare.tokenConfigured,
        accountIdConfigured: safeProviders.cloudflare.accountIdConfigured,
        requiredSecretNames: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
        requiredConfigNames: [
          'CLOUDFLARE_ENABLED',
          'CLOUDFLARE_MODEL',
          'CLOUDFLARE_FREE_PLAN_CONFIRMED',
          'CLOUDFLARE_DAILY_NEURON_CAP',
        ],
        model: safeProviders.cloudflare.model,
        freePlanConfirmed: safeProviders.cloudflare.freePlanConfirmed,
        verificationStatus: cfHealth.state,
        verificationDetail: cfHealth.detail,
        allocationInfo: {
          source: 'project1_server_config_and_session_counter',
          dayKey: cfQuota.dayKey,
          requestsUsed: cfQuota.requestsUsed,
          dailyRequestCap: safeProviders.cloudflare.dailyRequestCap,
          estimatedUnitsUsed: cfQuota.unitsUsed,
          dailyUnitCap: safeProviders.cloudflare.dailyNeuronCap,
          officialDailyFreeUnits: safeProviders.cloudflare.officialDailyFreeNeurons,
          unitLabel: 'neurons (est.)',
        },
      },
      groq: {
        dispatchStatus: groqDispatch,
        provider: 'groq',
        vendor: 'Groq',
        role: 'Secondary managed generation (quota-exhaustion fallback only)',
        purpose:
          'Fallback prompt generator invoked only when Cloudflare hits quota exhaustion and explicit external-processing consent is present.',
        enabled: safeProviders.groq.enabled && safeProviders.fallbackEnabled,
        credentialsConfigured: safeProviders.groq.keyConfigured,
        requiredSecretNames: ['GROQ_API_KEY'],
        requiredConfigNames: ['GROQ_ENABLED', 'GROQ_MODEL', 'ENABLE_MANAGED_PROVIDER_FALLBACK'],
        model: safeProviders.groq.model,
        verificationStatus: groqHealth.state,
        verificationDetail: groqHealth.detail,
        allocationInfo: {
          source: 'project1_server_config_and_session_counter',
          dayKey: groqQuota.dayKey,
          requestsUsed: groqQuota.requestsUsed,
          dailyRequestCap: safeProviders.groq.dailyRequestCap,
          estimatedUnitsUsed: groqQuota.unitsUsed,
          dailyUnitCap: safeProviders.groq.dailyRequestCap,
          officialDailyFreeUnits: null,
          unitLabel: 'requests',
        },
      },
      geminiPolicy: {
        provider: 'gemini_policy',
        vendor: 'Google Gemini',
        role: 'Optional policy analysis (separate from Prompt Studio)',
        purpose:
          'Used strictly for optional Policy Intelligence checks when explicitly enabled. Never reused for Prompt Studio generation or as a Cloudflare/Groq fallback.',
        enabled: geminiEnabled,
        credentialsConfigured: geminiKeyConfigured,
        allowPaidPolicyAnalysis: allowPaidGeminiPolicy,
        freeOnlyMode: multiCfg.freeOnly,
        requiredSecretNames: ['GEMINI_API_KEY'],
        requiredConfigNames: ['ALLOW_PAID_GEMINI_POLICY_ANALYSIS', 'MANAGED_AI_FREE_ONLY'],
        verificationStatus: !geminiKeyConfigured
          ? 'missing_credentials'
          : geminiEnabled
            ? 'configured_policy_only'
            : 'blocked_free_only_mode',
        verificationDetail: !geminiKeyConfigured
          ? 'GEMINI_API_KEY is not configured in server secrets.'
          : geminiEnabled
            ? 'Configured strictly for explicit Policy Intelligence analysis.'
            : 'Blocked while MANAGED_AI_FREE_ONLY=true and ALLOW_PAID_GEMINI_POLICY_ANALYSIS is not true.',
      },
      personalConnections: {
        provider: 'byok',
        vendor: 'Bring Your Own Key (OpenAI / Anthropic / Gemini)',
        role: 'Personal API connections (disabled for MVP)',
        purpose:
          'Allows users to connect personal encrypted API keys only when BYOK is explicitly enabled with a server encryption key. No unencrypted storage is permitted.',
        enabled: byokEnabled,
        credentialsConfigured: encryptionKeyConfigured,
        requiredSecretNames: ['CREDENTIALS_ENCRYPTION_KEY'],
        requiredConfigNames: ['ENABLE_BYOK'],
        storagePolicy: 'Encrypted server-side only (AES-256-GCM). Disabled while ENABLE_BYOK=false.',
        verificationStatus: !byokEnabled
          ? 'disabled'
          : encryptionKeyConfigured
            ? 'configured_encrypted'
            : 'blocked_missing_encryption_key',
        verificationDetail: !byokEnabled
          ? 'Personal API connections are disabled for the current MVP. Customers use managed free-tier refinement.'
          : encryptionKeyConfigured
            ? 'BYOK enabled with server-side encryption key configured.'
            : 'ENABLE_BYOK=true requires CREDENTIALS_ENCRYPTION_KEY in AI Studio Secrets.',
      },
    },
  });
});

// Admin-only explicit-consent BIVIA decision evaluation endpoint (Stage 2A.6.4).
// - Requires verified administrator identity (403 otherwise).
// - Requires explicit biviaConsent: true (independent of Cloudflare/Groq consent).
// - Never runs automatic retries and never invokes Cloudflare/Groq fallback.
// - Never logs promptText.
app.post('/api/admin/bivia/evaluate', generalLimiter, requireAuth, async (req: AuthRequest, res) => {
  if (!isVerifiedAdminUser(req.user)) {
    res.status(403).json({ error: 'Verified administrator access required.' });
    return;
  }

  const schema = z.object({
    promptText: z.string().trim().min(1).max(2000),
    biviaConsent: z.boolean().optional(),
    mode: z.enum(['prompt_analysis_batch', 'boolean']).optional(),
    question: z.string().trim().min(1).max(300).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid BIVIA evaluation request payload.' });
    return;
  }

  if (parsed.data.biviaConsent !== true) {
    res.status(403).json({
      error:
        'Explicit BIVIA consent (biviaConsent: true) is required. Cloudflare/Groq consent does not authorize BIVIA.',
      code: 'missing_bivia_consent',
    });
    return;
  }

  const biviaCfg = getBiviaConfig();
  const biviaReadiness = await defaultPostgresAccountingStore.checkReadiness();
  const durableAccountingReady = biviaReadiness.ready;
  const requireDurablePostgres = true;
  const allocationKey = resolveBiviaAllocationKey(
    process.env.BIVIA_ALLOCATION_KEY,
    biviaCfg.allocationExpiresAtIso
  );
  const biviaCtx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '').catch(
    () => null
  );
  const biviaUserId = biviaCtx?.user.id ?? null;

  if (parsed.data.mode === 'boolean') {
    const q = parsed.data.question || 'Is this prompt actionable as written?';
    const result = await serverBiviaAdapter.decideBoolean(
      {
        state: parsed.data.promptText.slice(0, 1800),
        question: q,
        allowAbstain: true,
      },
      {
        isAdmin: true,
        explicitBiviaConsent: true,
        isCustomerTraffic: false,
        persistentAccountingReady: durableAccountingReady,
        requireDurablePostgres,
        allocationKey,
        userId: biviaUserId,
      }
    );
    // Stage 2A.7C: Keep admin diagnostics strictly separate from customer submissions.
    defaultIntelligenceMetrics.recordAdminDiagnostic();
    if (result.status !== 'blocked_guardrail') {
      // Decision-only outcome — NEVER increments external generation allowance.
      defaultIntelligenceMetrics.recordEfficiencyOutcome('bivia_decision');
    }
    logStructured(result.ok ? 'info' : 'warn', 'admin_bivia_boolean_eval', {
      status: result.status,
      durationMs: result.durationMs,
      billableTokensEffective: result.billableTokensEffective,
      failureCategory: result.failureCategory ?? 'none',
      guardrailReason: result.guardrailReason ?? null,
    });
    res.status(result.ok ? 200 : result.status === 'blocked_guardrail' ? 403 : 502).json({
      mode: 'boolean',
      persistenceMode: durableAccountingReady ? 'postgres_durable' : 'pending_migration',
      durableAccounting: biviaReadiness,
      result,
    });
    return;
  }

  const advisory = await evaluatePromptWithBiviaAdvisory({
    promptText: parsed.data.promptText,
    isAdmin: true,
    explicitBiviaConsent: true,
    isCustomerTraffic: false,
    persistentAccountingReady: durableAccountingReady,
    requireDurablePostgres,
    allocationKey,
    userId: biviaUserId,
    adapter: serverBiviaAdapter,
  });

  // Stage 2A.7C: Keep admin diagnostics strictly separate from customer submissions.
  defaultIntelligenceMetrics.recordAdminDiagnostic();
  if (advisory.used) {
    // Decision-only outcome — NEVER increments external generation allowance.
    defaultIntelligenceMetrics.recordEfficiencyOutcome('bivia_decision');
  }

  logStructured('info', 'admin_bivia_batch_eval', {
    used: advisory.used,
    fallbackToExistingWorkflow: advisory.fallbackToExistingWorkflow,
    skipReason: advisory.skipReason ?? null,
    durationMs: advisory.durationMs,
    billableTokensEffective: advisory.billableTokensEffective,
  });

  res.json({
    mode: 'prompt_analysis_batch',
    persistenceMode: durableAccountingReady ? 'postgres_durable' : 'pending_migration',
    durableAccounting: biviaReadiness,
    advisory,
  });
});

const discoverSchema = z.object({
  provider: z.enum(['groq', 'ollama']).default('groq'),
});

app.post('/api/managed-ai/discover-models', aiLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    if (!isVerifiedAdminUser(req.user)) {
      res.status(403).json({
        error: 'Verified administrator access is required to run model discovery.',
      });
      return;
    }
    const parsed = discoverSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid model discovery provider.' });
      return;
    }
    const cfg = getManagedAiConfig();
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');

    if (parsed.data.provider === 'ollama') {
      if (!cfg.ollamaEnabled) {
        res.status(400).json({
          error: 'Local Ollama integration is disabled (development-only, disabled in production).',
        });
        return;
      }
      const models = await discoverOllamaModels({
        baseUrl: cfg.ollamaBaseUrl,
        enabled: cfg.ollamaEnabled,
        isProduction: cfg.isProduction,
      });
      cachedOllamaModels = { models, discoveredAt: new Date().toISOString() };
      res.json({
        provider: 'ollama',
        models,
        discoveredAt: cachedOllamaModels.discoveredAt,
        status: await buildManagedAiStatusPayload(ctx.user.id, isVerifiedAdminUser(req.user)),
      });
      return;
    }

    if (!cfg.isGroqManagedProvider) {
      res.status(503).json({
        error: `MANAGED_AI_PROVIDER must be set to "groq" (current: "${cfg.managedAiProvider}"). No fallback provider is enabled.`,
      });
      return;
    }

    if (!cfg.groqConfigured) {
      res.status(503).json({
        error: 'Groq free-tier managed mode is not configured (GROQ_API_KEY is missing in server secrets).',
      });
      return;
    }

    const force = Boolean((req.body as { force?: boolean } | undefined)?.force);
    const result = await providerReadiness.ensureModelsDiscovered(cfg, {
      force,
      throwOnError: true,
    });
    if (result.rateLimit && !result.fromCache) {
      await recordGroqRateLimitSnapshot({
        dayKey: currentUtcDayKey(),
        rateLimit: result.rateLimit,
      });
    }

    logStructured('info', 'managed_groq_models_discovered', {
      allowlistedCount: result.models.length,
      totalReturned: result.totalReturned,
      fromCache: result.fromCache,
      cooldownSkipped: result.cooldownSkipped,
      remainingRequests: result.rateLimit?.remainingRequests ?? null,
    });

    res.json({
      provider: 'groq',
      models: result.models,
      totalReturned: result.totalReturned,
      fromCache: result.fromCache,
      cooldownSkipped: result.cooldownSkipped,
      discoveredAt: result.discoveredAt,
      status: await buildManagedAiStatusPayload(ctx.user.id, isVerifiedAdminUser(req.user)),
    });
  } catch (err) {
    if (err instanceof GroqRateLimitError) {
      await recordGroqRateLimitSnapshot({
        dayKey: currentUtcDayKey(),
        rateLimited: true,
        rateLimit: err.rateLimit,
      }).catch(() => {});
      res.status(429).json({
        error: err.message,
        stopped: true,
        rateLimit: err.rateLimit,
      });
      return;
    }
    if (err instanceof OllamaSecurityError || err instanceof ProviderRequestError) {
      res.status(err.statusCode).json({ error: sanitizeErrorMessage(err.message) });
      return;
    }
    next(err);
  }
});

// =========================================================================
// PROMPT ENGINEERING STUDIO — HYBRID (MANAGED GROQ FREE TIER | BYOK | OLLAMA)
// - Zero silent fallback across modes, providers, or Stage 2 GEMINI_API_KEY.
// =========================================================================

const promptStudioRefineSchema = z.object({
  mode: z.enum(['managed', 'byok', 'ollama']).default('managed'),
  prompt: z.string().trim().min(3, 'Enter at least 3 characters to improve.').max(8000),
  refinementProvider: z.enum(['openai', 'anthropic', 'gemini', 'groq', 'cloudflare', 'auto', 'ollama']),
  refinementModel: z.string().trim().max(160).default('auto'),
  targetMode: z.enum(['verified_model', 'profile']).default('verified_model'),
  targetProvider: z.enum(['openai', 'anthropic', 'gemini', 'generic']),
  targetModel: z.string().trim().min(1).max(160),
  action: z.enum(PROMPT_ACTIONS).default('improve'),
  style: z.enum(PROMPT_STYLES).default('simple'),
  preference: z.enum(['auto', 'local_only', 'ai_only']).default('auto'),
  aiConsent: z.boolean(),
  consentProviders: z
    .object({
      cloudflare: z.boolean().optional(),
      groq: z.boolean().optional(),
    })
    .optional(),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

app.post('/api/prompt-studio/refine', aiLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  let dedupeKey = '';
  let plainKey = '';
  let managedReserved = false;
  let managedPeriodKey = '';
  let managedDayKey = '';
  let managedUserId = 0;
  let logicalRequestId = '';
  let logicalRequestClaimed = false;
  let allowanceIsAdminDev = false;

  try {
    const parsed = promptStudioRefineSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid prompt refinement request.', details: parsed.error.flatten() });
      return;
    }

    const {
      mode,
      prompt,
      refinementProvider,
      refinementModel,
      targetMode,
      targetProvider,
      targetModel,
      action,
      style,
      aiConsent,
      idempotencyKey,
    } = parsed.data;

    // Mandatory explicit consent gate BEFORE any external or local AI call
    if (aiConsent !== true) {
      const targetDesc =
        mode === 'managed'
          ? 'the configured managed AI providers (Cloudflare Workers AI and/or Groq)'
          : mode === 'ollama'
            ? 'local Ollama'
            : refinementProvider;
      res.status(400).json({
        error: `Explicit consent is required before sending your prompt to ${targetDesc}.`,
      });
      return;
    }

    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');

    // Stage 2A.7F: Managed external refinement requires a stable client idempotencyKey.
    // Browser-local refinement (preference === 'local_only') remains backward compatible.
    if (mode === 'managed' && parsed.data.preference !== 'local_only' && !idempotencyKey) {
      res.status(400).json({
        error: 'An idempotencyKey is required for managed external prompt refinement.',
        code: 'missing_idempotency_key',
      });
      return;
    }

    // For non-managed legacy modes (e.g. ollama), preserve idempotency replay.
    // For managed mode, replay is strictly deferred until AFTER durable fingerprint claim!
    if (mode !== 'managed' && idempotencyKey) {
      const existing = await findPromptHistoryByIdempotencyKey(
        ctx.workspace.id,
        ctx.user.id,
        idempotencyKey
      );
      if (existing) {
        if (!existing.promptStored) {
          res.status(409).json({
            error:
              'This request already completed, but the result cannot be replayed under your privacy settings.',
            code: 'completed_result_unavailable',
            completedResultUnavailable: true,
          });
          return;
        }
        res.json({
          idempotentReplay: true,
          historyId: existing.id,
          refinementMode: existing.refinementMode,
          billingSource: existing.billingSource,
          targetMode: existing.targetMode,
          refinementProvider: existing.refinementProvider,
          refinementModel: existing.refinementModel,
          targetProvider: existing.targetProvider,
          targetModel: existing.targetModel,
          actionType: existing.actionType,
          style: existing.style,
          improvedPrompt: existing.improvedPrompt,
          explanation: existing.explanation,
          keyChanges: JSON.parse(existing.keyChangesJson || '[]'),
          targetedAspects: JSON.parse(existing.targetedAspectsJson || '[]'),
          inputTokens: existing.inputTokens,
          outputTokens: existing.outputTokens,
          estimatedCostInr: existing.estimatedCostInr,
          promptStored: existing.promptStored,
          createdAt: existing.createdAt.toISOString(),
        });
        return;
      }
    }

    dedupeKey = createRequestDedupeKey('prompt-studio', req.user!.uid, {
      mode,
      refinementProvider,
      refinementModel,
      targetMode,
      targetProvider,
      targetModel,
      action,
      style,
      prompt,
    });
    if (!acquireInFlightLock(dedupeKey)) {
      res.status(409).json({
        error: 'An identical prompt refinement request is already in progress. Please wait a moment.',
      });
      return;
    }

    // Stage 2A.7C: Reuse one deterministic intent analysis pass and defer external
    // instruction assembly until routing confirms external generation is required.
    const precomputedAnalysis = analyzePromptIntent(prompt, {
      strategyOverride:
        action === 'detailed' ? 'detailed' : action === 'concise' ? 'concise' : 'auto',
    });
    let cachedGuided: ReturnType<typeof buildKnowledgeGuidedRefinementInstructions> | null = null;
    const ensureGuided = () => {
      if (!cachedGuided) {
        cachedGuided = buildKnowledgeGuidedRefinementInstructions({
          prompt,
          action,
          style,
          targetProvider,
          targetModel,
          targetMode,
          precomputedAnalysis,
        });
      }
      return cachedGuided;
    };
    const storePrompt = Boolean(ctx.user.storePromptContent);
    const promptPreview = redactPromptPreview(prompt).slice(0, 180);

    // -----------------------------------------------------------------
    // MODE A: STAGE 2A.5 MULTI-PROVIDER MANAGED FREE-TIER
    //   Primary: Cloudflare Workers AI (@cf/google/gemma-4-26b-a4b-it)
    //   Secondary: Groq (configured GROQ_MODEL)
    //   Final fallback: deterministic local refinement
    // -----------------------------------------------------------------
    if (mode === 'managed') {
      const { preference, consentProviders } = parsed.data;
      const cfg = getManagedAiConfig();

      // CRITICAL CONSENT BOUNDARY:
      // Legacy callers sending { refinementProvider: 'groq', aiConsent: true }
      // without explicit consentProviders MUST ONLY authorize Groq — NEVER Cloudflare!
      const cloudflareConsented = consentProviders
        ? Boolean(consentProviders.cloudflare)
        : refinementProvider === 'cloudflare' && aiConsent === true;
      const groqConsented = consentProviders
        ? Boolean(consentProviders.groq)
        : refinementProvider === 'groq' && aiConsent === true;

      if (!cloudflareConsented && !groqConsented && preference !== 'local_only') {
        res.status(400).json({
          error: 'Explicit per-provider consent is required before sending your prompt to Cloudflare Workers AI or Groq.',
        });
        return;
      }

      const requestAbort = new AbortController();
      req.on('close', () => {
        if (!res.writableEnded) {
          requestAbort.abort();
        }
      });

      managedUserId = ctx.user.id;
      managedPeriodKey = currentUtcPeriodKey();
      managedDayKey = currentUtcDayKey();

      const requestId = `ref_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      logicalRequestId = requestId;

      const durableFlagEnabled = isPostgresDurableAccountingFlagEnabled();
      const durableReadiness = await defaultPostgresAccountingStore.checkReadiness();

      // Stage 2A.7F: Perform durable logical request claim & canonical SHA-256 fingerprint
      // validation strictly BEFORE returning any cached history or dispatching any provider call!
      if (durableFlagEnabled && durableReadiness.ready && idempotencyKey) {
        const fingerprint = buildRequestFingerprint({
          mode,
          preference,
          action,
          style,
          targetProvider,
          targetModel,
          refinementProvider,
          refinementModel,
          prompt,
        });
        const claim = await defaultPostgresAccountingStore.claimLogicalRequest({
          logicalRequestId: requestId,
          workspaceId: ctx.workspace.id,
          userId: ctx.user.id,
          idempotencyKey,
          requestFingerprint: fingerprint,
          dayKey: managedDayKey,
          periodKey: managedPeriodKey,
        });
        if (!claim.ok) {
          logStructured('warn', 'logical_request_claim_rejected', {
            reason: claim.reason,
            existingStatus: claim.existingStatus ?? null,
          });
          if (claim.reason === 'duplicate_completed') {
            const existing = await findPromptHistoryByIdempotencyKey(
              ctx.workspace.id,
              ctx.user.id,
              idempotencyKey
            );
            if (existing && existing.promptStored) {
              res.json({
                idempotentReplay: true,
                historyId: existing.id,
                refinementMode: existing.refinementMode,
                billingSource: existing.billingSource,
                targetMode: existing.targetMode,
                refinementProvider: existing.refinementProvider,
                refinementModel: existing.refinementModel,
                targetProvider: existing.targetProvider,
                targetModel: existing.targetModel,
                actionType: existing.actionType,
                style: existing.style,
                improvedPrompt: existing.improvedPrompt,
                explanation: existing.explanation,
                keyChanges: JSON.parse(existing.keyChangesJson || '[]'),
                targetedAspects: JSON.parse(existing.targetedAspectsJson || '[]'),
                inputTokens: existing.inputTokens,
                outputTokens: existing.outputTokens,
                estimatedCostInr: existing.estimatedCostInr,
                promptStored: existing.promptStored,
                createdAt: existing.createdAt.toISOString(),
              });
              return;
            }
            // Honest status when completed result cannot be replayed under privacy settings
            res.status(409).json({
              error:
                'This request already completed, but the result cannot be replayed under your privacy settings.',
              code: 'completed_result_unavailable',
              completedResultUnavailable: true,
              existingStatus: claim.existingStatus ?? 'completed_external',
            });
            return;
          }
          res.status(claim.reason === 'accounting_failure' ? 503 : 409).json({
            error: claim.detail,
            code: claim.reason,
          });
          return;
        }
        logicalRequestId = claim.logicalRequestId;
        managedDayKey = claim.dayKey;
        managedPeriodKey = claim.periodKey;
        logicalRequestClaimed = true;
      }

      const routerRes = await routeManagedRefinement(
        {
          prompt,
          systemInstruction: '',
          userInput: '',
          logicalRequestId,
          workspaceId: ctx.workspace.id,
          periodKey: managedPeriodKey,
          isAdminDiagnostic: false,
          onAccountingError: (detail) => {
            logStructured('error', 'durable_accounting_error', {
              stage: detail.stage,
              provider: detail.provider ?? null,
              attemptId: detail.attemptId ?? null,
              message: detail.message,
            });
          },
          buildInstructions: () => {
            const g = ensureGuided();
            return {
              systemInstruction: g.systemInstruction,
              userInput: `${g.promptDirective}\n\nOriginal prompt:\n"""\n${prompt}\n"""`,
            };
          },
          allowInternalSafetyCapFallback: process.env.ALLOW_INTERNAL_CAP_FALLBACK === 'true',
          preference,
          requestId,
          onTelemetry: (event) => {
            // Strictly allowlisted metadata ONLY — never prompts, refined text,
            // raw provider bodies, credentials, Account IDs, headers, or PII.
            logStructured(event.errorKind === 'none' ? 'info' : 'warn', 'managed_ai_provider_event', {
              requestId: event.requestId,
              provider: event.provider,
              model: event.model,
              httpStatus: event.httpStatus,
              errorCode: event.errorCode,
              errorKind: event.errorKind,
              durationMs: event.durationMs,
              finishReason: event.finishReason,
              inputTokens: event.inputTokens,
              outputTokens: event.outputTokens,
              reasoningTokens: event.reasoningTokens ?? null,
              inputTokensSource: event.inputTokensSource,
              outputTokensSource: event.outputTokensSource,
              quotaOutcome: event.quotaOutcome,
              quotaUnits: event.quotaUnits,
              fallbackStatus: event.fallbackStatus,
              cooldownReason: event.cooldownReason,
              cooldownUntilIso: event.cooldownUntilIso,
            });
            if (event.provider === 'cloudflare' || event.provider === 'groq') {
              defaultIntelligenceMetrics.recordProviderOutcome({
                provider: event.provider,
                ok: event.errorKind === 'none',
                inputTokens: event.inputTokens,
                outputTokens: event.outputTokens,
                reasoningTokens: event.reasoningTokens ?? null,
                inputTokensSource: event.inputTokensSource,
                outputTokensSource: event.outputTokensSource,
                quotaUnits: event.quotaUnits,
                estimatedCostInr: 0,
              });
            }
          },
          consent: {
            cloudflare: cloudflareConsented,
            groq: groqConsented,
            isStillAuthorized: () => !requestAbort.signal.aborted,
          },
          userId: String(ctx.user.id),
          targetProfileId: targetProvider,
          strategyOverride: action,
          signal: requestAbort.signal,
          isCancelled: () => requestAbort.signal.aborted,
          recheckConsent: (prov) =>
            !requestAbort.signal.aborted &&
            (prov === 'cloudflare' ? cloudflareConsented : groqConsented),
          recheckEligible: () =>
            isPostgresDurableAccountingFlagEnabled() && !requestAbort.signal.aborted,
          checkAndReserveUserAllowance: async (prov, mod) => {
            const effectiveAllowance = resolveEffectiveMonthlyRefinementLimit({
              isVerifiedAdmin: isVerifiedAdminUser(req.user),
              customerMonthlyLimit: cfg.devMonthlyLimit,
            });
            allowanceIsAdminDev = effectiveAllowance.adminDevApplied;

            // Stage 2A.7F: Single atomic transactional customer allowance hold owned 1:1
            // by logicalRequestId (eliminates split legacy + durable marker crash window).
            if (logicalRequestClaimed) {
              const holdRes = await defaultPostgresAccountingStore.reserveCustomerAllowanceHold({
                logicalRequestId,
                workspaceId: ctx.workspace.id,
                userId: managedUserId,
                periodKey: managedPeriodKey,
                dayKey: managedDayKey,
                isAdminDev: allowanceIsAdminDev,
                monthlyLimit: effectiveAllowance.effectiveLimit,
                dailyLimit: cfg.globalDailyRequestCap,
                provider: prov,
                model: mod,
              });
              if (!holdRes.ok) {
                if (holdRes.reason === 'provider_rate_limited') {
                  return {
                    ok: false as const,
                    reason: 'provider_rate_limited' as const,
                    message: holdRes.detail,
                    retryAfterSeconds: holdRes.retryAfterSeconds,
                  };
                }
                if (holdRes.reason === 'daily_cap_reached') {
                  return {
                    ok: false as const,
                    reason: 'daily_cap_reached' as const,
                    message: `Shared daily free-tier limit reached (${cfg.globalDailyRequestCap}/day). Further requests stop until ${getNextUtcDayResetIso()}.`,
                    resetAt: getNextUtcDayResetIso(),
                  };
                }
                return {
                  ok: false as const,
                  reason: 'monthly_quota_reached' as const,
                  message: effectiveAllowance.adminDevApplied
                    ? `Your administrator development allowance is exhausted (${effectiveAllowance.effectiveLimit}/month). Local refinement remains available. Resets ${getNextUtcMonthResetIso()}.`
                    : `Your monthly AI-assisted refinements allowance is exhausted (${effectiveAllowance.effectiveLimit}/month). Local refinement remains available. Resets ${getNextUtcMonthResetIso()}.`,
                  resetAt: getNextUtcMonthResetIso(),
                };
              }
              managedReserved = true;
              return { ok: true as const, reserveHandle: { atomicHold: true, logicalRequestId } };
            }

            // Fallback path is unreachable for external dispatch because router blocks when durable accounting is not ready.
            return {
              ok: false as const,
              reason: 'daily_cap_reached' as const,
              message: 'Durable accounting is required before reserving external refinement allowance.',
            };
          },
          commitUserAllowance: async (_handle, prov, mod, inTok, outTok) => {
            if (!managedReserved) return;
            const settleRes = await defaultPostgresAccountingStore.settleCustomerAllowanceHold({
              logicalRequestId,
              action: 'commit',
              provider: prov,
              model: mod,
              inputTokens: inTok,
              outputTokens: outTok,
            });
            if (!settleRes.ok) {
              logStructured('error', 'managed_ai_allowance_commit_failed', {
                logicalRequestId,
                reason: settleRes.error ?? 'Unknown error',
              });
              throw new Error(settleRes.error ?? 'Atomic allowance commit failed.');
            }
            managedReserved = false;
          },
          releaseUserAllowance: async (_handle, opts) => {
            if (!managedReserved) return;
            const settleRes = await defaultPostgresAccountingStore.settleCustomerAllowanceHold({
              logicalRequestId,
              action: 'release',
              rateLimited: opts?.rateLimited,
              rateLimitUntilIso: opts?.rateLimit?.retryAfterSeconds
                ? new Date(Date.now() + opts.rateLimit.retryAfterSeconds * 1000).toISOString()
                : null,
            });
            if (!settleRes.ok) {
              logStructured('error', 'managed_ai_allowance_release_failed', {
                logicalRequestId,
                reason: settleRes.error ?? 'Unknown error',
              });
              throw new Error(settleRes.error ?? 'Atomic allowance release failed.');
            }
            managedReserved = false;
          },
        },
        {
          durableStore: defaultPostgresAccountingStore,
          durableAccountingEnabled: durableFlagEnabled,
          resolveGroqModel: async (mpCfg) => {
            // Respect explicit GROQ_MODEL strictly: never trigger model discovery or switch models.
            if (mpCfg.groq.groqConfiguredModel) {
              return providerReadiness.resolveModel(mpCfg.groq).resolvedModel;
            }
            const shouldRefresh = providerReadiness.needsDiscoveryRefresh(mpCfg.groq);
            const initial = providerReadiness.resolveModel(mpCfg.groq);
            if ((!initial.resolvedModel && !initial.primaryModelIssue) || shouldRefresh) {
              const discovered = await providerReadiness.ensureModelsDiscovered(mpCfg.groq);
              if (discovered.rateLimit && !discovered.fromCache && !discovered.cooldownSkipped) {
                await recordGroqRateLimitSnapshot({
                  dayKey: currentUtcDayKey(),
                  rateLimited: discovered.error?.code === 'rate_limited',
                  rateLimit: discovered.rateLimit,
                }).catch(() => {});
              }
            }
            return providerReadiness.resolveModel(mpCfg.groq).resolvedModel;
          },
        }
      );

      if (routerRes.outcome === 'cancelled') {
        if (logicalRequestClaimed) {
          await defaultPostgresAccountingStore
            .updateLogicalRequest({
              logicalRequestId,
              status: 'cancelled',
              allowanceHoldStatus: managedReserved ? 'held' : 'released',
              completed: true,
            })
            .catch((err) => {
              logStructured('error', 'logical_request_cancel_update_failed', {
                logicalRequestId,
                reason: err instanceof Error ? err.message : 'Unknown error',
              });
            });
        }
        if (!res.headersSent) {
          res.status(499).json({ error: routerRes.message, stopped: true });
        }
        return;
      }

      if (routerRes.outcome !== 'success') {
        if (logicalRequestClaimed) {
          await defaultPostgresAccountingStore
            .updateLogicalRequest({
              logicalRequestId,
              status: 'failed',
              allowanceHoldStatus: managedReserved ? 'held' : 'released',
              errorCategory: routerRes.errorKind ?? 'error',
              completed: true,
            })
            .catch((err) => {
              logStructured('error', 'logical_request_fail_update_failed', {
                logicalRequestId,
                reason: err instanceof Error ? err.message : 'Unknown error',
              });
            });
        }
        defaultIntelligenceMetrics.recordServerSubmission({
          succeeded: false,
          language: detectScriptInfo(prompt).script,
        });
        res.status(routerRes.statusCode).json({
          error: routerRes.message,
          stopped: routerRes.stopped,
          errorKind: routerRes.errorKind,
          resetAt: routerRes.resetAt,
          retryAfterSeconds: routerRes.retryAfterSeconds,
          attempts: routerRes.attempts,
        });
        return;
      }

      const detectedScript = detectScriptInfo(prompt).script;

      // Only persist DB history rows & audit logs when an external AI model actually ran
      // (avoid polluting history with local fallback/contradiction stops).
      if (routerRes.provider === 'local') {
        if (logicalRequestClaimed) {
          await defaultPostgresAccountingStore
            .updateLogicalRequest({
              logicalRequestId,
              status: routerRes.externalResultRejected ? 'rejected_local' : 'completed_local',
              allowanceHoldStatus: managedReserved ? 'held' : 'released',
              winningProvider: 'local',
              completed: true,
            })
            .catch((err) => {
              logStructured('error', 'logical_request_local_update_failed', {
                logicalRequestId,
                reason: err instanceof Error ? err.message : 'Unknown error',
              });
            });
        }
        const localEfficiencyOutcome =
          routerRes.routingDecision === 'NO_CHANGE_REQUIRED'
            ? ('already_clear' as const)
            : routerRes.routingDecision === 'CLARIFICATION_REQUIRED'
              ? ('clarification_required' as const)
              : ('local_refinement' as const);
        defaultIntelligenceMetrics.recordServerSubmission({
          succeeded: true,
          routingDecision: routerRes.routingDecision,
          executionMode: 'local',
          efficiencyOutcome: localEfficiencyOutcome,
          language: detectedScript,
          fallbackUsed: routerRes.fallbackUsed,
          externalResultRejected: Boolean(routerRes.externalResultRejected),
          validationIssueKinds: routerRes.validationIssueKinds,
        });
        const guidedMeta = cachedGuided as ReturnType<
          typeof buildKnowledgeGuidedRefinementInstructions
        > | null;
        const detectedTasks = guidedMeta
          ? guidedMeta.detectedTasks
          : [precomputedAnalysis.primaryTask, ...precomputedAnalysis.secondaryTasks];
        res.status(200).json({
          idempotentReplay: false,
          refinementMode: 'managed',
          billingSource: routerRes.billingSource,
          targetMode,
          refinementProvider: 'local',
          refinementModel: routerRes.model,
          targetProvider,
          targetModel,
          actionType: action,
          style,
          improvedPrompt: routerRes.improvedPrompt,
          explanation: routerRes.explanation,
          keyChanges: routerRes.keyChanges,
          targetedAspects: routerRes.targetedAspects,
          fallbackUsed: routerRes.fallbackUsed,
          fallbackReason: routerRes.fallbackReason,
          contradictory: Boolean(routerRes.isContradictory),
          isNoChange: Boolean(routerRes.isNoChange),
          outcomeKind: routerRes.outcomeKind,
          clarificationQuestions: routerRes.clarificationQuestions,
          routingDecision: routerRes.routingDecision,
          routingReason: routerRes.routingReason,
          validationIssues: routerRes.validationIssues,
          inputTokens: null,
          outputTokens: null,
          inputTokensSource: 'none',
          outputTokensSource: 'none',
          estimatedQuotaUnits: 0,
          estimatedQuotaUnitLabel: 'none',
          quotaSource: 'none',
          estimatedCostInr: 0,
          promptStored: false,
          attempts: routerRes.attempts,
          detectedTasks,
          refinementDepth: guidedMeta?.refinementDepth ?? precomputedAnalysis.refinementDepth,
          knowledgeBaseVersion:
            guidedMeta?.knowledgeBaseVersion ?? precomputedAnalysis.knowledgeBaseVersion,
          detectionMethod: guidedMeta?.detectionMethod ?? precomputedAnalysis.detectionMethod,
          createdAt: new Date().toISOString(),
        });
        return;
      }

      if (logicalRequestClaimed) {
        await defaultPostgresAccountingStore
          .updateLogicalRequest({
            logicalRequestId,
            status: 'completed_external',
            allowanceHoldStatus: 'committed',
            winningAttemptId: `${logicalRequestId}:${routerRes.provider}`,
            winningProvider: routerRes.provider,
            completed: true,
          })
          .catch((err) => {
            logStructured('error', 'logical_request_external_update_failed', {
              logicalRequestId,
              reason: err instanceof Error ? err.message : 'Unknown error',
            });
          });
      }

      defaultIntelligenceMetrics.recordServerSubmission({
        succeeded: true,
        routingDecision: routerRes.routingDecision,
        executionMode: 'external_ai',
        efficiencyOutcome: 'generative_ai',
        language: detectedScript,
        fallbackUsed: routerRes.fallbackUsed,
        validationIssueKinds: routerRes.validationIssueKinds,
      });

      const [inserted] = await db
        .insert(promptStudioHistory)
        .values({
          workspaceId: ctx.workspace.id,
          userId: ctx.user.id,
          idempotencyKey: idempotencyKey ?? null,
          refinementMode: 'managed',
          billingSource: routerRes.billingSource,
          targetMode,
          refinementProvider: routerRes.provider,
          refinementModel: routerRes.model,
          targetProvider,
          targetModel,
          actionType: action,
          style,
          originalPrompt: storePrompt ? prompt : '',
          improvedPrompt: storePrompt ? routerRes.improvedPrompt : '',
          promptStored: storePrompt,
          promptPreview,
          explanation: storePrompt ? routerRes.explanation : '',
          keyChangesJson: storePrompt ? JSON.stringify(routerRes.keyChanges) : '[]',
          targetedAspectsJson: JSON.stringify(routerRes.targetedAspects),
          inputTokens: routerRes.tokenAccounting.providerInputTokens,
          outputTokens: routerRes.tokenAccounting.providerOutputTokens,
          estimatedCostInr: 0,
          aiConsentUsed: true,
        })
        .returning();

      await recordAuditLog({
        workspaceId: ctx.workspace.id,
        userId: ctx.user.id,
        actorLabel: ctx.user.displayName || ctx.user.email,
        provider: routerRes.provider,
        activityType: 'policy_assessment',
        severity: 'Low',
        summary: `Refined prompt via ${routerRes.provider} (${routerRes.model})${routerRes.fallbackUsed ? ' [fallback]' : ''} targeting ${targetProvider}`,
        decision: 'Allowed',
      });

      const guided = ensureGuided();
      res.status(200).json({
        idempotentReplay: false,
        historyId: inserted.id,
        refinementMode: 'managed',
        billingSource: routerRes.billingSource,
        targetMode,
        refinementProvider: routerRes.provider,
        refinementModel: routerRes.model,
        targetProvider,
        targetModel,
        actionType: action,
        style,
        improvedPrompt: routerRes.improvedPrompt,
        explanation: routerRes.explanation,
        keyChanges: routerRes.keyChanges,
        targetedAspects: routerRes.targetedAspects,
        fallbackUsed: routerRes.fallbackUsed,
        fallbackReason: routerRes.fallbackReason,
        inputTokens: routerRes.tokenAccounting.providerInputTokens,
        outputTokens: routerRes.tokenAccounting.providerOutputTokens,
        inputTokensSource: routerRes.tokenAccounting.providerInputSource,
        outputTokensSource: routerRes.tokenAccounting.providerOutputSource,
        estimatedQuotaUnits: routerRes.tokenAccounting.estimatedQuotaUnits,
        estimatedQuotaUnitLabel: routerRes.tokenAccounting.estimatedQuotaUnitLabel,
        quotaSource: routerRes.tokenAccounting.quotaSource,
        estimatedCostInr: 0,
        promptStored: storePrompt,
        rateLimit: routerRes.rateLimit,
        attempts: routerRes.attempts,
        routingDecision: routerRes.routingDecision,
        routingReason: routerRes.routingReason,
        validationIssues: routerRes.validationIssues,
        detectedTasks: guided.detectedTasks,
        refinementDepth: guided.refinementDepth,
        knowledgeBaseVersion: guided.knowledgeBaseVersion,
        detectionMethod: guided.detectionMethod,
        createdAt: inserted.createdAt.toISOString(),
      });
      return;
    }

    // -----------------------------------------------------------------
    // MODE C-DEV: OPTIONAL LOCAL OLLAMA (DEV ONLY, BLOCKED IN PROD)
    // -----------------------------------------------------------------
    if (mode === 'ollama') {
      const cfg = getManagedAiConfig();
      if (!cfg.ollamaEnabled) {
        res.status(400).json({
          error: 'Local Ollama integration is disabled (development-only, never exposed in production).',
        });
        return;
      }
      const guided = ensureGuided();
      const systemInstruction = guided.systemInstruction;
      const userInput = `${guided.promptDirective}\n\nOriginal prompt:\n"""\n${prompt}\n"""`;
      const ollamaRes = await refineWithOllama({
        baseUrl: cfg.ollamaBaseUrl,
        enabled: cfg.ollamaEnabled,
        isProduction: cfg.isProduction,
        model: refinementModel,
        systemInstruction,
        userInput,
        maxOutputTokens: cfg.maxOutputTokens,
      });

      const [inserted] = await db
        .insert(promptStudioHistory)
        .values({
          workspaceId: ctx.workspace.id,
          userId: ctx.user.id,
          idempotencyKey: idempotencyKey ?? null,
          refinementMode: 'ollama',
          billingSource: 'local_ollama',
          targetMode,
          refinementProvider: 'ollama',
          refinementModel: ollamaRes.model,
          targetProvider,
          targetModel,
          actionType: action,
          style,
          originalPrompt: storePrompt ? prompt : '',
          improvedPrompt: storePrompt ? ollamaRes.data.improvedPrompt : '',
          promptStored: storePrompt,
          promptPreview,
          explanation: storePrompt ? ollamaRes.data.explanation : '',
          keyChangesJson: storePrompt ? JSON.stringify(ollamaRes.data.keyChanges) : '[]',
          targetedAspectsJson: JSON.stringify(ollamaRes.data.targetedAspects),
          inputTokens: ollamaRes.inputTokens,
          outputTokens: ollamaRes.outputTokens,
          estimatedCostInr: 0,
          aiConsentUsed: true,
        })
        .returning();

      res.status(200).json({
        idempotentReplay: false,
        historyId: inserted.id,
        refinementMode: 'ollama',
        billingSource: 'local_ollama',
        targetMode,
        refinementProvider: 'ollama',
        refinementModel: ollamaRes.model,
        targetProvider,
        targetModel,
        actionType: action,
        style,
        improvedPrompt: ollamaRes.data.improvedPrompt,
        explanation: ollamaRes.data.explanation,
        keyChanges: ollamaRes.data.keyChanges,
        targetedAspects: ollamaRes.data.targetedAspects,
        inputTokens: ollamaRes.inputTokens,
        outputTokens: ollamaRes.outputTokens,
        estimatedCostInr: 0,
        promptStored: storePrompt,
        detectedTasks: guided.detectedTasks,
        refinementDepth: guided.refinementDepth,
        knowledgeBaseVersion: guided.knowledgeBaseVersion,
        detectionMethod: guided.detectionMethod,
        createdAt: inserted.createdAt.toISOString(),
      });
      return;
    }

    // -----------------------------------------------------------------
    // MODE B: INDIVIDUAL BYOK (DISABLED BY DEFAULT IN GROQ-ONLY MODE)
    // -----------------------------------------------------------------
    if (!getManagedAiConfig().byokEnabled) {
      res.status(403).json({
        error:
          'BYOK (OpenAI, Anthropic, and Gemini) is disabled in this Groq-only free-tier configuration. Use PolicyGuard AI (Groq free tier) or Manual Prompt Builder.',
      });
      return;
    }

    if (refinementProvider !== 'openai' && refinementProvider !== 'anthropic' && refinementProvider !== 'gemini') {
      res.status(400).json({ error: 'Unsupported BYOK provider.' });
      return;
    }

    const rawConn = await getRawProviderConnectionForOwner(
      ctx.workspace.id,
      ctx.user.id,
      refinementProvider
    );
    if (!rawConn) {
      res.status(400).json({
        error: `No personal ${refinementProvider} API key is connected for your account. Connect one in Settings → Connected AI Providers.`,
      });
      return;
    }

    let verifiedModels: VerifiedModelInfo[] = [];
    try {
      const parsedModels = JSON.parse(rawConn.availableModelsJson);
      if (Array.isArray(parsedModels)) verifiedModels = parsedModels;
    } catch {
      verifiedModels = [];
    }
    if (!verifiedModels.some((m) => m.id === refinementModel)) {
      res.status(400).json({
        error: `Model "${refinementModel}" is not in your verified ${refinementProvider} model list. Test your connection to refresh models.`,
      });
      return;
    }

    plainKey = decryptCredential(
      {
        ciphertext: rawConn.keyCiphertext,
        iv: rawConn.keyIv,
        authTag: rawConn.keyAuthTag,
        keyVersion: rawConn.keyVersion,
      },
      {
        workspaceId: ctx.workspace.id,
        ownerUserId: ctx.user.id,
        provider: refinementProvider,
        keyVersion: rawConn.keyVersion,
      }
    );

    const guided = ensureGuided();
    const systemInstruction = guided.systemInstruction;
    const userInput = `${guided.promptDirective}\n\nOriginal prompt:\n"""\n${prompt}\n"""`;
    const adapter = getProviderAdapter(refinementProvider);
    const result = await adapter.generateStructuredJson({
      apiKey: plainKey,
      model: refinementModel,
      systemInstruction,
      userInput,
      schema: PROMPT_REFINE_OUTPUT_SCHEMA,
      jsonSchema: PROMPT_REFINE_JSON_SCHEMA,
      label: `${refinementProvider} prompt refinement`,
    });

    const estimatedCostInr = await estimateModelCostInr(
      refinementProvider,
      result.model,
      result.inputTokens,
      result.outputTokens
    );

    const [inserted] = await db
      .insert(promptStudioHistory)
      .values({
        workspaceId: ctx.workspace.id,
        userId: ctx.user.id,
        idempotencyKey: idempotencyKey ?? null,
        refinementMode: 'byok',
        billingSource: 'user_byok',
        targetMode,
        refinementProvider,
        refinementModel: result.model,
        targetProvider,
        targetModel,
        actionType: action,
        style,
        originalPrompt: storePrompt ? prompt : '',
        improvedPrompt: storePrompt ? result.data.improvedPrompt : '',
        promptStored: storePrompt,
        promptPreview,
        explanation: storePrompt ? result.data.explanation : '',
        keyChangesJson: storePrompt ? JSON.stringify(result.data.keyChanges) : '[]',
        targetedAspectsJson: JSON.stringify(result.data.targetedAspects),
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        estimatedCostInr,
        aiConsentUsed: true,
      })
      .returning();

    await recordAuditLog({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      actorLabel: ctx.user.displayName || ctx.user.email,
      provider: refinementProvider,
      activityType: 'policy_assessment',
      severity: 'Low',
      summary: `Refined prompt via ${refinementProvider} (${result.model}) targeting ${targetProvider}`,
      decision: 'Allowed',
    });

    res.status(200).json({
      idempotentReplay: false,
      historyId: inserted.id,
      refinementMode: 'byok',
      billingSource: 'user_byok',
      targetMode,
      refinementProvider,
      refinementModel: result.model,
      targetProvider,
      targetModel,
      actionType: action,
      style,
      improvedPrompt: result.data.improvedPrompt,
      explanation: result.data.explanation,
      keyChanges: result.data.keyChanges,
      targetedAspects: result.data.targetedAspects,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      estimatedCostInr,
      promptStored: storePrompt,
      detectedTasks: guided.detectedTasks,
      refinementDepth: guided.refinementDepth,
      knowledgeBaseVersion: guided.knowledgeBaseVersion,
      detectionMethod: guided.detectionMethod,
      createdAt: inserted.createdAt.toISOString(),
    });
  } catch (err) {
    if (managedReserved) {
      await releaseManagedAiSlot({
        userId: managedUserId,
        periodKey: managedPeriodKey,
        dayKey: managedDayKey,
        rateLimited: err instanceof GroqRateLimitError,
        rateLimit: err instanceof GroqRateLimitError ? err.rateLimit : undefined,
      }).catch(() => {});
      managedReserved = false;
    }

    if (err instanceof GroqRateLimitError) {
      providerReadiness.markInferenceFailure(err.message);
      res.status(429).json({
        error: err.message,
        stopped: true,
        rateLimit: err.rateLimit,
      });
      return;
    }
    if (err instanceof CredentialConfigError || err instanceof CredentialDecryptError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    if (
      err instanceof OllamaSecurityError ||
      err instanceof ProviderRequestError ||
      err instanceof GeminiServiceError
    ) {
      res.status(err.statusCode).json({
        error: sanitizeErrorMessage(err.message, plainKey),
      });
      return;
    }
    next(err);
  } finally {
    plainKey = '';
    if (dedupeKey) releaseInFlightLock(dedupeKey);
  }
});

app.get('/api/prompt-studio/history', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const history = await listPromptHistoryForOwner(
      ctx.workspace.id,
      ctx.user.id,
      ctx.user.promptRetentionDays
    );
    res.json({ history });
  } catch (err) {
    next(err);
  }
});

const patchHistorySchema = z.object({
  improvedPrompt: z.string().trim().min(1).max(8000).optional(),
  linkedAssessmentId: z.number().int().positive().nullable().optional(),
});

app.patch('/api/prompt-studio/history/:id', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid history record ID.' });
      return;
    }
    const parsed = patchHistorySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid update payload.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');

    if (parsed.data.linkedAssessmentId) {
      const check = await getAssessmentByIdWithFindings(ctx.workspace.id, parsed.data.linkedAssessmentId);
      if (!check) {
        res.status(404).json({ error: 'Linked policy assessment not found in your workspace.' });
        return;
      }
    }

    const updated = await updatePromptHistoryByIdForOwner({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      id,
      improvedPrompt: parsed.data.improvedPrompt,
      linkedAssessmentId: parsed.data.linkedAssessmentId,
    });
    if (!updated) {
      res.status(404).json({ error: 'Prompt history item not found.' });
      return;
    }
    res.json({ updated: true, id: updated.id });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/prompt-studio/history/:id', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid history record ID.' });
      return;
    }
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const deleted = await deletePromptHistoryByIdForOwner(ctx.workspace.id, ctx.user.id, id);
    if (!deleted) {
      res.status(404).json({ error: 'Prompt history item not found.' });
      return;
    }
    res.json({ deleted: true, id });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// PERSONAL AI HUB SUMMARY (AGGREGATED FROM EXISTING REAL DATA ONLY)
// =========================================================================

app.get('/api/hub/summary', generalLimiter, requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const ctx = await getOrCreateSessionContext(req.user!.uid, req.user!.email ?? '');
    const [providers, assessments, usageData, history, managedAi] = await Promise.all([
      listProviderConnectionsForOwner(ctx.workspace.id, ctx.user.id),
      listAssessmentsWithFindings(ctx.workspace.id, ctx.user.promptRetentionDays),
      listUsageAndSummary(ctx.workspace.id),
      listPromptHistoryForOwner(ctx.workspace.id, ctx.user.id, ctx.user.promptRetentionDays),
      buildManagedAiStatusPayload(ctx.user.id, isVerifiedAdminUser(req.user)),
    ]);

    const recordedSpendInr = usageData.records.reduce(
      (sum, r) => sum + Number(r.recordedCostInr || 0),
      0
    );

    res.json({
      encryptionConfigured: isEncryptionKeyConfigured(),
      user: {
        displayName: ctx.user.displayName,
        email: ctx.user.email,
        aiConsentDefault: ctx.user.aiConsentDefault,
        storePromptContent: ctx.user.storePromptContent,
        promptRetentionDays: ctx.user.promptRetentionDays,
      },
      planTier: ctx.subscription.planTier,
      connectedProviders: providers,
      managedAi,
      assessmentsCount: assessments.length,
      highRiskCount: assessments.filter((a) => a.severity === 'High' || a.severity === 'Critical').length,
      recordedSpendInr: Number(recordedSpendInr.toFixed(2)),
      usageRecordsCount: usageData.records.length,
      projectsCount: usageData.projects.length,
      recentAssessments: assessments.slice(0, 5),
      recentPrompts: history.slice(0, 5),
    });
  } catch (err) {
    next(err);
  }
});

// Explicit JSON 404 handler for unknown /api/* routes (never fall through to Vite SPA HTML)
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Centralised error handler
app.use(errorHandler);

// Start Vite dev middleware or serve built dist/
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, '0.0.0.0', () => {
    logStructured('info', 'server_started', { port, mode: isProd ? 'production' : 'development' });
    // Non-blocking startup config summary (strictly non-secret booleans and active defaults)
    logStructured('info', 'ai_provider_config_summary', getSafeMultiProviderSummary());

    // Independent multi-tenant prompt retention sweeper (runs regardless of page visits)
    const runRetentionSweep = async () => {
      try {
        const scrubbedCount = await scrubAllExpiredPromptContent();
        if (scrubbedCount > 0) {
          logStructured('info', 'prompt_retention_sweep_completed', { scrubbedCount });
        }
      } catch (err) {
        logStructured('warn', 'prompt_retention_sweep_failed', {
          reason: err instanceof Error ? err.message : 'Unknown error',
        });
      }
    };

    const startupTimer = setTimeout(() => {
      void runRetentionSweep();
    }, 10_000);
    startupTimer.unref();

    const intervalTimer = setInterval(() => {
      void runRetentionSweep();
    }, 60 * 60 * 1000);
    intervalTimer.unref();

    // Stage 2A.7D: Bounded startup + scheduled recovery loop for stale durable reservations
    // and abandoned customer allowance holds (no-op unless durable accounting is ready).
    startDurableAccountingRecoveryLoop({
      store: defaultPostgresAccountingStore,
      onRecovered: (result) => {
        if (result.reclaimedAttempts > 0 || result.reclaimedAllowanceHolds > 0) {
          logStructured('info', 'durable_accounting_recovery_completed', {
            reclaimedAttempts: result.reclaimedAttempts,
            reclaimedAllowanceHolds: result.reclaimedAllowanceHolds,
            errors: result.errors,
          });
        }
      },
    });
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { db } from './index.ts';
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
  providerConnections,
  subscriptions,
  usageRecords,
  users,
  workspaces,
} from './schema.ts';
import { MODEL_PRICING_SEEDS, PLAN_ENTITLEMENTS, POLICY_LIBRARY_SEEDS } from '../server/seedData.ts';
import { maskApiKey } from '../server/crypto.ts';
import type { ProviderKey } from '../server/policyRules.ts';
import type { GroqRateLimitSnapshot } from '../server/managedAi.ts';

function currentMonthKey(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function dbError(label: string, error: unknown): Error {
  console.error(`DB error [${label}]:`, error);
  return new Error('Database operation failed. Please try again later.', { cause: error });
}

let _referenceSeeded = false;

export async function ensureReferenceDataSeeded(): Promise<void> {
  if (_referenceSeeded) return;
  try {
    for (const item of POLICY_LIBRARY_SEEDS) {
      await db
        .insert(policyLibrary)
        .values(item)
        .onConflictDoNothing({ target: policyLibrary.slug });
    }
    for (const price of MODEL_PRICING_SEEDS) {
      await db
        .insert(modelPricing)
        .values(price)
        .onConflictDoNothing({ target: modelPricing.slug });
    }
    _referenceSeeded = true;
  } catch (error) {
    throw dbError('ensureReferenceDataSeeded', error);
  }
}

export interface SessionContext {
  user: typeof users.$inferSelect;
  workspace: typeof workspaces.$inferSelect;
  subscription: typeof subscriptions.$inferSelect;
  budget: typeof budgets.$inferSelect;
}

export async function getOrCreateSessionContext(
  uid: string,
  email: string,
  displayName?: string
): Promise<SessionContext> {
  try {
    await ensureReferenceDataSeeded();

    // Atomic user upsert
    const upsertedUsers = await db
      .insert(users)
      .values({
        uid,
        email: email || `${uid}@policyguard.local`,
        displayName: displayName || email?.split('@')[0] || 'Member',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: email || `${uid}@policyguard.local`,
          updatedAt: new Date(),
        },
      })
      .returning();

    const user = upsertedUsers[0];

    // Ensure private workspace exists
    let existingWorkspaces = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.ownerUserId, user.id))
      .limit(1);

    let workspace = existingWorkspaces[0];
    if (!workspace) {
      const created = await db
        .insert(workspaces)
        .values({
          ownerUserId: user.id,
          name: 'Project 1',
          description: 'Private workspace for AI prompts, policy checks, and efficiency insights.',
        })
        .returning();
      workspace = created[0];

      // Seed default governance rules for this new user's workspace
      await db.insert(governanceRules).values([
        {
          workspaceId: workspace.id,
          name: 'Sensitive file access requires approval',
          description: 'Require review before reading .env files, private keys, or credential stores.',
          actionType: 'secret_file',
          defaultDecision: 'Blocked',
          enabled: true,
        },
        {
          workspaceId: workspace.id,
          name: 'Production database deletion requires approval',
          description: 'Block or escalate DROP/TRUNCATE/DELETE operations against production schemas.',
          actionType: 'db_delete',
          defaultDecision: 'Blocked',
          enabled: true,
        },
        {
          workspaceId: workspace.id,
          name: 'Environment variable access requires approval',
          description: 'Flag reads or exports of environment variables containing secrets.',
          actionType: 'env_access',
          defaultDecision: 'Review',
          enabled: true,
        },
        {
          workspaceId: workspace.id,
          name: 'External data transmission requires approval',
          description: 'Require approval for outbound HTTP requests to unapproved external hosts.',
          actionType: 'network_egress',
          defaultDecision: 'Review',
          enabled: true,
        },
        {
          workspaceId: workspace.id,
          name: 'Destructive terminal commands require approval',
          description: 'Pause recursive deletions, force pushes, or shell pipes for human sign-off.',
          actionType: 'terminal_destructive',
          defaultDecision: 'Review',
          enabled: true,
        },
      ]);

      // Create starter default project
      await db.insert(projects).values({
        workspaceId: workspace.id,
        name: 'General AI Workflows',
        description: 'Default project for tracking prompts and API usage.',
        ownerLabel: user.displayName || user.email,
        primaryProvider: 'openai',
        monthlyBudgetInr: 5000,
      });

      // Audit sign-up/onboarding creation
      await db.insert(activityLogs).values({
        workspaceId: workspace.id,
        userId: user.id,
        actorLabel: user.displayName || user.email,
        projectLabel: workspace.name,
        provider: 'system',
        activityType: 'auth',
        severity: 'Low',
        summary: 'Workspace provisioned for authenticated user.',
        decision: 'Allowed',
      });
    }

    // Ensure subscription row exists & resets monthly counter on new month
    const monthKey = currentMonthKey();
    let subRows = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.workspaceId, workspace.id))
      .limit(1);

    let subscription = subRows[0];
    if (!subscription) {
      const ent = PLAN_ENTITLEMENTS.starter;
      const inserted = await db
        .insert(subscriptions)
        .values({
          workspaceId: workspace.id,
          planTier: 'starter',
          billingCycle: 'monthly',
          status: 'mvp_preview',
          monthlyAssessmentLimit: ent.monthlyAssessmentLimit,
          monthlyUsageRecordLimit: ent.monthlyUsageRecordLimit,
          maxProjects: ent.maxProjects,
          assessmentsUsed: 0,
          usageRecordsUsed: 0,
          periodStart: monthKey,
        })
        .returning();
      subscription = inserted[0];
    } else if (subscription.periodStart !== monthKey) {
      const updated = await db
        .update(subscriptions)
        .set({
          periodStart: monthKey,
          assessmentsUsed: 0,
          usageRecordsUsed: 0,
          updatedAt: new Date(),
        })
        .where(eq(subscriptions.id, subscription.id))
        .returning();
      subscription = updated[0];
    }

    // Ensure budget row exists
    let budgetRows = await db
      .select()
      .from(budgets)
      .where(eq(budgets.workspaceId, workspace.id))
      .limit(1);

    let budget = budgetRows[0];
    if (!budget) {
      const inserted = await db
        .insert(budgets)
        .values({
          workspaceId: workspace.id,
          monthlyCapInr: 18000,
          threshold50Enabled: true,
          threshold75Enabled: true,
          threshold90Enabled: true,
        })
        .returning();
      budget = inserted[0];
    }

    return { user, workspace, subscription, budget };
  } catch (error) {
    throw dbError('getOrCreateSessionContext', error);
  }
}

export async function recordAuditLog(params: {
  workspaceId: number;
  userId?: number | null;
  actorLabel: string;
  projectLabel?: string;
  provider?: string;
  activityType: string;
  severity?: 'Low' | 'Medium' | 'High' | 'Critical';
  summary: string;
  decision?: 'Allowed' | 'Review' | 'Blocked';
}) {
  try {
    await db.insert(activityLogs).values({
      workspaceId: params.workspaceId,
      userId: params.userId ?? null,
      actorLabel: params.actorLabel.slice(0, 120),
      projectLabel: (params.projectLabel ?? '').slice(0, 120),
      provider: params.provider ?? 'system',
      activityType: params.activityType,
      severity: params.severity ?? 'Low',
      summary: params.summary.slice(0, 280),
      decision: params.decision ?? 'Allowed',
    });
  } catch (error) {
    console.error('Failed to persist audit log:', error);
  }
}

export async function scrubExpiredPromptContent(
  workspaceId: number,
  retentionDays: number
): Promise<number> {
  try {
    const safeDays = Math.max(1, Math.min(365, Math.floor(retentionDays)));
    const cutoff = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);
    const updatedAssessments = await db
      .update(policyAssessments)
      .set({ promptText: '', promptStored: false })
      .where(
        and(
          eq(policyAssessments.workspaceId, workspaceId),
          eq(policyAssessments.promptStored, true),
          lt(policyAssessments.createdAt, cutoff)
        )
      )
      .returning({ id: policyAssessments.id });

    const updatedStudio = await db
      .update(promptStudioHistory)
      .set({
        originalPrompt: '',
        improvedPrompt: '',
        explanation: '',
        keyChangesJson: '[]',
        promptStored: false,
      })
      .where(
        and(
          eq(promptStudioHistory.workspaceId, workspaceId),
          lt(promptStudioHistory.createdAt, cutoff),
          sql`(${promptStudioHistory.promptStored} = true OR ${promptStudioHistory.explanation} <> '' OR ${promptStudioHistory.keyChangesJson} <> '[]')`
        )
      )
      .returning({ id: promptStudioHistory.id });

    return updatedAssessments.length + updatedStudio.length;
  } catch (error) {
    throw dbError('scrubExpiredPromptContent', error);
  }
}

/**
 * Global, multi-tenant prompt retention sweeper.
 * Runs independently of any page visit or GET request.
 * Uses each user's own prompt_retention_days (clamped 1..365) and physically
 * overwrites expired policy_assessments.prompt_text and prompt_studio_history
 * original/improved prompts AND derived explanation/key_changes_json.
 */
export async function scrubAllExpiredPromptContent(): Promise<number> {
  try {
    const assessmentResult = await db.execute(sql`
      UPDATE policy_assessments AS pa
      SET prompt_text = '',
          prompt_stored = false
      FROM users AS u
      WHERE pa.user_id = u.id
        AND pa.prompt_stored = true
        AND pa.created_at < (
          NOW() - make_interval(days => GREATEST(1, LEAST(365, u.prompt_retention_days)))
        )
      RETURNING pa.id
    `);

    const studioResult = await db.execute(sql`
      UPDATE prompt_studio_history AS ps
      SET original_prompt = '',
          improved_prompt = '',
          explanation = '',
          key_changes_json = '[]',
          prompt_stored = false
      FROM users AS u
      WHERE ps.user_id = u.id
        AND (ps.prompt_stored = true OR ps.explanation <> '' OR ps.key_changes_json <> '[]')
        AND ps.created_at < (
          NOW() - make_interval(days => GREATEST(1, LEAST(365, u.prompt_retention_days)))
        )
      RETURNING ps.id
    `);

    const aCount = Array.isArray(assessmentResult.rows) ? assessmentResult.rows.length : 0;
    const sCount = Array.isArray(studioResult.rows) ? studioResult.rows.length : 0;
    return aCount + sCount;
  } catch (error) {
    throw dbError('scrubAllExpiredPromptContent', error);
  }
}

export async function listAssessmentsWithFindings(workspaceId: number, retentionDays?: number) {
  try {
    if (retentionDays !== undefined) {
      await scrubExpiredPromptContent(workspaceId, retentionDays);
    }

    const assessments = await db
      .select()
      .from(policyAssessments)
      .where(eq(policyAssessments.workspaceId, workspaceId))
      .orderBy(desc(policyAssessments.createdAt))
      .limit(30);

    const allFindings = await db
      .select()
      .from(policyFindings)
      .where(eq(policyFindings.workspaceId, workspaceId));

    const findingsByAssessment = new Map<number, typeof allFindings>();
    for (const f of allFindings) {
      const list = findingsByAssessment.get(f.assessmentId) ?? [];
      list.push(f);
      findingsByAssessment.set(f.assessmentId, list);
    }

    return assessments.map((a) => ({
      ...a,
      conceptualDiffs: safeParseJson(a.conceptualDiffsJson, []),
      findings: findingsByAssessment.get(a.id) ?? [],
    }));
  } catch (error) {
    throw dbError('listAssessmentsWithFindings', error);
  }
}

export async function getAssessmentByIdWithFindings(
  workspaceId: number,
  assessmentId: number,
  retentionDays?: number
) {
  try {
    if (retentionDays !== undefined) {
      await scrubExpiredPromptContent(workspaceId, retentionDays);
    }

    const rows = await db
      .select()
      .from(policyAssessments)
      .where(and(eq(policyAssessments.id, assessmentId), eq(policyAssessments.workspaceId, workspaceId)))
      .limit(1);
    const assessment = rows[0];
    if (!assessment) return null;

    const findings = await db
      .select()
      .from(policyFindings)
      .where(and(eq(policyFindings.assessmentId, assessment.id), eq(policyFindings.workspaceId, workspaceId)));

    return {
      ...assessment,
      conceptualDiffs: safeParseJson(assessment.conceptualDiffsJson, []),
      findings,
    };
  } catch (error) {
    throw dbError('getAssessmentByIdWithFindings', error);
  }
}

export async function deleteAssessmentById(workspaceId: number, assessmentId: number) {
  try {
    const deleted = await db
      .delete(policyAssessments)
      .where(and(eq(policyAssessments.id, assessmentId), eq(policyAssessments.workspaceId, workspaceId)))
      .returning({
        id: policyAssessments.id,
        provider: policyAssessments.provider,
        category: policyAssessments.category,
        severity: policyAssessments.severity,
      });
    return deleted[0] ?? null;
  } catch (error) {
    throw dbError('deleteAssessmentById', error);
  }
}

function safeParseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function listUsageAndSummary(workspaceId: number) {
  try {
    const records = await db
      .select()
      .from(usageRecords)
      .where(eq(usageRecords.workspaceId, workspaceId))
      .orderBy(desc(usageRecords.usageDate), desc(usageRecords.id))
      .limit(500);

    const wsProjects = await db
      .select()
      .from(projects)
      .where(eq(projects.workspaceId, workspaceId))
      .orderBy(desc(projects.createdAt));

    const pricing = await db.select().from(modelPricing);

    const budgetRows = await db
      .select()
      .from(budgets)
      .where(eq(budgets.workspaceId, workspaceId))
      .limit(1);

    return {
      records,
      projects: wsProjects,
      pricing,
      budget: budgetRows[0] ?? null,
    };
  } catch (error) {
    throw dbError('listUsageAndSummary', error);
  }
}

export async function verifyProjectOwnership(workspaceId: number, projectId: number | null) {
  if (!projectId) return null;
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function listGovernanceState(workspaceId: number) {
  try {
    const rules = await db
      .select()
      .from(governanceRules)
      .where(eq(governanceRules.workspaceId, workspaceId))
      .orderBy(desc(governanceRules.createdAt));

    const events = await db
      .select()
      .from(agentEvents)
      .where(eq(agentEvents.workspaceId, workspaceId))
      .orderBy(desc(agentEvents.createdAt))
      .limit(100);

    const wsProjects = await db
      .select()
      .from(projects)
      .where(eq(projects.workspaceId, workspaceId))
      .orderBy(desc(projects.createdAt));

    return { rules, events, projects: wsProjects };
  } catch (error) {
    throw dbError('listGovernanceState', error);
  }
}

export async function deleteAllUserData(uid: string) {
  try {
    // Cascade deletes workspace, assessments, findings, usage records, rules, events, logs,
    // projects, budgets, subscriptions, provider_connections, and prompt_studio_history.
    const deleted = await db.delete(users).where(eq(users.uid, uid)).returning({ id: users.id });
    return deleted.length > 0;
  } catch (error) {
    throw dbError('deleteAllUserData', error);
  }
}

// =========================================================================
// INDIVIDUAL BYOK PROVIDER CONNECTIONS (STRICT WORKSPACE + OWNER ISOLATION)
// =========================================================================

export interface SafeProviderConnectionView {
  id: number;
  provider: ProviderKey;
  credentialScope: string;
  keyLast4: string;
  keyMasked: string;
  status: 'verified' | 'error' | 'untested';
  lastError: string;
  lastTestedAt: string | null;
  availableModels: { id: string; displayName: string; provider: ProviderKey; source: string; capabilities: string[] }[];
  modelsVerifiedAt: string | null;
  defaultModel: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

function toSafeProviderView(row: typeof providerConnections.$inferSelect): SafeProviderConnectionView {
  const provider = row.provider as ProviderKey;
  let availableModels: SafeProviderConnectionView['availableModels'] = [];
  try {
    const parsed = JSON.parse(row.availableModelsJson);
    if (Array.isArray(parsed)) availableModels = parsed;
  } catch {
    availableModels = [];
  }
  return {
    id: row.id,
    provider,
    credentialScope: row.credentialScope,
    keyLast4: row.keyLast4,
    keyMasked: maskApiKey(provider, row.keyLast4),
    status: (row.status === 'verified' || row.status === 'error' ? row.status : 'untested'),
    lastError: row.lastError,
    lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    availableModels,
    modelsVerifiedAt: row.modelsVerifiedAt ? row.modelsVerifiedAt.toISOString() : null,
    defaultModel: row.defaultModel,
    isDefault: row.isDefault,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listProviderConnectionsForOwner(
  workspaceId: number,
  ownerUserId: number
): Promise<SafeProviderConnectionView[]> {
  try {
    const rows = await db
      .select()
      .from(providerConnections)
      .where(
        and(
          eq(providerConnections.workspaceId, workspaceId),
          eq(providerConnections.ownerUserId, ownerUserId),
          eq(providerConnections.credentialScope, 'personal')
        )
      )
      .orderBy(desc(providerConnections.isDefault), providerConnections.provider);
    return rows.map(toSafeProviderView);
  } catch (error) {
    throw dbError('listProviderConnectionsForOwner', error);
  }
}

export async function getRawProviderConnectionForOwner(
  workspaceId: number,
  ownerUserId: number,
  provider: ProviderKey
): Promise<typeof providerConnections.$inferSelect | null> {
  try {
    const rows = await db
      .select()
      .from(providerConnections)
      .where(
        and(
          eq(providerConnections.workspaceId, workspaceId),
          eq(providerConnections.ownerUserId, ownerUserId),
          eq(providerConnections.credentialScope, 'personal'),
          eq(providerConnections.provider, provider)
        )
      )
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    throw dbError('getRawProviderConnectionForOwner', error);
  }
}

export async function upsertProviderConnectionForOwner(params: {
  workspaceId: number;
  ownerUserId: number;
  provider: ProviderKey;
  keyCiphertext: string;
  keyIv: string;
  keyAuthTag: string;
  keyVersion: number;
  keyLast4: string;
  status: 'verified' | 'error' | 'untested';
  lastError: string;
  lastTestedAt: Date | null;
  availableModelsJson: string;
  modelsVerifiedAt: Date | null;
  defaultModel: string;
  setAsDefault?: boolean;
}): Promise<SafeProviderConnectionView> {
  try {
    const existing = await getRawProviderConnectionForOwner(
      params.workspaceId,
      params.ownerUserId,
      params.provider
    );
    const allOwned = await listProviderConnectionsForOwner(params.workspaceId, params.ownerUserId);
    const shouldBeDefault =
      Boolean(params.setAsDefault) ||
      (allOwned.length === 0) ||
      Boolean(existing?.isDefault && params.setAsDefault !== false);

    if (shouldBeDefault) {
      await db
        .update(providerConnections)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(
          and(
            eq(providerConnections.workspaceId, params.workspaceId),
            eq(providerConnections.ownerUserId, params.ownerUserId),
            eq(providerConnections.credentialScope, 'personal')
          )
        );
    }

    if (existing) {
      const [updated] = await db
        .update(providerConnections)
        .set({
          keyCiphertext: params.keyCiphertext,
          keyIv: params.keyIv,
          keyAuthTag: params.keyAuthTag,
          keyVersion: params.keyVersion,
          keyLast4: params.keyLast4,
          status: params.status,
          lastError: params.lastError,
          lastTestedAt: params.lastTestedAt,
          availableModelsJson: params.availableModelsJson,
          modelsVerifiedAt: params.modelsVerifiedAt,
          defaultModel: params.defaultModel,
          isDefault: shouldBeDefault,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(providerConnections.id, existing.id),
            eq(providerConnections.workspaceId, params.workspaceId),
            eq(providerConnections.ownerUserId, params.ownerUserId)
          )
        )
        .returning();
      return toSafeProviderView(updated);
    }

    const [inserted] = await db
      .insert(providerConnections)
      .values({
        workspaceId: params.workspaceId,
        ownerUserId: params.ownerUserId,
        credentialScope: 'personal',
        provider: params.provider,
        keyCiphertext: params.keyCiphertext,
        keyIv: params.keyIv,
        keyAuthTag: params.keyAuthTag,
        keyVersion: params.keyVersion,
        keyLast4: params.keyLast4,
        status: params.status,
        lastError: params.lastError,
        lastTestedAt: params.lastTestedAt,
        availableModelsJson: params.availableModelsJson,
        modelsVerifiedAt: params.modelsVerifiedAt,
        defaultModel: params.defaultModel,
        isDefault: shouldBeDefault,
      })
      .returning();
    return toSafeProviderView(inserted);
  } catch (error) {
    throw dbError('upsertProviderConnectionForOwner', error);
  }
}

export async function updateProviderConnectionStatusForOwner(params: {
  workspaceId: number;
  ownerUserId: number;
  provider: ProviderKey;
  status: 'verified' | 'error' | 'untested';
  lastError: string;
  lastTestedAt: Date;
  availableModelsJson?: string;
  modelsVerifiedAt?: Date | null;
  defaultModel?: string;
}): Promise<SafeProviderConnectionView | null> {
  try {
    const patch: Partial<typeof providerConnections.$inferInsert> = {
      status: params.status,
      lastError: params.lastError,
      lastTestedAt: params.lastTestedAt,
      updatedAt: new Date(),
    };
    if (params.availableModelsJson !== undefined) patch.availableModelsJson = params.availableModelsJson;
    if (params.modelsVerifiedAt !== undefined) patch.modelsVerifiedAt = params.modelsVerifiedAt;
    if (params.defaultModel !== undefined) patch.defaultModel = params.defaultModel;

    const [updated] = await db
      .update(providerConnections)
      .set(patch)
      .where(
        and(
          eq(providerConnections.workspaceId, params.workspaceId),
          eq(providerConnections.ownerUserId, params.ownerUserId),
          eq(providerConnections.credentialScope, 'personal'),
          eq(providerConnections.provider, params.provider)
        )
      )
      .returning();
    return updated ? toSafeProviderView(updated) : null;
  } catch (error) {
    throw dbError('updateProviderConnectionStatusForOwner', error);
  }
}

export async function updateProviderDefaultForOwner(params: {
  workspaceId: number;
  ownerUserId: number;
  provider: ProviderKey;
  isDefault?: boolean;
  defaultModel?: string;
}): Promise<SafeProviderConnectionView | null> {
  try {
    if (params.isDefault) {
      await db
        .update(providerConnections)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(
          and(
            eq(providerConnections.workspaceId, params.workspaceId),
            eq(providerConnections.ownerUserId, params.ownerUserId),
            eq(providerConnections.credentialScope, 'personal')
          )
        );
    }

    const patch: Partial<typeof providerConnections.$inferInsert> = { updatedAt: new Date() };
    if (params.isDefault !== undefined) patch.isDefault = params.isDefault;
    if (params.defaultModel !== undefined) patch.defaultModel = params.defaultModel;

    const [updated] = await db
      .update(providerConnections)
      .set(patch)
      .where(
        and(
          eq(providerConnections.workspaceId, params.workspaceId),
          eq(providerConnections.ownerUserId, params.ownerUserId),
          eq(providerConnections.credentialScope, 'personal'),
          eq(providerConnections.provider, params.provider)
        )
      )
      .returning();
    return updated ? toSafeProviderView(updated) : null;
  } catch (error) {
    throw dbError('updateProviderDefaultForOwner', error);
  }
}

export async function deleteProviderConnectionForOwner(
  workspaceId: number,
  ownerUserId: number,
  provider: ProviderKey
): Promise<boolean> {
  try {
    const deleted = await db
      .delete(providerConnections)
      .where(
        and(
          eq(providerConnections.workspaceId, workspaceId),
          eq(providerConnections.ownerUserId, ownerUserId),
          eq(providerConnections.credentialScope, 'personal'),
          eq(providerConnections.provider, provider)
        )
      )
      .returning({ id: providerConnections.id, wasDefault: providerConnections.isDefault });

    if (deleted.length === 0) return false;

    if (deleted[0].wasDefault) {
      const remaining = await listProviderConnectionsForOwner(workspaceId, ownerUserId);
      if (remaining.length > 0) {
        await db
          .update(providerConnections)
          .set({ isDefault: true, updatedAt: new Date() })
          .where(
            and(
              eq(providerConnections.id, remaining[0].id),
              eq(providerConnections.workspaceId, workspaceId),
              eq(providerConnections.ownerUserId, ownerUserId)
            )
          );
      }
    }
    return true;
  } catch (error) {
    throw dbError('deleteProviderConnectionForOwner', error);
  }
}

// =========================================================================
// PROMPT STUDIO HISTORY & PRICING ESTIMATE HELPERS
// =========================================================================

export async function estimateModelCostInr(
  provider: ProviderKey,
  model: string,
  inputTokens: number | null,
  outputTokens: number | null
): Promise<number | null> {
  if (inputTokens === null || outputTokens === null) return null;
  try {
    const rows = await db
      .select()
      .from(modelPricing)
      .where(eq(modelPricing.provider, provider));
    const exact = rows.find((r) => r.model.toLowerCase() === model.toLowerCase());
    if (!exact) return null;
    const usd =
      (inputTokens / 1_000_000) * exact.inputPricePerMillionUsd +
      (outputTokens / 1_000_000) * exact.outputPricePerMillionUsd;
    return Number((usd * exact.usdToInrRate).toFixed(4));
  } catch {
    return null;
  }
}

export async function findPromptHistoryByIdempotencyKey(
  workspaceId: number,
  userId: number,
  idempotencyKey: string
) {
  try {
    const rows = await db
      .select()
      .from(promptStudioHistory)
      .where(
        and(
          eq(promptStudioHistory.workspaceId, workspaceId),
          eq(promptStudioHistory.userId, userId),
          eq(promptStudioHistory.idempotencyKey, idempotencyKey)
        )
      )
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    throw dbError('findPromptHistoryByIdempotencyKey', error);
  }
}

export async function listPromptHistoryForOwner(
  workspaceId: number,
  userId: number,
  retentionDays?: number
) {
  try {
    if (retentionDays !== undefined) {
      await scrubExpiredPromptContent(workspaceId, retentionDays);
    }
    const rows = await db
      .select()
      .from(promptStudioHistory)
      .where(
        and(
          eq(promptStudioHistory.workspaceId, workspaceId),
          eq(promptStudioHistory.userId, userId)
        )
      )
      .orderBy(desc(promptStudioHistory.createdAt))
      .limit(40);
    return rows.map((r) => ({
      id: r.id,
      refinementMode: r.refinementMode as 'managed' | 'byok' | 'ollama' | 'manual',
      billingSource: r.billingSource as 'free_tier_groq' | 'local_ollama' | 'user_byok' | 'none',
      targetMode: r.targetMode as 'verified_model' | 'profile',
      refinementProvider: r.refinementProvider as ProviderKey | 'groq' | 'ollama',
      refinementModel: r.refinementModel,
      targetProvider: r.targetProvider as ProviderKey | 'generic',
      targetModel: r.targetModel,
      actionType: r.actionType,
      style: r.style,
      originalPrompt: r.originalPrompt,
      improvedPrompt: r.improvedPrompt,
      promptStored: r.promptStored,
      promptPreview: r.promptPreview,
      explanation: r.explanation,
      keyChanges: safeParseStringArray(r.keyChangesJson),
      targetedAspects: safeParseStringArray(r.targetedAspectsJson),
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      estimatedCostInr: r.estimatedCostInr,
      aiConsentUsed: r.aiConsentUsed,
      linkedAssessmentId: r.linkedAssessmentId,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  } catch (error) {
    throw dbError('listPromptHistoryForOwner', error);
  }
}

function safeParseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function deletePromptHistoryByIdForOwner(
  workspaceId: number,
  userId: number,
  id: number
): Promise<boolean> {
  try {
    const deleted = await db
      .delete(promptStudioHistory)
      .where(
        and(
          eq(promptStudioHistory.id, id),
          eq(promptStudioHistory.workspaceId, workspaceId),
          eq(promptStudioHistory.userId, userId)
        )
      )
      .returning({ id: promptStudioHistory.id });
    return deleted.length > 0;
  } catch (error) {
    throw dbError('deletePromptHistoryByIdForOwner', error);
  }
}

export async function updatePromptHistoryByIdForOwner(params: {
  workspaceId: number;
  userId: number;
  id: number;
  improvedPrompt?: string;
  linkedAssessmentId?: number | null;
}) {
  try {
    const existingRows = await db
      .select()
      .from(promptStudioHistory)
      .where(
        and(
          eq(promptStudioHistory.id, params.id),
          eq(promptStudioHistory.workspaceId, params.workspaceId),
          eq(promptStudioHistory.userId, params.userId)
        )
      )
      .limit(1);
    const existing = existingRows[0];
    if (!existing) return null;

    const patch: Partial<typeof promptStudioHistory.$inferInsert> = { updatedAt: new Date() };
    if (params.improvedPrompt !== undefined && existing.promptStored) {
      patch.improvedPrompt = params.improvedPrompt;
    }
    if (params.linkedAssessmentId !== undefined) {
      patch.linkedAssessmentId = params.linkedAssessmentId;
    }

    const [updated] = await db
      .update(promptStudioHistory)
      .set(patch)
      .where(
        and(
          eq(promptStudioHistory.id, params.id),
          eq(promptStudioHistory.workspaceId, params.workspaceId),
          eq(promptStudioHistory.userId, params.userId)
        )
      )
      .returning();
    return updated ?? null;
  } catch (error) {
    throw dbError('updatePromptHistoryByIdForOwner', error);
  }
}

// =========================================================================
// ZERO-BUDGET MANAGED AI USAGE METERING (ATOMIC RESERVATION & RECONCILIATION)
// - Individual monthly limit strictly keyed by (user_id, period_key)
// - Shared org-level daily cap strictly keyed by day_key (UTC)
// =========================================================================

export async function getManagedAiUsageSnapshot(params: {
  userId: number;
  periodKey: string;
  dayKey: string;
}) {
  try {
    const [monthlyRows, dailyRows] = await Promise.all([
      db
        .select()
        .from(managedAiMonthlyUsage)
        .where(
          and(
            eq(managedAiMonthlyUsage.userId, params.userId),
            eq(managedAiMonthlyUsage.periodKey, params.periodKey)
          )
        )
        .limit(1),
      db
        .select()
        .from(managedAiDailyUsage)
        .where(eq(managedAiDailyUsage.dayKey, params.dayKey))
        .limit(1),
    ]);

    const m = monthlyRows[0];
    const d = dailyRows[0];

    return {
      monthly: {
        periodKey: params.periodKey,
        refinementsUsed: m?.refinementsUsed ?? 0,
        refinementsReserved: m?.refinementsReserved ?? 0,
        inputTokensTotal: m?.inputTokensTotal ?? 0,
        outputTokensTotal: m?.outputTokensTotal ?? 0,
      },
      daily: {
        dayKey: params.dayKey,
        provider: d?.provider ?? 'groq',
        model: d?.model ?? '',
        requestsUsed: d?.requestsUsed ?? 0,
        requestsReserved: d?.requestsReserved ?? 0,
        inputTokensTotal: d?.inputTokensTotal ?? 0,
        outputTokensTotal: d?.outputTokensTotal ?? 0,
        rateLimitHits: d?.rateLimitHits ?? 0,
        providerLimitRequests: d?.providerLimitRequests ?? null,
        providerRemainingRequests: d?.providerRemainingRequests ?? null,
        providerLimitTokens: d?.providerLimitTokens ?? null,
        providerRemainingTokens: d?.providerRemainingTokens ?? null,
        providerResetRequests: d?.providerResetRequests ?? '',
        providerResetTokens: d?.providerResetTokens ?? '',
        rateLimitedUntil: d?.rateLimitedUntil ? d.rateLimitedUntil.toISOString() : null,
      },
    };
  } catch (error) {
    throw dbError('getManagedAiUsageSnapshot', error);
  }
}

export async function reserveManagedAiSlot(params: {
  userId: number;
  periodKey: string;
  dayKey: string;
  provider: string;
  model: string;
  devMonthlyLimit: number;
  globalDailyRequestCap: number;
  now?: Date;
}): Promise<
  | { ok: true; dailyUsedAfterReserve: number; monthlyUsedAfterReserve: number }
  | {
      ok: false;
      reason: 'provider_rate_limited' | 'daily_cap_reached' | 'monthly_quota_reached';
      retryAfterSeconds?: number;
    }
> {
  const now = params.now ?? new Date();
  try {
    return await db.transaction(async (tx) => {
      // Ensure rows exist atomically in canonical global lock order:
      // 1) User period row (managed_ai_monthly_usage)
      // 2) Shared daily row (managed_ai_daily_usage)
      await tx
        .insert(managedAiMonthlyUsage)
        .values({ userId: params.userId, periodKey: params.periodKey })
        .onConflictDoNothing({
          target: [managedAiMonthlyUsage.userId, managedAiMonthlyUsage.periodKey],
        });

      await tx
        .insert(managedAiDailyUsage)
        .values({ dayKey: params.dayKey, provider: params.provider, model: params.model })
        .onConflictDoNothing({ target: managedAiDailyUsage.dayKey });

      // Canonical global lock order (Stage 2A.7H):
      // 1) User period row (managed_ai_monthly_usage)
      // 2) Shared daily row (managed_ai_daily_usage)
      // Eliminates AB-BA deadlocks with settlement and stale-hold recovery.
      const [monthly] = await tx
        .select()
        .from(managedAiMonthlyUsage)
        .where(
          and(
            eq(managedAiMonthlyUsage.userId, params.userId),
            eq(managedAiMonthlyUsage.periodKey, params.periodKey)
          )
        )
        .for('update');

      if (monthly.refinementsUsed + monthly.refinementsReserved >= params.devMonthlyLimit) {
        return { ok: false as const, reason: 'monthly_quota_reached' as const };
      }

      const [daily] = await tx
        .select()
        .from(managedAiDailyUsage)
        .where(eq(managedAiDailyUsage.dayKey, params.dayKey))
        .for('update');

      if (daily.rateLimitedUntil && daily.rateLimitedUntil.getTime() > now.getTime()) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((daily.rateLimitedUntil.getTime() - now.getTime()) / 1000)
        );
        return { ok: false as const, reason: 'provider_rate_limited' as const, retryAfterSeconds };
      }

      if (daily.requestsUsed + daily.requestsReserved >= params.globalDailyRequestCap) {
        return { ok: false as const, reason: 'daily_cap_reached' as const };
      }

      await tx
        .update(managedAiMonthlyUsage)
        .set({
          refinementsReserved: sql`${managedAiMonthlyUsage.refinementsReserved} + 1`,
          updatedAt: now,
        })
        .where(eq(managedAiMonthlyUsage.id, monthly.id));

      await tx
        .update(managedAiDailyUsage)
        .set({
          requestsReserved: sql`${managedAiDailyUsage.requestsReserved} + 1`,
          provider: params.provider,
          model: params.model,
          updatedAt: now,
        })
        .where(eq(managedAiDailyUsage.id, daily.id));

      return {
        ok: true as const,
        dailyUsedAfterReserve: daily.requestsUsed + daily.requestsReserved + 1,
        monthlyUsedAfterReserve: monthly.refinementsUsed + monthly.refinementsReserved + 1,
      };
    });
  } catch (error) {
    throw dbError('reserveManagedAiSlot', error);
  }
}

export async function commitManagedAiSlot(params: {
  userId: number;
  periodKey: string;
  dayKey: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  rateLimit?: GroqRateLimitSnapshot;
}): Promise<void> {
  const now = new Date();
  const rl = params.rateLimit;
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(managedAiMonthlyUsage)
        .set({
          refinementsReserved: sql`GREATEST(0, ${managedAiMonthlyUsage.refinementsReserved} - 1)`,
          refinementsUsed: sql`${managedAiMonthlyUsage.refinementsUsed} + 1`,
          inputTokensTotal: sql`${managedAiMonthlyUsage.inputTokensTotal} + ${Math.max(0, params.inputTokens)}`,
          outputTokensTotal: sql`${managedAiMonthlyUsage.outputTokensTotal} + ${Math.max(0, params.outputTokens)}`,
          updatedAt: now,
        })
        .where(
          and(
            eq(managedAiMonthlyUsage.userId, params.userId),
            eq(managedAiMonthlyUsage.periodKey, params.periodKey)
          )
        );

      const dailyPatch: Record<string, unknown> = {
        requestsReserved: sql`GREATEST(0, ${managedAiDailyUsage.requestsReserved} - 1)`,
        requestsUsed: sql`${managedAiDailyUsage.requestsUsed} + 1`,
        inputTokensTotal: sql`${managedAiDailyUsage.inputTokensTotal} + ${Math.max(0, params.inputTokens)}`,
        outputTokensTotal: sql`${managedAiDailyUsage.outputTokensTotal} + ${Math.max(0, params.outputTokens)}`,
        updatedAt: now,
      };

      // Only attach provider-specific rate-limit headers for Groq so stale Groq
      // headers on the shared day_key row are never misattributed to Cloudflare.
      if (params.provider === 'groq') {
        dailyPatch.provider = params.provider;
        dailyPatch.model = params.model;
        if (rl) {
          if (rl.limitRequests !== null) dailyPatch.providerLimitRequests = rl.limitRequests;
          if (rl.remainingRequests !== null) dailyPatch.providerRemainingRequests = rl.remainingRequests;
          if (rl.limitTokens !== null) dailyPatch.providerLimitTokens = rl.limitTokens;
          if (rl.remainingTokens !== null) dailyPatch.providerRemainingTokens = rl.remainingTokens;
          if (rl.resetRequests) dailyPatch.providerResetRequests = rl.resetRequests;
          if (rl.resetTokens) dailyPatch.providerResetTokens = rl.resetTokens;
        }
      }

      await tx
        .update(managedAiDailyUsage)
        .set(dailyPatch)
        .where(eq(managedAiDailyUsage.dayKey, params.dayKey));
    });
  } catch (error) {
    throw dbError('commitManagedAiSlot', error);
  }
}

export async function releaseManagedAiSlot(params: {
  userId: number;
  periodKey: string;
  dayKey: string;
  rateLimited?: boolean;
  rateLimit?: GroqRateLimitSnapshot;
}): Promise<void> {
  const now = new Date();
  const rl = params.rateLimit;
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(managedAiMonthlyUsage)
        .set({
          refinementsReserved: sql`GREATEST(0, ${managedAiMonthlyUsage.refinementsReserved} - 1)`,
          updatedAt: now,
        })
        .where(
          and(
            eq(managedAiMonthlyUsage.userId, params.userId),
            eq(managedAiMonthlyUsage.periodKey, params.periodKey)
          )
        );

      const dailyPatch: Record<string, unknown> = {
        requestsReserved: sql`GREATEST(0, ${managedAiDailyUsage.requestsReserved} - 1)`,
        updatedAt: now,
      };
      if (params.rateLimited) {
        dailyPatch.rateLimitHits = sql`${managedAiDailyUsage.rateLimitHits} + 1`;
        const waitSec = rl?.retryAfterSeconds ? Math.min(3600, Math.max(5, rl.retryAfterSeconds)) : 60;
        dailyPatch.rateLimitedUntil = new Date(now.getTime() + waitSec * 1000);
      }
      if (rl) {
        if (rl.limitRequests !== null) dailyPatch.providerLimitRequests = rl.limitRequests;
        if (rl.remainingRequests !== null) dailyPatch.providerRemainingRequests = rl.remainingRequests;
        if (rl.limitTokens !== null) dailyPatch.providerLimitTokens = rl.limitTokens;
        if (rl.remainingTokens !== null) dailyPatch.providerRemainingTokens = rl.remainingTokens;
        if (rl.resetRequests) dailyPatch.providerResetRequests = rl.resetRequests;
        if (rl.resetTokens) dailyPatch.providerResetTokens = rl.resetTokens;
      }

      await tx
        .update(managedAiDailyUsage)
        .set(dailyPatch)
        .where(eq(managedAiDailyUsage.dayKey, params.dayKey));
    });
  } catch (error) {
    throw dbError('releaseManagedAiSlot', error);
  }
}

export async function recordGroqRateLimitSnapshot(params: {
  dayKey: string;
  model?: string;
  rateLimited?: boolean;
  rateLimit: GroqRateLimitSnapshot;
}): Promise<void> {
  const now = new Date();
  const rl = params.rateLimit;
  try {
    await db
      .insert(managedAiDailyUsage)
      .values({ dayKey: params.dayKey, provider: 'groq', model: params.model ?? '' })
      .onConflictDoNothing({ target: managedAiDailyUsage.dayKey });

    const patch: Record<string, unknown> = { updatedAt: now };
    if (params.model) patch.model = params.model;
    if (params.rateLimited) {
      patch.rateLimitHits = sql`${managedAiDailyUsage.rateLimitHits} + 1`;
      const waitSec = rl.retryAfterSeconds ? Math.min(3600, Math.max(5, rl.retryAfterSeconds)) : 60;
      patch.rateLimitedUntil = new Date(now.getTime() + waitSec * 1000);
    }
    if (rl.limitRequests !== null) patch.providerLimitRequests = rl.limitRequests;
    if (rl.remainingRequests !== null) patch.providerRemainingRequests = rl.remainingRequests;
    if (rl.limitTokens !== null) patch.providerLimitTokens = rl.limitTokens;
    if (rl.remainingTokens !== null) patch.providerRemainingTokens = rl.remainingTokens;
    if (rl.resetRequests) patch.providerResetRequests = rl.resetRequests;
    if (rl.resetTokens) patch.providerResetTokens = rl.resetTokens;

    await db
      .update(managedAiDailyUsage)
      .set(patch)
      .where(eq(managedAiDailyUsage.dayKey, params.dayKey));
  } catch (error) {
    throw dbError('recordGroqRateLimitSnapshot', error);
  }
}



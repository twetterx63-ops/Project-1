// Selective, versioned loader for Project 1's Internal Intelligence Knowledge Base.
// Zero React, Node, Express, Firebase, PostgreSQL, or API key dependencies.
// Browser- and Chrome-extension-compatible.
//
// Active in Stage 2A.2: wired into local intent analysis, local refinement,
// and selective backend AI refinement instructions.

import type { TargetAiProfileId } from '../shared/intelligence/types';
import { CONTEXT_INTELLIGENCE_KNOWLEDGE } from './context/rules';
import { CORE_INTELLIGENCE_KNOWLEDGE } from './core/principles';
import { EFFICIENCY_INTELLIGENCE_KNOWLEDGE } from './efficiency/rules';
import { EVALUATION_INTELLIGENCE_KNOWLEDGE } from './evaluation/criteria';
import { EVALUATION_EXAMPLES } from './examples';
import { MODEL_KNOWLEDGE_PROFILES } from './models/profiles';
import { KNOWLEDGE_BOUNDARY_POLICIES } from './policies/boundaries';
import { TASK_PROFILES } from './tasks/profiles';
import type {
  ExampleLanguageId,
  IntelligenceKnowledgeBase,
  KnowledgeBaseSummary,
  KnowledgeSelectionQuery,
  KnowledgeValidationReport,
  ModelKnowledgeProfileId,
  SelectedKnowledgeSlice,
  TaskCategoryId,
} from './schemas';
import { validateKnowledgeBase } from './validation';

export const KNOWLEDGE_BASE_VERSION = '2a.1.0';
export const KNOWLEDGE_SCHEMA_VERSION = '1.0.0';

export const DEFAULT_INTELLIGENCE_KNOWLEDGE_BASE: IntelligenceKnowledgeBase = {
  metadata: {
    knowledgeBaseVersion: KNOWLEDGE_BASE_VERSION,
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    lastUpdatedIso: '2026-12-24',
    status: 'active',
    scope: 'Version-controlled internal prompt, task, model, context, efficiency, policy, and evaluation knowledge maintained by Project 1 developers.',
    isUserDocumentLibrary: false,
    usesVectorDbOrEmbeddings: false,
    requiresApiKey: false,
    browserCompatible: true,
  },
  core: CORE_INTELLIGENCE_KNOWLEDGE,
  tasks: TASK_PROFILES,
  models: MODEL_KNOWLEDGE_PROFILES,
  context: CONTEXT_INTELLIGENCE_KNOWLEDGE,
  efficiency: EFFICIENCY_INTELLIGENCE_KNOWLEDGE,
  evaluation: EVALUATION_INTELLIGENCE_KNOWLEDGE,
  policies: KNOWLEDGE_BOUNDARY_POLICIES,
  examples: EVALUATION_EXAMPLES,
};

export interface ValidatedKnowledgeLoader {
  readonly report: KnowledgeValidationReport;
  readonly isValid: boolean;
  getSummary: () => KnowledgeBaseSummary | null;
  selectKnowledge: (query?: KnowledgeSelectionQuery) => SelectedKnowledgeSlice | null;
  getTaskProfile: (id: TaskCategoryId) => SelectedKnowledgeSlice['tasks'][number] | null;
  getModelProfile: (targetProfileId?: TargetAiProfileId) => SelectedKnowledgeSlice['modelProfile'] | null;
  getEvaluationExamples: (filter?: {
    taskCategory?: TaskCategoryId;
    language?: ExampleLanguageId;
    tag?: string;
  }) => IntelligenceKnowledgeBase['examples'];
}

function resolveModelProfileId(targetProfileId?: TargetAiProfileId): ModelKnowledgeProfileId {
  if (
    targetProfileId === 'openai' ||
    targetProfileId === 'anthropic' ||
    targetProfileId === 'gemini' ||
    targetProfileId === 'grok'
  ) {
    return targetProfileId;
  }
  return 'generic';
}

/**
 * Creates a validated, fail-safe knowledge loader.
 * If validation fails, selector methods return null/empty arrays safely rather than
 * serving corrupt, incomplete, or secret-bearing knowledge entries.
 */
export function createValidatedKnowledgeLoader(
  candidate: unknown = DEFAULT_INTELLIGENCE_KNOWLEDGE_BASE
): ValidatedKnowledgeLoader {
  const report = validateKnowledgeBase(candidate);
  const validKb = report.valid ? (candidate as IntelligenceKnowledgeBase) : null;

  const getSummary = (): KnowledgeBaseSummary | null => {
    if (!validKb) return null;
    const breakdown: Record<ExampleLanguageId, number> = {
      en: 0,
      ta: 0,
      mixed_ta_en: 0,
    };
    for (const ex of validKb.examples) {
      breakdown[ex.language] += 1;
    }
    return {
      metadata: validKb.metadata,
      valid: report.valid,
      counts: report.counts,
      exampleLanguageBreakdown: breakdown,
      taskCategoryIds: validKb.tasks.map((t) => t.id),
      modelProfileIds: validKb.models.map((m) => m.id),
    };
  };

  const getModelProfile = (targetProfileId?: TargetAiProfileId) => {
    if (!validKb) return null;
    const modelId = resolveModelProfileId(targetProfileId);
    return (
      validKb.models.find((m) => m.id === modelId) ??
      validKb.models.find((m) => m.id === 'generic') ??
      null
    );
  };

  const getTaskProfile = (id: TaskCategoryId) => {
    if (!validKb) return null;
    return validKb.tasks.find((t) => t.id === id) ?? null;
  };

  const selectKnowledge = (query: KnowledgeSelectionQuery = {}): SelectedKnowledgeSlice | null => {
    if (!validKb) return null;

    const requestedTasks = Array.from(new Set(query.taskCategories ?? []));
    const resolvedModelId = resolveModelProfileId(query.targetProfileId);
    const modelProfile = getModelProfile(query.targetProfileId);
    if (!modelProfile) return null;

    const limit =
      typeof query.maxGuidelinesPerSection === 'number' && query.maxGuidelinesPerSection > 0
        ? Math.floor(query.maxGuidelinesPerSection)
        : undefined;
    const cap = <T>(arr: T[]): T[] => (limit ? arr.slice(0, limit) : arr);

    // Retrieve ONLY matching task profiles — never dump all 13 profiles into a single request
    const selectedTasks =
      requestedTasks.length > 0
        ? validKb.tasks.filter((t) => requestedTasks.includes(t.id))
        : [];

    // Collect only criteria referenced by selected tasks (or all when explicitly requested with no task filter)
    const relevantCriteriaIds = new Set(
      selectedTasks.flatMap((t) => t.qualityCriteriaIds)
    );
    const evaluationCriteria = query.includeEvaluationCriteria === false
      ? []
      : cap(
          selectedTasks.length > 0
            ? validKb.evaluation.criteria.filter((c) => relevantCriteriaIds.has(c.id))
            : validKb.evaluation.criteria
        );

    const language = query.language;
    const multilingualRules = language
      ? validKb.core.multilingualRules.filter((r) => r.supportedLanguages.includes(language))
      : validKb.core.multilingualRules;

    return {
      knowledgeBaseVersion: validKb.metadata.knowledgeBaseVersion,
      schemaVersion: validKb.metadata.schemaVersion,
      selectionSummary: {
        requestedTasks,
        resolvedModelProfile: resolvedModelId,
        language: language ?? 'unspecified',
        isSelective: true,
      },
      corePrinciples:
        query.includeCorePrinciples === false ? [] : cap(validKb.core.principles),
      refinementDepths:
        query.includeCorePrinciples === false ? [] : validKb.core.refinementDepths,
      multilingualRules,
      tasks: selectedTasks,
      modelProfile,
      contextRules:
        query.includeContextRules === false ? [] : cap(validKb.context.classifications),
      contextPolicies:
        query.includeContextRules === false ? [] : cap(validKb.context.specialPolicies),
      efficiencyRules:
        query.includeEfficiencyRules === false ? [] : cap(validKb.efficiency.rules),
      evaluationCriteria,
      boundaryPolicies:
        query.includeBoundaryPolicies === false ? [] : cap(validKb.policies),
    };
  };

  const getEvaluationExamples = (filter?: {
    taskCategory?: TaskCategoryId;
    language?: ExampleLanguageId;
    tag?: string;
  }) => {
    if (!validKb) return [];
    return validKb.examples.filter((ex) => {
      if (filter?.taskCategory && !ex.expectedTaskCategories.includes(filter.taskCategory)) {
        return false;
      }
      if (filter?.language && ex.language !== filter.language) {
        return false;
      }
      if (filter?.tag && !ex.tags.includes(filter.tag)) {
        return false;
      }
      return true;
    });
  };

  return {
    report,
    isValid: report.valid,
    getSummary,
    selectKnowledge,
    getTaskProfile,
    getModelProfile,
    getEvaluationExamples,
  };
}

/**
 * Default singleton validated loader for the version-controlled Stage 2A.1 knowledge base.
 * Safe to import from browser apps, Node backends, and future browser extensions.
 */
export const defaultKnowledgeLoader = createValidatedKnowledgeLoader();

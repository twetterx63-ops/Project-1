// Zero-dependency runtime validator for Project 1's Internal Intelligence Knowledge Base.
// Ensures invalid, incomplete, secret-bearing, or fabricated knowledge entries fail safely.

import type {
  ContextClassificationId,
  EvaluationCriterionId,
  ExampleLanguageId,
  IntelligenceKnowledgeBase,
  KnowledgeBaseStatus,
  KnowledgeFactValue,
  KnowledgeValidationIssue,
  KnowledgeValidationReport,
  ModelKnowledgeProfileId,
  RefinementDepthId,
  TaskCategoryId,
} from './schemas';

const VALID_DEPTHS = new Set<RefinementDepthId>([
  'no_change',
  'light',
  'balanced',
  'detailed',
  'clarification_needed',
]);

const VALID_TASK_IDS = new Set<TaskCategoryId>([
  'general_informational',
  'learning_education',
  'coding_debugging',
  'research_fact_verification',
  'writing_content_creation',
  'translation',
  'summarisation',
  'data_analysis',
  'business_strategy',
  'planning',
  'creative_work',
  'comparison_decision_support',
  'spiritual_philosophical_cultural',
]);

const VALID_MODEL_IDS = new Set<ModelKnowledgeProfileId>([
  'generic',
  'openai',
  'anthropic',
  'gemini',
  'grok',
]);

const VALID_CONTEXT_IDS = new Set<ContextClassificationId>([
  'required_missing',
  'helpful_optional',
  'already_provided',
  'irrelevant',
  'must_not_invent',
]);

const VALID_CRITERIA_IDS = new Set<EvaluationCriterionId>([
  'intent_preservation',
  'constraint_preservation',
  'relevance',
  'clarity',
  'scope_control',
  'non_fabrication',
  'language_preservation',
  'ready_to_use',
  'proportionate_expansion',
]);

const VALID_LANGUAGES = new Set<ExampleLanguageId>(['en', 'ta', 'mixed_ta_en']);
const VALID_STATUSES = new Set<KnowledgeBaseStatus>(['foundation_unwired', 'active']);

// Reject real-looking credentials/secrets in developer-maintained browser-bundled knowledge.
// Note: synthetic placeholder examples in evaluation prompts use clearly fake tokens or are excluded below.
const SECRET_LEAK_PATTERNS: { label: string; pattern: RegExp }[] = [
  { label: 'Groq-like key', pattern: /\bgsk_[A-Za-z0-9]{20,}\b/ },
  { label: 'OpenAI-like live key', pattern: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/ },
  { label: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: 'GitHub PAT', pattern: /\bghp_[A-Za-z0-9]{25,}\b/ },
  { label: 'Private key block', pattern: /BEGIN\s+(?:RSA\s+)?PRIVATE\s+KEY/ },
];

const ISO_DATE_RX = /^\d{4}-\d{2}-\d{2}$/;

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function isStringArray(val: unknown, minLen = 0): val is string[] {
  return (
    Array.isArray(val) &&
    val.length >= minLen &&
    val.every((item) => typeof item === 'string' && item.trim().length > 0)
  );
}

function validateHttpsUrl(url: unknown): boolean {
  if (!isNonEmptyString(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function validateFactValue<T>(
  fact: unknown,
  path: string,
  checkValue: (v: unknown) => v is T,
  errors: KnowledgeValidationIssue[]
): void {
  if (!fact || typeof fact !== 'object') {
    errors.push({ path, message: 'Fact value must be an object with status "verified" or "unknown".', severity: 'error' });
    return;
  }
  const f = fact as Partial<KnowledgeFactValue<T>> & { status?: string; value?: unknown; sourceUrl?: unknown; verifiedAt?: unknown; reason?: unknown };
  if (f.status === 'unknown') {
    if (!isNonEmptyString(f.reason)) {
      errors.push({ path: `${path}.reason`, message: 'Unknown fact must explain why it is unknown.', severity: 'error' });
    }
    return;
  }
  if (f.status === 'verified') {
    if (!checkValue(f.value)) {
      errors.push({ path: `${path}.value`, message: 'Verified fact has an invalid value type.', severity: 'error' });
    }
    if (!validateHttpsUrl(f.sourceUrl)) {
      errors.push({ path: `${path}.sourceUrl`, message: 'Verified fact must include a valid https:// sourceUrl.', severity: 'error' });
    }
    if (!isNonEmptyString(f.verifiedAt) || !ISO_DATE_RX.test(f.verifiedAt)) {
      errors.push({ path: `${path}.verifiedAt`, message: 'Verified fact must include verifiedAt in YYYY-MM-DD format.', severity: 'error' });
    }
    return;
  }
  errors.push({ path: `${path}.status`, message: 'Fact status must be "verified" or "unknown".', severity: 'error' });
}

function checkForSecretLeaks(
  obj: unknown,
  path: string,
  errors: KnowledgeValidationIssue[]
): void {
  if (typeof obj === 'string') {
    for (const rule of SECRET_LEAK_PATTERNS) {
      if (rule.pattern.test(obj)) {
        errors.push({
          path,
          message: `Potential credential/secret pattern detected (${rule.label}). Browser-bundled knowledge must not contain secrets.`,
          severity: 'error',
        });
      }
    }
    return;
  }
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => checkForSecretLeaks(item, `${path}[${idx}]`, errors));
    return;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      checkForSecretLeaks(v, `${path}.${k}`, errors);
    }
  }
}

export function validateKnowledgeBase(input: unknown): KnowledgeValidationReport {
  const errors: KnowledgeValidationIssue[] = [];
  const warnings: KnowledgeValidationIssue[] = [];
  const emptyCounts = {
    corePrinciples: 0,
    refinementDepths: 0,
    taskProfiles: 0,
    modelProfiles: 0,
    contextClassifications: 0,
    efficiencyRules: 0,
    evaluationCriteria: 0,
    boundaryPolicies: 0,
    evaluationExamples: 0,
  };

  if (!input || typeof input !== 'object') {
    errors.push({ path: 'root', message: 'Knowledge base must be a non-null object.', severity: 'error' });
    return { valid: false, version: 'invalid', errors, warnings, counts: emptyCounts };
  }

  const kb = input as Partial<IntelligenceKnowledgeBase>;
  const version = isNonEmptyString(kb.metadata?.knowledgeBaseVersion)
    ? kb.metadata.knowledgeBaseVersion
    : 'unknown';

  // Metadata
  if (!kb.metadata) {
    errors.push({ path: 'metadata', message: 'Missing metadata section.', severity: 'error' });
  } else {
    if (!isNonEmptyString(kb.metadata.knowledgeBaseVersion)) {
      errors.push({ path: 'metadata.knowledgeBaseVersion', message: 'Version string is required.', severity: 'error' });
    }
    if (!isNonEmptyString(kb.metadata.schemaVersion)) {
      errors.push({ path: 'metadata.schemaVersion', message: 'Schema version is required.', severity: 'error' });
    }
    if (!isNonEmptyString(kb.metadata.lastUpdatedIso) || !ISO_DATE_RX.test(kb.metadata.lastUpdatedIso)) {
      errors.push({ path: 'metadata.lastUpdatedIso', message: 'lastUpdatedIso must be YYYY-MM-DD.', severity: 'error' });
    }
    if (!kb.metadata.status || !VALID_STATUSES.has(kb.metadata.status)) {
      errors.push({ path: 'metadata.status', message: 'Invalid knowledge base status.', severity: 'error' });
    }
    if (kb.metadata.isUserDocumentLibrary !== false) {
      errors.push({ path: 'metadata.isUserDocumentLibrary', message: 'Internal knowledge base must keep isUserDocumentLibrary: false.', severity: 'error' });
    }
    if (kb.metadata.usesVectorDbOrEmbeddings !== false) {
      errors.push({ path: 'metadata.usesVectorDbOrEmbeddings', message: 'Stage 2A.1 must keep usesVectorDbOrEmbeddings: false.', severity: 'error' });
    }
    if (kb.metadata.requiresApiKey !== false) {
      errors.push({ path: 'metadata.requiresApiKey', message: 'Local knowledge must keep requiresApiKey: false.', severity: 'error' });
    }
    if (kb.metadata.browserCompatible !== true) {
      errors.push({ path: 'metadata.browserCompatible', message: 'Shared knowledge must declare browserCompatible: true.', severity: 'error' });
    }
  }

  // Core
  if (!kb.core || !Array.isArray(kb.core.principles) || !Array.isArray(kb.core.refinementDepths)) {
    errors.push({ path: 'core', message: 'Core principles and refinementDepths arrays are required.', severity: 'error' });
  } else {
    const principleIds = new Set<string>();
    kb.core.principles.forEach((p, idx) => {
      const path = `core.principles[${idx}]`;
      if (!isNonEmptyString(p.id) || principleIds.has(p.id)) {
        errors.push({ path: `${path}.id`, message: 'Duplicate or empty core principle id.', severity: 'error' });
      }
      principleIds.add(p.id);
      if (!isNonEmptyString(p.title) || !isNonEmptyString(p.directive) || !isNonEmptyString(p.rationale)) {
        errors.push({ path, message: 'Core principle requires title, directive, and rationale.', severity: 'error' });
      }
      if (!isStringArray(p.avoidBehaviours, 1)) {
        errors.push({ path: `${path}.avoidBehaviours`, message: 'Core principle needs at least one avoidBehaviour.', severity: 'error' });
      }
    });

    const depthIds = new Set<RefinementDepthId>();
    kb.core.refinementDepths.forEach((d, idx) => {
      const path = `core.refinementDepths[${idx}]`;
      if (!VALID_DEPTHS.has(d.id) || depthIds.has(d.id)) {
        errors.push({ path: `${path}.id`, message: `Invalid or duplicate refinement depth "${String(d.id)}".`, severity: 'error' });
      }
      depthIds.add(d.id);
      if (!isNonEmptyString(d.label) || !isNonEmptyString(d.whenToUse) || !isNonEmptyString(d.expectedAction)) {
        errors.push({ path, message: 'Refinement depth requires label, whenToUse, and expectedAction.', severity: 'error' });
      }
    });
    for (const reqDepth of VALID_DEPTHS) {
      if (!depthIds.has(reqDepth)) {
        errors.push({ path: 'core.refinementDepths', message: `Missing required refinement depth "${reqDepth}".`, severity: 'error' });
      }
    }

    if (!Array.isArray(kb.core.multilingualRules) || kb.core.multilingualRules.length === 0) {
      errors.push({ path: 'core.multilingualRules', message: 'At least one multilingual rule is required.', severity: 'error' });
    }
  }

  // Tasks
  const seenTasks = new Set<TaskCategoryId>();
  if (!Array.isArray(kb.tasks) || kb.tasks.length === 0) {
    errors.push({ path: 'tasks', message: 'Tasks array must be non-empty.', severity: 'error' });
  } else {
    kb.tasks.forEach((t, idx) => {
      const path = `tasks[${idx}]`;
      if (!VALID_TASK_IDS.has(t.id) || seenTasks.has(t.id)) {
        errors.push({ path: `${path}.id`, message: `Invalid or duplicate task id "${String(t.id)}".`, severity: 'error' });
      }
      seenTasks.add(t.id);
      if (!isNonEmptyString(t.name) || !isNonEmptyString(t.description)) {
        errors.push({ path, message: 'Task profile requires name and description.', severity: 'error' });
      }
      if (!t.identificationSignals || !isStringArray(t.identificationSignals.en, 1)) {
        errors.push({ path: `${path}.identificationSignals.en`, message: 'Task requires English identification signals.', severity: 'error' });
      }
      if (!t.identificationSignals || !Array.isArray(t.identificationSignals.ta)) {
        errors.push({ path: `${path}.identificationSignals.ta`, message: 'Task must define Tamil signals array.', severity: 'error' });
      }
      if (!VALID_DEPTHS.has(t.defaultRefinementDepth)) {
        errors.push({ path: `${path}.defaultRefinementDepth`, message: 'Invalid defaultRefinementDepth.', severity: 'error' });
      }
      if (!Array.isArray(t.allowedRefinementDepths) || !t.allowedRefinementDepths.includes(t.defaultRefinementDepth)) {
        errors.push({ path: `${path}.allowedRefinementDepths`, message: 'allowedRefinementDepths must include defaultRefinementDepth.', severity: 'error' });
      }
      if (!isStringArray(t.unnecessaryAdditionsToAvoid, 1)) {
        errors.push({ path: `${path}.unnecessaryAdditionsToAvoid`, message: 'Task must list unnecessaryAdditionsToAvoid.', severity: 'error' });
      }
      if (!Array.isArray(t.qualityCriteriaIds) || t.qualityCriteriaIds.length === 0 || !t.qualityCriteriaIds.every((c) => VALID_CRITERIA_IDS.has(c))) {
        errors.push({ path: `${path}.qualityCriteriaIds`, message: 'Task requires valid qualityCriteriaIds.', severity: 'error' });
      }
    });
    for (const requiredTask of VALID_TASK_IDS) {
      if (!seenTasks.has(requiredTask)) {
        errors.push({ path: 'tasks', message: `Missing required task profile "${requiredTask}".`, severity: 'error' });
      }
    }
  }

  // Models
  const seenModels = new Set<ModelKnowledgeProfileId>();
  if (!Array.isArray(kb.models) || kb.models.length === 0) {
    errors.push({ path: 'models', message: 'Models array must be non-empty.', severity: 'error' });
  } else {
    kb.models.forEach((m, idx) => {
      const path = `models[${idx}]`;
      if (!VALID_MODEL_IDS.has(m.id) || seenModels.has(m.id)) {
        errors.push({ path: `${path}.id`, message: `Invalid or duplicate model profile id "${String(m.id)}".`, severity: 'error' });
      }
      seenModels.add(m.id);
      if (!isNonEmptyString(m.provider) || !isNonEmptyString(m.displayName)) {
        errors.push({ path, message: 'Model profile requires provider and displayName.', severity: 'error' });
      }
      if (!isNonEmptyString(m.verificationDate) || !ISO_DATE_RX.test(m.verificationDate)) {
        errors.push({ path: `${path}.verificationDate`, message: 'verificationDate must be YYYY-MM-DD.', severity: 'error' });
      }
      if (!isStringArray(m.promptingGuidance, 1)) {
        errors.push({ path: `${path}.promptingGuidance`, message: 'Model profile needs promptingGuidance.', severity: 'error' });
      }
      validateFactValue(
        m.supportedInputTypes,
        `${path}.supportedInputTypes`,
        (v): v is string[] => isStringArray(v, 1),
        errors
      );
      if (!Array.isArray(m.officialSources)) {
        errors.push({ path: `${path}.officialSources`, message: 'officialSources must be an array.', severity: 'error' });
      } else {
        m.officialSources.forEach((src, sIdx) => {
          if (!isNonEmptyString(src.label) || !validateHttpsUrl(src.url)) {
            errors.push({ path: `${path}.officialSources[${sIdx}]`, message: 'Official source requires label and https:// url.', severity: 'error' });
          }
        });
      }
      if (Array.isArray(m.exactModelVersions)) {
        m.exactModelVersions.forEach((ver, vIdx) => {
          const vp = `${path}.exactModelVersions[${vIdx}]`;
          if (!isNonEmptyString(ver.modelIdentifier)) {
            errors.push({ path: `${vp}.modelIdentifier`, message: 'modelIdentifier is required.', severity: 'error' });
          }
          validateFactValue(ver.contextLimitTokens, `${vp}.contextLimitTokens`, (v): v is number => typeof v === 'number' && v > 0, errors);
          validateFactValue(ver.reasoningCapabilities, `${vp}.reasoningCapabilities`, isNonEmptyString, errors);
          validateFactValue(ver.pricingSummary, `${vp}.pricingSummary`, isNonEmptyString, errors);
          validateFactValue(ver.quotaSummary, `${vp}.quotaSummary`, isNonEmptyString, errors);
          validateFactValue(ver.benchmarks, `${vp}.benchmarks`, isNonEmptyString, errors);
        });
      }
    });
    for (const requiredModel of VALID_MODEL_IDS) {
      if (!seenModels.has(requiredModel)) {
        errors.push({ path: 'models', message: `Missing required model profile "${requiredModel}".`, severity: 'error' });
      }
    }
  }

  // Context
  if (!kb.context || !Array.isArray(kb.context.classifications) || !Array.isArray(kb.context.specialPolicies)) {
    errors.push({ path: 'context', message: 'Context classifications and specialPolicies arrays are required.', severity: 'error' });
  } else {
    const seenCtx = new Set<ContextClassificationId>();
    kb.context.classifications.forEach((c, idx) => {
      if (!VALID_CONTEXT_IDS.has(c.id) || seenCtx.has(c.id)) {
        errors.push({ path: `context.classifications[${idx}].id`, message: `Invalid or duplicate context id "${String(c.id)}".`, severity: 'error' });
      }
      seenCtx.add(c.id);
    });
    for (const reqCtx of VALID_CONTEXT_IDS) {
      if (!seenCtx.has(reqCtx)) {
        errors.push({ path: 'context.classifications', message: `Missing context classification "${reqCtx}".`, severity: 'error' });
      }
    }
  }

  // Efficiency
  if (!kb.efficiency || !Array.isArray(kb.efficiency.rules) || kb.efficiency.rules.length === 0) {
    errors.push({ path: 'efficiency', message: 'Efficiency rules array must be non-empty.', severity: 'error' });
  }

  // Evaluation
  if (!kb.evaluation || !Array.isArray(kb.evaluation.criteria)) {
    errors.push({ path: 'evaluation', message: 'Evaluation criteria array is required.', severity: 'error' });
  } else {
    if (kb.evaluation.numericScoringEnabled !== false) {
      errors.push({ path: 'evaluation.numericScoringEnabled', message: 'Numeric prompt scoring must remain disabled (false) in Stage 2A.1.', severity: 'error' });
    }
    const seenCrit = new Set<EvaluationCriterionId>();
    kb.evaluation.criteria.forEach((c, idx) => {
      if (!VALID_CRITERIA_IDS.has(c.id) || seenCrit.has(c.id)) {
        errors.push({ path: `evaluation.criteria[${idx}].id`, message: `Invalid or duplicate criterion id "${String(c.id)}".`, severity: 'error' });
      }
      seenCrit.add(c.id);
    });
    for (const reqCrit of VALID_CRITERIA_IDS) {
      if (!seenCrit.has(reqCrit)) {
        errors.push({ path: 'evaluation.criteria', message: `Missing evaluation criterion "${reqCrit}".`, severity: 'error' });
      }
    }
  }

  // Policies
  if (!Array.isArray(kb.policies) || kb.policies.length === 0) {
    errors.push({ path: 'policies', message: 'Boundary policies array must be non-empty.', severity: 'error' });
  }

  // Examples
  if (!Array.isArray(kb.examples) || kb.examples.length === 0) {
    errors.push({ path: 'examples', message: 'Evaluation examples array must be non-empty.', severity: 'error' });
  } else {
    if (kb.examples.length < 60) {
      warnings.push({
        path: 'examples',
        message: `Dataset has ${kb.examples.length} examples (recommended minimum is 60).`,
        severity: 'warning',
      });
    }
    const seenEx = new Set<string>();
    kb.examples.forEach((ex, idx) => {
      const path = `examples[${idx}]`;
      if (!isNonEmptyString(ex.id) || seenEx.has(ex.id)) {
        errors.push({ path: `${path}.id`, message: `Invalid or duplicate example id "${String(ex.id)}".`, severity: 'error' });
      }
      seenEx.add(ex.id);
      if (!isNonEmptyString(ex.originalPrompt)) {
        errors.push({ path: `${path}.originalPrompt`, message: 'originalPrompt is required.', severity: 'error' });
      }
      if (!VALID_LANGUAGES.has(ex.language)) {
        errors.push({ path: `${path}.language`, message: `Invalid example language "${String(ex.language)}".`, severity: 'error' });
      }
      if (!Array.isArray(ex.expectedTaskCategories) || ex.expectedTaskCategories.length === 0 || !ex.expectedTaskCategories.every((t) => VALID_TASK_IDS.has(t))) {
        errors.push({ path: `${path}.expectedTaskCategories`, message: 'Example requires at least one valid task category.', severity: 'error' });
      }
      if (!VALID_DEPTHS.has(ex.expectedRefinementDepth)) {
        errors.push({ path: `${path}.expectedRefinementDepth`, message: 'Invalid expectedRefinementDepth.', severity: 'error' });
      }
      if (!isStringArray(ex.unacceptableBehaviours, 1)) {
        errors.push({ path: `${path}.unacceptableBehaviours`, message: 'Example must specify at least one unacceptable behaviour.', severity: 'error' });
      }
      if (!Array.isArray(ex.expectedQualityCriteria) || ex.expectedQualityCriteria.length === 0 || !ex.expectedQualityCriteria.every((c) => VALID_CRITERIA_IDS.has(c))) {
        errors.push({ path: `${path}.expectedQualityCriteria`, message: 'Example requires valid expectedQualityCriteria.', severity: 'error' });
      }
      if (ex.isModelEvaluationResult !== false) {
        errors.push({ path: `${path}.isModelEvaluationResult`, message: 'Curated examples must mark isModelEvaluationResult: false unless empirically tested.', severity: 'error' });
      }
    });
  }

  // Secret scan across the entire knowledge object
  checkForSecretLeaks(kb, 'root', errors);

  return {
    valid: errors.length === 0,
    version,
    errors,
    warnings,
    counts: {
      corePrinciples: kb.core?.principles?.length ?? 0,
      refinementDepths: kb.core?.refinementDepths?.length ?? 0,
      taskProfiles: kb.tasks?.length ?? 0,
      modelProfiles: kb.models?.length ?? 0,
      contextClassifications: kb.context?.classifications?.length ?? 0,
      efficiencyRules: kb.efficiency?.rules?.length ?? 0,
      evaluationCriteria: kb.evaluation?.criteria?.length ?? 0,
      boundaryPolicies: kb.policies?.length ?? 0,
      evaluationExamples: kb.examples?.length ?? 0,
    },
  };
}

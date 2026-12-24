// Pure TypeScript schemas for Project 1's version-controlled Internal Intelligence Knowledge Base.
// Zero React, Node, Express, Firebase, PostgreSQL, or runtime validation library dependencies.
// Browser- and extension-compatible by design.

import type { TargetAiProfileId } from '../shared/intelligence/types';

export type KnowledgeBaseStatus = 'foundation_unwired' | 'active';

export type RefinementDepthId =
  | 'no_change'
  | 'light'
  | 'balanced'
  | 'detailed'
  | 'clarification_needed';

export type TaskCategoryId =
  | 'general_informational'
  | 'learning_education'
  | 'coding_debugging'
  | 'research_fact_verification'
  | 'writing_content_creation'
  | 'translation'
  | 'summarisation'
  | 'data_analysis'
  | 'business_strategy'
  | 'planning'
  | 'creative_work'
  | 'comparison_decision_support'
  | 'spiritual_philosophical_cultural';

export type ModelKnowledgeProfileId = 'generic' | 'openai' | 'anthropic' | 'gemini' | 'grok';

export type ContextClassificationId =
  | 'required_missing'
  | 'helpful_optional'
  | 'already_provided'
  | 'irrelevant'
  | 'must_not_invent';

export type EvaluationCriterionId =
  | 'intent_preservation'
  | 'constraint_preservation'
  | 'relevance'
  | 'clarity'
  | 'scope_control'
  | 'non_fabrication'
  | 'language_preservation'
  | 'ready_to_use'
  | 'proportionate_expansion';

export type ExampleLanguageId = 'en' | 'ta' | 'mixed_ta_en';

export type KnowledgeFactValue<T> =
  | {
      status: 'verified';
      value: T;
      sourceUrl: string;
      verifiedAt: string; // ISO date YYYY-MM-DD
    }
  | {
      status: 'unknown';
      reason: string;
    };

export interface KnowledgeMetadata {
  knowledgeBaseVersion: string;
  schemaVersion: string;
  lastUpdatedIso: string;
  status: KnowledgeBaseStatus;
  scope: string;
  isUserDocumentLibrary: false;
  usesVectorDbOrEmbeddings: false;
  requiresApiKey: false;
  browserCompatible: true;
}

export interface CorePrinciple {
  id: string;
  title: string;
  directive: string;
  rationale: string;
  avoidBehaviours: string[];
}

export interface RefinementDepthDefinition {
  id: RefinementDepthId;
  code: 'A' | 'B' | 'C' | 'D' | 'E';
  label: string;
  whenToUse: string;
  expectedAction: string;
  doNotUseWhen: string;
  shortPromptWarning?: string;
}

export interface MultilingualPrinciple {
  id: string;
  supportedLanguages: ExampleLanguageId[];
  directive: string;
  honestLimitation: string;
}

export interface CoreIntelligenceKnowledge {
  version: string;
  principles: CorePrinciple[];
  refinementDepths: RefinementDepthDefinition[];
  multilingualRules: MultilingualPrinciple[];
}

export interface TaskProfile {
  id: TaskCategoryId;
  name: string;
  description: string;
  identificationSignals: {
    en: string[];
    ta: string[];
  };
  importantContext: string[];
  optionalContext: string[];
  defaultRefinementDepth: RefinementDepthId;
  allowedRefinementDepths: RefinementDepthId[];
  commonAmbiguities: string[];
  usefulOutputFormats: string[];
  unnecessaryAdditionsToAvoid: string[];
  qualityCriteriaIds: EvaluationCriterionId[];
  multiTaskNotes: string;
}

export interface PlatformDocumentationRef {
  label: string;
  url: string;
  scope: 'prompting' | 'policy' | 'overview';
}

export interface ModelVersionCapabilityRecord {
  modelIdentifier: string;
  availabilityStatus: 'verified' | 'unknown' | 'unverified_in_stage_2a1';
  contextLimitTokens: KnowledgeFactValue<number>;
  reasoningCapabilities: KnowledgeFactValue<string>;
  pricingSummary: KnowledgeFactValue<string>;
  quotaSummary: KnowledgeFactValue<string>;
  benchmarks: KnowledgeFactValue<string>;
  notes: string;
}

export interface ModelKnowledgeProfile {
  id: ModelKnowledgeProfileId;
  targetProfileId: TargetAiProfileId;
  provider: string;
  displayName: string;
  profileLevel: 'generic_baseline' | 'platform_level';
  dataConfidence: 'general_guidance' | 'platform_docs_only' | 'limited_public_docs';
  availabilityStatus: 'profile_only_no_api_key_required';
  supportedInputTypes: KnowledgeFactValue<string[]>;
  relevantCapabilities: string[];
  knownLimitations: string[];
  promptingGuidance: string[];
  officialSources: PlatformDocumentationRef[];
  verificationDate: string; // ISO date YYYY-MM-DD
  exactModelVersions: ModelVersionCapabilityRecord[];
  rankingDisclaimer: string;
}

export interface ContextRule {
  id: ContextClassificationId;
  label: string;
  definition: string;
  handlingRule: string;
  example: string;
}

export interface ContextPolicyRule {
  id: string;
  title: string;
  directive: string;
  exampleOriginal?: string;
  appropriateBehaviour: string;
  inappropriateBehaviour: string;
}

export interface ContextIntelligenceKnowledge {
  version: string;
  classifications: ContextRule[];
  specialPolicies: ContextPolicyRule[];
}

export interface EfficiencyRule {
  id: string;
  title: string;
  directive: string;
  caveat: string;
}

export interface EfficiencyIntelligenceKnowledge {
  version: string;
  rules: EfficiencyRule[];
  disclaimers: string[];
}

export interface EvaluationCriterion {
  id: EvaluationCriterionId;
  name: string;
  description: string;
  passCondition: string;
  failCondition: string;
}

export interface EvaluationIntelligenceKnowledge {
  version: string;
  numericScoringEnabled: false;
  scoringPolicyNote: string;
  criteria: EvaluationCriterion[];
}

export interface KnowledgeBoundaryPolicy {
  id: string;
  title: string;
  category: 'privacy' | 'safety' | 'non_fabrication' | 'language' | 'neutrality' | 'security';
  directive: string;
  referencesSharedPolicyEngine?: boolean;
}

export interface EvaluationExample {
  id: string;
  originalPrompt: string;
  language: ExampleLanguageId;
  expectedTaskCategories: TaskCategoryId[];
  expectedRefinementDepth: RefinementDepthId;
  explicitConstraintsToPreserve: string[];
  acceptableRefinementExample?: string;
  unacceptableBehaviours: string[];
  expectedQualityCriteria: EvaluationCriterionId[];
  tags: string[];
  isModelEvaluationResult: false;
  datasetStatus: 'curated_reference_not_evaluated';
}

export interface IntelligenceKnowledgeBase {
  metadata: KnowledgeMetadata;
  core: CoreIntelligenceKnowledge;
  tasks: TaskProfile[];
  models: ModelKnowledgeProfile[];
  context: ContextIntelligenceKnowledge;
  efficiency: EfficiencyIntelligenceKnowledge;
  evaluation: EvaluationIntelligenceKnowledge;
  policies: KnowledgeBoundaryPolicy[];
  examples: EvaluationExample[];
}

export interface KnowledgeValidationIssue {
  path: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface KnowledgeValidationReport {
  valid: boolean;
  version: string;
  errors: KnowledgeValidationIssue[];
  warnings: KnowledgeValidationIssue[];
  counts: {
    corePrinciples: number;
    refinementDepths: number;
    taskProfiles: number;
    modelProfiles: number;
    contextClassifications: number;
    efficiencyRules: number;
    evaluationCriteria: number;
    boundaryPolicies: number;
    evaluationExamples: number;
  };
}

export interface KnowledgeSelectionQuery {
  taskCategories?: TaskCategoryId[];
  targetProfileId?: TargetAiProfileId;
  language?: ExampleLanguageId;
  includeCorePrinciples?: boolean;
  includeContextRules?: boolean;
  includeEfficiencyRules?: boolean;
  includeEvaluationCriteria?: boolean;
  includeBoundaryPolicies?: boolean;
  maxGuidelinesPerSection?: number;
}

export interface SelectedKnowledgeSlice {
  knowledgeBaseVersion: string;
  schemaVersion: string;
  selectionSummary: {
    requestedTasks: TaskCategoryId[];
    resolvedModelProfile: ModelKnowledgeProfileId;
    language: ExampleLanguageId | 'unspecified';
    isSelective: true;
  };
  corePrinciples: CorePrinciple[];
  refinementDepths: RefinementDepthDefinition[];
  multilingualRules: MultilingualPrinciple[];
  tasks: TaskProfile[];
  modelProfile: ModelKnowledgeProfile;
  contextRules: ContextRule[];
  contextPolicies: ContextPolicyRule[];
  efficiencyRules: EfficiencyRule[];
  evaluationCriteria: EvaluationCriterion[];
  boundaryPolicies: KnowledgeBoundaryPolicy[];
}

export interface KnowledgeBaseSummary {
  metadata: KnowledgeMetadata;
  valid: boolean;
  counts: KnowledgeValidationReport['counts'];
  exampleLanguageBreakdown: Record<ExampleLanguageId, number>;
  taskCategoryIds: TaskCategoryId[];
  modelProfileIds: ModelKnowledgeProfileId[];
}

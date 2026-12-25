// Pure shared intelligence contracts — zero React, Node, Express, or database dependencies.
// Designed for reuse across the Project 1 web workspace and future browser extension.

import type { ScriptSummary } from './multilingual';
import type {
  RefinementDepthId,
  TaskCategoryId,
} from '../../intelligence-knowledge/schemas';

export type TargetAiProfileId = 'auto' | 'generic' | 'openai' | 'anthropic' | 'gemini' | 'grok';

export type RefinementStrategyId =
  | 'improve'
  | 'concise'
  | 'detailed'
  | 'structured'
  | 'coding'
  | 'research'
  | 'reasoning'
  | 'content';

export type RefinementStyleId = 'simple' | 'balanced' | 'expert';

export type ProvenanceMode = 'ai_refined' | 'local_refined';

export type RefinementOutcomeKind =
  | 'refined'
  | 'already_clear'
  | 'unable_to_refine'
  | 'missing_information'
  | 'contradictory';

export interface ProviderTokenTelemetry {
  originalPromptEstimatedTokens: number;
  refinedPromptEstimatedTokens: number;
  providerInputTokens: number | null;
  providerOutputTokens: number | null;
  providerInputSource: 'provider_reported' | 'estimated' | 'none';
  providerOutputSource: 'provider_reported' | 'estimated' | 'none';
  estimatedQuotaUnits?: number | null;
  estimatedQuotaUnitLabel?: string;
  quotaSource?: 'estimated_from_tokens' | 'estimated_conservative' | 'none';
}

export interface ContextBreakdown {
  alreadyProvided: string[];
  requiredMissing: string[];
  helpfulOptional: string[];
  irrelevant: string[];
  mustNotInvent: string[];
}

export interface IntentAnalysisResult {
  primaryTask: TaskCategoryId;
  secondaryTasks: TaskCategoryId[];
  objective: string;
  explicitRequirements: string[];
  constraints: string[];
  expectedOutput: string | null;
  importantAmbiguities: string[];
  contextAnalysis: ContextBreakdown;
  language: ScriptSummary;
  refinementDepth: RefinementDepthId;
  refinementDepthCode: 'A' | 'B' | 'C' | 'D' | 'E';
  refinementDepthReason: string;
  isUncertain: boolean;
  contradictions?: string[];
  outcomeKind?: RefinementOutcomeKind;
  detectionMethod: 'deterministic_knowledge_heuristic' | 'user_override';
  knowledgeBaseVersion: string;
}

export interface TargetAiProfile {
  id: TargetAiProfileId;
  label: string;
  platformHint: string;
  backendTargetProvider: 'generic' | 'openai' | 'anthropic' | 'gemini';
  backendTargetModel: string;
  websiteUrl?: string;
}

export interface StrategySelectionResult {
  strategy: RefinementStrategyId;
  reason: string;
  method: 'deterministic_heuristic' | 'user_override';
}

export interface TokenEstimateSummary {
  originalEstimatedTokens: number;
  refinedEstimatedTokens: number;
  deltaTokens: number;
  deltaLabel: string;
  estimationMethod: 'approx_chars_div_4' | 'approx_unicode_chars';
  complexityLabel: 'Short' | 'Moderate' | 'Detailed';
}

export interface RecommendedAiSummary {
  targetId: TargetAiProfileId;
  label: string;
  reason: string;
  websiteUrl?: string;
  alternativeLabel?: string;
  alternativeWebsiteUrl?: string;
  approxPromptTokens?: number;
  dataNote?: string;
  isHeuristic: boolean;
}

export interface LocalRefinementResult {
  improvedPrompt: string;
  explanation: string;
  keyChanges: string[];
  missingInformation: string[];
  targetedAspects: string[];
  strategy: RefinementStrategyId;
  strategyReason: string;
  provenanceLabel: 'Local refinement — no AI model called.';
  sensitiveDataWarnings: string[];
  tokenEstimate: TokenEstimateSummary;
  scriptInfo: ScriptSummary;
  detectedTasks?: TaskCategoryId[];
  refinementDepth?: RefinementDepthId;
  refinementDepthReason?: string;
  knowledgeBaseVersion?: string;
  isNoChange?: boolean;
  isContradictory?: boolean;
  outcomeKind?: RefinementOutcomeKind;
  clarificationQuestions?: string[];
  contextBreakdown?: ContextBreakdown;
  detectionMethod?: 'deterministic_knowledge_heuristic' | 'user_override';
}

export interface PolicySummarySnapshot {
  severity: 'Low' | 'Medium' | 'High' | 'Critical';
  riskScore: number;
  findingsCount: number;
  category: string;
  saferAlternative: string;
  provider: 'openai' | 'anthropic' | 'gemini';
  evaluatedPromptFingerprint: string;
  findings: {
    id: string;
    title: string;
    severity: 'Low' | 'Medium' | 'High' | 'Critical';
    explanation: string;
    recommendedAction: string;
  }[];
  engineMode: 'deterministic' | 'deterministic_plus_gemini';
  /** Where the deterministic policy check executed (local browser vs Project 1 backend). */
  executionLocation?: 'local_browser' | 'server';
}

export interface ProviderAttemptSummary {
  provider: 'cloudflare' | 'groq';
  model: string;
  status: 'success' | 'failed' | 'skipped';
  errorKind?: string;
  errorCode?: number | string;
  httpStatus?: number;
  finishReason?: string | null;
  reasoningTokens?: number | null;
  reason?: string;
  durationMs?: number;
}

export interface PromptIntelligenceResult {
  id: string;
  originalPrompt: string;
  improvedPrompt: string;
  provenance: ProvenanceMode;
  provenanceLabel: string;
  provenanceReason?: string;
  refinementEngineLabel?: string;
  /** The destination profile currently selected on the card. */
  targetProfile: TargetAiProfile;
  /** The destination profile the current prompt text was actually generated/structured for. */
  adaptedForTargetId?: TargetAiProfileId;
  /** Explicit notice when targetProfile changed after generation without re-adapting the text. */
  targetChangedNotice?: string;
  strategy: StrategySelectionResult;
  explanation: string;
  keyChanges: string[];
  missingInformation?: string[];
  sensitiveDataWarnings?: string[];
  tokenEstimate: TokenEstimateSummary;
  scriptInfo?: ScriptSummary;
  recommendedAi?: RecommendedAiSummary | null;
  policyCheck?: PolicySummarySnapshot | null;
  detectedTasks?: TaskCategoryId[];
  refinementDepth?: RefinementDepthId;
  refinementDepthReason?: string;
  knowledgeBaseVersion?: string;
  isNoChange?: boolean;
  isContradictory?: boolean;
  outcomeKind?: RefinementOutcomeKind;
  refinementProvider?: string;
  refinementModel?: string;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  providerAttempts?: ProviderAttemptSummary[];
  tokenTelemetry?: ProviderTokenTelemetry;
  clarificationQuestions?: string[];
  contextBreakdown?: ContextBreakdown;
  detectionMethod?: 'deterministic_knowledge_heuristic' | 'user_override';
  /** Stage 2A.6 deterministic local-first routing decision */
  routingDecision?: 'NO_CHANGE_REQUIRED' | 'LOCAL_REFINEMENT' | 'CLARIFICATION_REQUIRED' | 'AI_REFINEMENT_REQUIRED';
  routingReason?: string;
  /** True when local pre-display validation caught an issue and fell back safely */
  validationIssues?: string[];
  createdAtIso: string;
}

// Stage 2A / 2B architectural extension hooks (interfaces only — no implementation yet)
export interface Stage2ClassifierHook {
  classifyIntent(prompt: string): Promise<{ strategy: RefinementStrategyId; confidence: number }>;
}

export interface IntelligenceKnowledgeEngineHook {
  getRelevantGuidelines(query: {
    strategy: RefinementStrategyId;
    targetProfile: TargetAiProfileId;
    script?: ScriptSummary['script'];
  }): Promise<{ guidelines: string[] }>;
}

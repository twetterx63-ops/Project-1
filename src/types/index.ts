export type PageId =
  | 'overview'
  | 'prompt-intelligence'
  | 'prompt-history'
  | 'important-prompts'
  | 'knowledge'
  | 'analytics'
  | 'policy'
  | 'library'
  | 'usage'
  | 'agents'
  | 'projects'
  | 'logs'
  | 'integrations'
  | 'reports'
  | 'settings'
  | 'admin'
  | 'explain'
  | 'business';

export type ProviderId = 'openai' | 'anthropic' | 'gemini';
export type DateRangeId = '7d' | '30d' | '90d';
export type RiskLevel = 'Low' | 'Medium' | 'High';
export type AgentDecision = 'Allowed' | 'Review' | 'Blocked';

export interface Workspace {
  id: string;
  name: string;
  role: string;
  description: string;
  spendMultiplier: number;
}

export interface MonthlySpendPoint {
  label: string;
  openai: number;
  anthropic: number;
  gemini: number;
  total: number;
  forecast?: number;
}

export interface ProviderUsageSummary {
  id: ProviderId;
  name: string;
  requests: number;
  spend: number;
  inputTokens: number;
  outputTokens: number;
  avgCostPer1k: number;
  color: string;
  sharePercent: number;
  dataSource: 'Measured (simulated)' | 'Estimated (demo)';
}

export interface ModelSpendItem {
  model: string;
  provider: ProviderId;
  providerLabel: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  spend: number;
  color: string;
}

export interface ProjectSpendItem {
  id: string;
  name: string;
  owner: string;
  spend: number;
  budget: number;
  requests: number;
  primaryProvider: ProviderId;
}

export interface PolicyAlert {
  id: string;
  title: string;
  provider: ProviderId;
  project: string;
  risk: RiskLevel;
  category: string;
  timestamp: string;
  summary: string;
}

export interface AgentActivity {
  id: string;
  agentName: 'OpenAI Codex' | 'Claude Code' | 'Gemini Agent';
  provider: ProviderId;
  action: string;
  actionType: 'File Read' | 'Code Edit' | 'Dependency' | 'Terminal' | 'Env Access' | 'Network';
  detail: string;
  project: string;
  risk: RiskLevel;
  timestamp: string;
  status: AgentDecision;
  ruleMatched: string;
}

export interface GovernanceRule {
  id: string;
  name: string;
  description: string;
  scope: string;
  defaultAction: AgentDecision;
  enabled: boolean;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  dateKey: string; // ISO date string for filtering
  provider: ProviderId;
  user: string;
  project: string;
  activity: string;
  category: string;
  risk: RiskLevel;
  decision: AgentDecision;
  note: string;
}

export interface IntegrationItem {
  id: string;
  name: string;
  category: 'Model Provider' | 'Source Control' | 'Coding Agent';
  description: string;
  capabilities: string[];
  connected: boolean;
  setupMode: string;
}

export type AssessmentSeverity = 'Low' | 'Medium' | 'High' | 'Critical';

export interface PolicyTopicRef {
  topic: string;
  description: string;
  officialPortalLabel: string;
  officialPortalUrl: string;
  verificationStatus: 'Illustrative topic requiring verification';
  lastVerifiedLabel: 'Live verification unavailable in prototype';
}

export interface PolicyFinding {
  id: string;
  ruleId: string;
  title: string;
  severity: AssessmentSeverity;
  shortDescription: string;
  matchedText: string;
  patternLabel: string;
  whyItMatters: string;
  recommendedAction: string;
  policyTopic: string;
  officialPortalLabel: string;
  officialPortalUrl: string;
}

export interface PolicyDiffChange {
  area: string;
  removedOrReframed: string;
  saferApproach: string;
}

export interface PolicyAnalysisResult {
  id: string;
  provider: ProviderId;
  prompt: string;
  dateLabel: string;
  timestamp: string;
  riskLevel: RiskLevel;
  severity: AssessmentSeverity;
  riskScore: number; // Illustrative 0-100 internal score (not enforcement probability)
  category: string;
  matchedRules: string[];
  findings: PolicyFinding[];
  explanation: string;
  recommendedAction: string;
  saferAlternative: string;
  conceptualDifferences: PolicyDiffChange[];
  topics: PolicyTopicRef[];
}

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  tone: 'info' | 'success' | 'warning' | 'danger';
}

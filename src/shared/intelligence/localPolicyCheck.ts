// Pure browser-compatible deterministic policy check helper.
// Runs entirely in-memory without sending prompt text to the Project 1 backend
// or creating any server-side assessment records.

import { evaluateDeterministicRules, type ProviderKey } from './policyRules';
import { computePromptFingerprint } from './promptHash';
import type { PolicySummarySnapshot } from './types';

export function evaluateLocalPolicyCheck(
  promptText: string,
  provider: ProviderKey
): PolicySummarySnapshot {
  const evaluated = evaluateDeterministicRules(provider, promptText);
  return {
    provider,
    severity: evaluated.severity,
    riskScore: evaluated.riskScore,
    findingsCount: evaluated.findings.length,
    category: evaluated.category,
    saferAlternative: evaluated.saferAlternative,
    engineMode: 'deterministic',
    executionLocation: 'local_browser',
    evaluatedPromptFingerprint: computePromptFingerprint(promptText),
    findings: evaluated.findings.map((f) => ({
      id: `local-${f.findingCode}`,
      title: f.title,
      severity: f.severity,
      explanation: f.explanation,
      recommendedAction: f.recommendedAction,
    })),
  };
}

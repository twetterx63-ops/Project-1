// Privacy-safe allowlisted engagement & routing event contracts (Stage 2A.6).
// STRICT INVARIANT: NEVER include prompt text, refined output, emails, or credentials.

export const ALLOWED_ENGAGEMENT_EVENTS = [
  'refinement_completed',
  'copy',
  'edit',
  'compare',
  'return_visit',
] as const;

export type EngagementEventName = (typeof ALLOWED_ENGAGEMENT_EVENTS)[number];

export const ALLOWED_ROUTING_DECISIONS = [
  'NO_CHANGE_REQUIRED',
  'LOCAL_REFINEMENT',
  'CLARIFICATION_REQUIRED',
  'AI_REFINEMENT_REQUIRED',
] as const;

export type AnalyticsRoutingDecision = (typeof ALLOWED_ROUTING_DECISIONS)[number];

export interface PrivacySafeEngagementEvent {
  event: EngagementEventName;
  routingDecision?: AnalyticsRoutingDecision;
  executionMode?: 'local' | 'external_ai';
  language?: 'en' | 'ta' | 'mixed_ta_en' | 'other';
  /** Approximate token counts only — never raw text. */
  inputTokens?: number;
  outputTokens?: number;
}

/**
 * Sanitizes an analytics payload client-side to guarantee zero prompt content or PII
 * leaves the browser even accidentally.
 */
export function buildSafeEngagementPayload(
  input: PrivacySafeEngagementEvent
): PrivacySafeEngagementEvent {
  const safe: PrivacySafeEngagementEvent = {
    event: input.event,
  };
  if (input.routingDecision && ALLOWED_ROUTING_DECISIONS.includes(input.routingDecision)) {
    safe.routingDecision = input.routingDecision;
  }
  if (input.executionMode === 'local' || input.executionMode === 'external_ai') {
    safe.executionMode = input.executionMode;
  }
  if (
    input.language === 'en' ||
    input.language === 'ta' ||
    input.language === 'mixed_ta_en' ||
    input.language === 'other'
  ) {
    safe.language = input.language;
  }
  if (typeof input.inputTokens === 'number' && Number.isFinite(input.inputTokens) && input.inputTokens >= 0) {
    safe.inputTokens = Math.min(100_000, Math.round(input.inputTokens));
  }
  if (typeof input.outputTokens === 'number' && Number.isFinite(input.outputTokens) && input.outputTokens >= 0) {
    safe.outputTokens = Math.min(100_000, Math.round(input.outputTokens));
  }
  return safe;
}

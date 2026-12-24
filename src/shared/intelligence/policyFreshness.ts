import { computePromptFingerprint, normalizePromptForComparison } from './promptHash';

export interface PolicyFreshnessInput {
  resultId: string;
  resultPrompt: string;
  resultProvider: string;
  resultPromptStored?: boolean;
  sourcePromptFingerprint?: string;
  editorPrompt: string;
  editorProvider: string;
}

/**
 * Determines whether a displayed Policy Intelligence result matches the current
 * editor prompt and target platform. Prevents stale or mismatched results from
 * appearing as active findings for a different prompt or provider.
 */
export function isPolicyResultStale(input: PolicyFreshnessInput): boolean {
  if (!input.resultId || input.resultId === 'init-placeholder') {
    return false;
  }

  if (input.resultProvider !== input.editorProvider) {
    return true;
  }

  if (input.resultPromptStored === false) {
    if (!input.sourcePromptFingerprint) {
      // Metadata-only historical record without stored text cannot be verified against editor
      return true;
    }
    return input.sourcePromptFingerprint !== computePromptFingerprint(input.editorPrompt);
  }

  return (
    normalizePromptForComparison(input.resultPrompt) !==
    normalizePromptForComparison(input.editorPrompt)
  );
}

/**
 * Pure monotonic request guard for out-of-order async policy assessments or rewrites.
 */
export function shouldApplyAsyncResult(activeRequestId: number, responseRequestId: number): boolean {
  return activeRequestId === responseRequestId;
}

/**
 * Ensures an async safer-prompt rewrite only updates the assessment it was requested for.
 */
export function shouldApplySaferRewrite(params: {
  targetDbId: number;
  currentDbId?: number;
  targetRequestId: number;
  currentRequestId: number;
}): boolean {
  return (
    params.currentDbId === params.targetDbId &&
    params.currentRequestId === params.targetRequestId
  );
}

// Re-exports from pure shared intelligence core so existing imports stay intact
// while keeping a single source of truth shared with the future browser extension.

export {
  TARGET_AI_PROFILES as TARGET_AI_OPTIONS,
  getTargetAiProfile as getTargetAiOption,
  resolveBackendTargetForApi,
} from '../shared/intelligence/targetProfiles';
export type {
  TargetAiProfile as TargetAiOption,
  TargetAiProfileId,
} from '../shared/intelligence/types';

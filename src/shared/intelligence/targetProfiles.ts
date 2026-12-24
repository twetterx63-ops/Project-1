import type { TargetAiProfile, TargetAiProfileId } from './types';

// Target AI options represent the destination platform the user is preparing a prompt for.
// Choosing a target AI does NOT establish or require an API connection.
// Does NOT invent unsupported benchmarks, prices, or live model capabilities.

export const TARGET_AI_PROFILES: TargetAiProfile[] = [
  {
    id: 'auto',
    label: 'Auto',
    platformHint: 'Balanced portable prompt ready for any assistant',
    backendTargetProvider: 'generic',
    backendTargetModel: 'general-chat',
  },
  {
    id: 'generic',
    label: 'General AI',
    platformHint: 'Balanced, portable prompt structure',
    backendTargetProvider: 'generic',
    backendTargetModel: 'general-chat',
  },
  {
    id: 'openai',
    label: 'ChatGPT / GPT',
    platformHint: 'Prepared for OpenAI ChatGPT workflows (no API key needed)',
    backendTargetProvider: 'openai',
    backendTargetModel: 'gpt-profile',
    websiteUrl: 'https://chatgpt.com',
  },
  {
    id: 'anthropic',
    label: 'Claude',
    platformHint: 'Prepared for Anthropic Claude workflows (no API key needed)',
    backendTargetProvider: 'anthropic',
    backendTargetModel: 'claude-profile',
    websiteUrl: 'https://claude.ai',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    platformHint: 'Prepared for Google Gemini workflows (no API key needed)',
    backendTargetProvider: 'gemini',
    backendTargetModel: 'gemini-profile',
    websiteUrl: 'https://gemini.google.com',
  },
  {
    id: 'grok',
    label: 'Grok',
    platformHint: 'Prepared as a portable profile for Grok workflows (no API key needed)',
    backendTargetProvider: 'generic',
    backendTargetModel: 'grok-profile',
    websiteUrl: 'https://grok.com',
  },
];

export function getTargetAiProfile(id?: string): TargetAiProfile {
  return (
    TARGET_AI_PROFILES.find((opt) => opt.id === id) ??
    TARGET_AI_PROFILES[0]
  );
}

export function resolveBackendTargetForApi(id: TargetAiProfileId): {
  backendTargetProvider: 'generic' | 'openai' | 'anthropic' | 'gemini';
  backendTargetModel: string;
} {
  const profile = getTargetAiProfile(id);
  return {
    backendTargetProvider: profile.backendTargetProvider,
    backendTargetModel: profile.backendTargetModel,
  };
}

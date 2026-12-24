// Pure JS deterministic fingerprint (FNV-1a 32-bit hex + normalized length).
// Works identically in browsers, workers, browser extensions, and Node.js without node:crypto.

export function normalizePromptForComparison(text: string): string {
  return text.trim().replace(/\r\n/g, '\n');
}

export function computePromptFingerprint(text: string): string {
  const normalized = normalizePromptForComparison(text);
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `${normalized.length}:${hex}`;
}

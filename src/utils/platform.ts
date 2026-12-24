// Platform detection helpers for displaying appropriate keyboard shortcuts.

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
    navigator.platform ||
    navigator.userAgent ||
    '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function getShortcutHint(key: string): string {
  return isMacPlatform() ? `⌘${key}` : `Ctrl+${key}`;
}

export function getPasteShortcutHint(): string {
  return isMacPlatform() ? '⌘V' : 'Ctrl+V';
}

export function getSendShortcutHint(): string {
  return 'Enter';
}

// Pure composer keyboard helpers — respects IME composition for Tamil and other languages.
// Zero React, Node, Firebase, or database dependencies.

export interface ComposerKeyDownInput {
  key: string;
  shiftKey: boolean;
  isComposing?: boolean;
  nativeIsComposing?: boolean;
  keyCode?: number;
}

/**
 * Returns true only when pressing Enter should submit the composer prompt.
 * Never submits during Shift+Enter or active IME composition (e.g. Tamil,
 * Japanese, Chinese, Korean, Hindi candidate selection via Enter / keyCode 229).
 */
export function shouldSubmitOnComposerKeyDown(input: ComposerKeyDownInput): boolean {
  if (input.key !== 'Enter' || input.shiftKey) {
    return false;
  }
  if (input.isComposing || input.nativeIsComposing || input.keyCode === 229) {
    return false;
  }
  return true;
}

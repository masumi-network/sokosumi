export const CHAT_ACTIVITY_EVENTS = [
  "pointerdown",
  "keydown",
  "wheel",
  "touchstart",
] as const;

/** Foreground means the document is visible and its window has focus. */
export function isChatForeground(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

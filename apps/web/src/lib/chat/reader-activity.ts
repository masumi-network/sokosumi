import { CHAT_PRESENCE_ONLINE_WINDOW_MS } from "@sokosumi/utils";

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

export function hasRecentChatActivity(
  lastActivityAt: number,
  now = Date.now(),
): boolean {
  return now - lastActivityAt <= CHAT_PRESENCE_ONLINE_WINDOW_MS;
}

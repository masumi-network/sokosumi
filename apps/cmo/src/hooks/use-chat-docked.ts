"use client";

import { useCallback } from "react";
import { useStoredString } from "./use-stored-string";

/**
 * Whether the owner keeps the chat docked beside the page rather than
 * floating over it. Saved in this browser, so it opens the same way next time.
 * Docked until they float it.
 */
export function useChatDocked(): [boolean, (docked: boolean) => void] {
  const [stored, store] = useStoredString("cmo-chat-docked");
  const setDocked = useCallback(
    (next: boolean) => store(next ? "1" : "0"),
    [store],
  );
  return [stored !== "0", setDocked];
}

"use client";

import { useEffect, useEffectEvent } from "react";

/** The fragment the Save to Sokosumi bookmark opens Tasks with. */
export const NEW_TASK_HASH = "#new-task=";

/**
 * Opens New task with the prompt the Save to Sokosumi bookmark put in the
 * address fragment, then drops the fragment. A fragment never reaches the
 * server, so the page's text and link stay out of request logs; dropping it
 * keeps them out of the tab's history entry and a reload.
 */
export function useNewTaskFromHash(
  canCreate: boolean,
  open: (prompt: string) => void,
): void {
  const onPrompt = useEffectEvent(open);

  useEffect(() => {
    if (!canCreate) return;
    const { hash, pathname, search } = window.location;
    if (!hash.startsWith(NEW_TASK_HASH)) return;
    window.history.replaceState(window.history.state, "", pathname + search);
    let prompt: string;
    try {
      prompt = decodeURIComponent(hash.slice(NEW_TASK_HASH.length));
    } catch {
      return;
    }
    if (prompt.trim()) onPrompt(prompt);
  }, [canCreate]);
}

"use client";

import { useEffect } from "react";

import { cusoPath, type View } from "../../lib/views";

/**
 * Replaces a query-bearing redirect URL with `initialView`'s canonical path in
 * `CmoApp`, keeping `?project=` pinned so multiple open tabs stay on their own
 * Cuso after reloads.
 */
export function useCmoAppInitialUrl(
  initialView: View,
  projectId?: string | null,
  /** The app runs under this route (the design-system fixture): its address already names the page. */
  base?: string | null,
): void {
  useEffect(() => {
    if (base) return;
    const target = cusoPath(initialView, projectId);
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== target) {
      window.history.replaceState(null, "", target);
    }
  }, [initialView, projectId, base]);
}

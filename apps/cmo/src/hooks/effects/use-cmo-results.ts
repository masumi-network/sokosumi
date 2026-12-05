"use client";

import type { CmoResults } from "@sokosumi/core-client";
import { useEffect, useState } from "react";

/**
 * Loads the 28-day Results ROI rollup on demand when the Results page mounts,
 * keeping the main overview poll lightweight.
 */
export function useCmoResults(
  projectId: string,
  loadResults?: () => Promise<CmoResults | null>,
): { results: CmoResults | null; loading: boolean; failed: boolean } {
  const [state, setState] = useState<{
    projectId: string;
    results: CmoResults | null;
    loading: boolean;
    failed: boolean;
  }>({
    projectId,
    results: null,
    loading: Boolean(loadResults),
    failed: false,
  });

  useEffect(() => {
    if (!loadResults) return;
    let cancelled = false;
    setState({ projectId, results: null, loading: true, failed: false });
    void loadResults()
      .then((data) => {
        if (!cancelled) {
          setState({
            projectId,
            results: data,
            loading: false,
            failed: data === null,
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({ projectId, results: null, loading: false, failed: true });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, loadResults]);

  if (!loadResults) {
    return { results: null, loading: false, failed: false };
  }
  if (state.projectId !== projectId) {
    return { results: null, loading: true, failed: false };
  }
  return {
    results: state.results,
    loading: state.loading,
    failed: state.failed,
  };
}

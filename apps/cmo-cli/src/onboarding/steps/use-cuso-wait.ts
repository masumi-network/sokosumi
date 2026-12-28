import { useEffect } from "react";
import type { CmoHarness } from "../../harness/engine.js";
import type { OnboardingOverview } from "../state.js";

interface CusoWaitOptions {
  harness: CmoHarness;
  projectId: string;
  target: "research" | "strategy" | "subscription";
  enabled: boolean;
  onRefresh: () => Promise<OnboardingOverview | null>;
  /** Decides after each wait and refresh whether to stop waiting. */
  isDone: (overview: OnboardingOverview | null, reached: boolean) => boolean;
  onError: (message: string) => void;
  onProgress?: (message: string) => void;
}

/**
 * Waits on Cuso's background work until `isDone`, retrying 3 s after an error.
 * A changed option aborts the wait and starts it again, so `isDone`, `onError`
 * and `onProgress` must be stable. The wizard passes a new `onRefresh` on each
 * render, which is what resumes a wait that stopped on a failed refresh.
 */
export function useCusoWait({
  harness,
  projectId,
  target,
  enabled,
  onRefresh,
  isDone,
  onError,
  onProgress,
}: CusoWaitOptions): void {
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const controller = new AbortController();

    const loop = async () => {
      while (!cancelled) {
        try {
          const waited = await harness.client.callTool<{ reached?: boolean }>(
            "cuso_wait",
            { projectId, target, timeoutSeconds: 18 },
            {
              signal: controller.signal,
              ...(onProgress
                ? {
                    onProgress: (event) => {
                      if (event.message && !cancelled)
                        onProgress(event.message);
                    },
                  }
                : {}),
            },
          );
          if (cancelled) return;
          const next = await onRefresh();
          if (isDone(next, waited.data?.reached === true)) return;
        } catch (err) {
          if (cancelled) return;
          onError(err instanceof Error ? err.message : String(err));
          await new Promise((r) => setTimeout(r, 3_000));
        }
      }
    };

    void loop();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    enabled,
    harness,
    isDone,
    onError,
    onProgress,
    onRefresh,
    projectId,
    target,
  ]);
}

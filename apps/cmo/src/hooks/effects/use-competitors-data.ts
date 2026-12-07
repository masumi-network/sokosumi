"use client";

import type { CmoCompetitors } from "@sokosumi/core-client";
import { useCallback, useEffect, useState } from "react";
import type { CompetitorResult } from "../../app/cmo-actions";

/** A change to the list or the feed; resolves to why it was refused, or null. */
export type CompetitorChange = (
  run: () => Promise<CompetitorResult>,
) => Promise<string | null>;

const FAILED = "That didn't go through. Try again.";

export interface UseCompetitorsDataResult {
  data: CmoCompetitors | null;
  failed: boolean;
  reload: () => void;
  /** Runs a change and shows its result; why it did not go through comes back. */
  change: CompetitorChange;
}

/**
 * Loads the Competitors payload on mount and whenever `loadCompetitors`
 * changes, exposing `reload` for retry and `change` for mutations.
 */
export function useCompetitorsData(
  loadCompetitors: () => Promise<CmoCompetitors | null>,
): UseCompetitorsDataResult {
  const [data, setData] = useState<CmoCompetitors | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    let current = true;
    setFailed(false);
    loadCompetitors()
      .then((loaded) => {
        if (!current) return;
        if (loaded) setData(loaded);
        else setFailed(true);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [loadCompetitors]);

  useEffect(load, [load]);

  const change: CompetitorChange = useCallback(async (run) => {
    const result = await run().catch(() => ({
      competitors: null,
      error: FAILED,
    }));
    if (result.competitors) setData(result.competitors);
    return result.error;
  }, []);

  return { data, failed, reload: load, change };
}

"use client";

import type { CmoNewsletterState } from "@sokosumi/core-client";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useState,
} from "react";

export interface UseNewsletterDataResult {
  data: CmoNewsletterState | null;
  setData: Dispatch<SetStateAction<CmoNewsletterState | null>>;
  failed: boolean;
  reload: () => void;
}

/** Loads the Newsletter page payload on mount and whenever `loadNewsletter` changes. */
export function useNewsletterData(
  loadNewsletter: () => Promise<CmoNewsletterState | null>,
): UseNewsletterDataResult {
  const [data, setData] = useState<CmoNewsletterState | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    let current = true;
    setFailed(false);
    loadNewsletter()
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
  }, [loadNewsletter]);

  useEffect(load, [load]);

  return { data, setData, failed, reload: load };
}

"use client";

import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useState,
} from "react";

export interface UseLoadedOptions {
  /** Re-runs the load when this value changes even if `load` keeps its identity. */
  resetKey?: unknown;
  /**
   * Clears `value` and reports `loading: true` immediately when `load` or
   * `resetKey` changes so stale data from a previous key never flashes.
   */
  resetOnChange?: boolean;
}

/**
 * Synchronizes async data from `load` when mounted and whenever `load` or
 * `resetKey` changes (pass a `useCallback` over its inputs, or `null` to skip).
 * Drops resolutions overtaken by a newer load, unmount, or hidden `<Activity>`.
 * `failed` is true when `load` rejected or resolved to `null`; `reload` asks
 * again; `setValue` lets callers apply local mutation results.
 */
export function useLoaded<T>(
  load: (() => Promise<T | null>) | null | undefined,
  options?: UseLoadedOptions,
): {
  value: T | null;
  setValue: Dispatch<SetStateAction<T | null>>;
  loading: boolean;
  failed: boolean;
  reload: () => void;
} {
  const resetKey = options?.resetKey;
  const resetOnChange = options?.resetOnChange ?? false;
  const [value, setValue] = useState<T | null>(null);
  const [settled, setSettled] = useState<{
    load: (() => Promise<T | null>) | null | undefined;
    resetKey: unknown;
  }>({ load: null, resetKey: undefined });
  const [loading, setLoading] = useState(Boolean(load));
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  const reload = useCallback(() => setRound((n) => n + 1), []);

  useEffect(() => {
    void round;
    void resetKey;
    if (!load) {
      setSettled({ load: null, resetKey });
      setLoading(false);
      setFailed(false);
      if (resetOnChange) setValue(null);
      return;
    }
    let current = true;
    if (resetOnChange) setValue(null);
    setLoading(true);
    setFailed(false);
    load()
      .then((loaded) => {
        if (!current) return;
        setSettled({ load, resetKey });
        setLoading(false);
        if (loaded === null) setFailed(true);
        else setValue(loaded);
      })
      .catch(() => {
        if (!current) return;
        setSettled({ load, resetKey });
        setLoading(false);
        setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [load, round, resetKey, resetOnChange]);

  if (!load) {
    return {
      value: resetOnChange ? null : value,
      setValue,
      loading: false,
      failed: false,
      reload,
    };
  }
  if (
    resetOnChange &&
    (settled.load !== load || !Object.is(settled.resetKey, resetKey))
  ) {
    return { value: null, setValue, loading: true, failed: false, reload };
  }
  return { value, setValue, loading, failed, reload };
}

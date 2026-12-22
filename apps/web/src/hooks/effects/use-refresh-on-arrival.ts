"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";

/**
 * For a write that also opens another view of the page: returns a function
 * that asks for one `router.refresh()` once the next URL is on screen.
 *
 * Back and Forward open the browser's copy of a view however old it is, and
 * only a refresh drops those copies. Before arrival it would ask for the view
 * being left. If the reader goes elsewhere first, it runs there instead.
 */
export function useRefreshOnArrival(): () => void {
  const router = useRouter();
  const search = useSearchParams().toString();
  const wanted = useRef(false);

  // A cleanup, so that it runs for a new search and for leaving the page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new search is the arrival.
  useEffect(
    () => () => {
      if (!wanted.current) return;
      wanted.current = false;
      router.refresh();
    },
    [router, search],
  );

  return useCallback(() => {
    wanted.current = true;
  }, []);
}

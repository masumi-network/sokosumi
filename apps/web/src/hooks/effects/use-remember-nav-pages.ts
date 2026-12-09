"use client";

import { useEffect } from "react";

/**
 * PROTOTYPE nav variants (branch prototype/nav-variants): hands each visited
 * page to `remember`, which writes the page memory to localStorage.
 */
export function useRememberNavPages(
  pathname: string,
  search: string,
  remember: (pathname: string, search: string) => void,
) {
  // Effect is necessary: writes to an external store (localStorage) per visit.
  useEffect(() => {
    remember(pathname, search);
  }, [pathname, search, remember]);
}

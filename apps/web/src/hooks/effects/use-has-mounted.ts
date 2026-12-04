"use client";

import { useEffect, useState } from "react";

/**
 * False on the first render, true from the next commit on. Lets a live region
 * mount empty and then change, which is what screen readers announce.
 */
export function useHasMounted(): boolean {
  const [hasMounted, setHasMounted] = useState(false);
  useEffect(() => setHasMounted(true), []);
  return hasMounted;
}

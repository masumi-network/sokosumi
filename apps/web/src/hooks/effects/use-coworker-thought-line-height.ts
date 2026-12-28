"use client";

import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * Measures the coworker thought body container's `offsetHeight` before paint
 * whenever `expanded`, `bodyText`, or `working` changes.
 */
export function useCoworkerThoughtLineHeight(
  traceRef: RefObject<HTMLDivElement | null>,
  expanded: boolean,
  bodyText: string | null | undefined,
  working: boolean,
): number {
  const [lineHeight, setLineHeight] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies(expanded): Expanding or collapsing changes the body's committed height.
  // biome-ignore lint/correctness/useExhaustiveDependencies(bodyText): A change to the body text can reflow its lines.
  // biome-ignore lint/correctness/useExhaustiveDependencies(working): Entering or leaving the working state changes the rendered body.
  useLayoutEffect(() => {
    const trace = traceRef.current;
    if (trace) {
      setLineHeight(trace.offsetHeight);
    }
  }, [expanded, bodyText, working, traceRef]);

  return lineHeight;
}

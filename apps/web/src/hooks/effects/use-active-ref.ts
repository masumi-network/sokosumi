"use client";

import { type RefObject, useLayoutEffect, useRef } from "react";

/**
 * Synchronizes a ref to whether the owning component is committed and visible
 * (not unmounted or hidden by React `<Activity>`). Updates in a layout effect
 * so sibling layout/passive effects and async continuations observe the
 * transition before paint.
 */
export function useActiveRef(initial = true): RefObject<boolean> {
  const activeRef = useRef(initial);
  useLayoutEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);
  return activeRef;
}

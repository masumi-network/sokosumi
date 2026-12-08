"use client";

import { type RefObject, useInsertionEffect, useRef } from "react";

/**
 * Holds the latest committed value in a ref, updated in an insertion effect so a
 * discarded concurrent render never overwrites it and callbacks outside
 * React's effect scope can read it without calling `useEffectEvent` outside an
 * effect. The insertion effect runs before every layout effect in the commit,
 * as React's own `useEffectEvent` swap does, so a child's layout effect that
 * dispatches a DOM event already reads the new value.
 */
export function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useInsertionEffect(() => {
    ref.current = value;
  });
  return ref;
}

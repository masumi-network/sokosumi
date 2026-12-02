"use client";

import { type ComponentType, lazy } from "react";

/**
 * A lazily loaded component that can load its chunk again after a failure (an offline drop, a stale deploy).
 * `initial` is the `next/dynamic` component, so a server-rendered view still preloads its chunk. A failed load
 * leaves that component rejected for good, so `retry` swaps in a fresh `React.lazy` of `load` for the next
 * render. Render `Component` inside a `DefaultErrorBoundary` whose `onRetry` calls `retry`.
 */
export function lazyChunk<P extends object>(
  initial: ComponentType<P>,
  load: () => Promise<ComponentType<P>>,
) {
  let Current = initial;
  function LazyChunk(props: P) {
    return <Current {...props} />;
  }
  return {
    Component: LazyChunk,
    preload: () => preloadChunk(load),
    retry() {
      Current = lazy(() =>
        load().then((component) => ({ default: component })),
      );
    },
  };
}

/** Starts a speculative load. A failure is left to the render that needs the chunk, which shows it. */
export function preloadChunk(load: () => unknown): Promise<void> {
  return Promise.resolve()
    .then(load)
    .then(
      () => undefined,
      () => undefined,
    );
}

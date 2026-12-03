"use client";

import {
  type ComponentProps,
  type ComponentType,
  lazy,
  type ReactNode,
  Suspense,
} from "react";
import DefaultErrorBoundary from "@/components/default-error-boundary";

/**
 * A lazily loaded component that can load its chunk again after a failure (an offline drop, a stale deploy).
 * `initial` is the `next/dynamic` component, so a server-rendered view still preloads its chunk. A failed load
 * leaves a lazy component rejected for good, so `reset` swaps in a fresh `React.lazy` of `load`: the next render
 * (a retry, a remount, a navigation back) loads the chunk again. Render it inside a `ChunkBoundary`, which resets
 * its chunks when they fail.
 */
export function lazyChunk<P extends object>(
  initial: ComponentType<P>,
  load: () => Promise<ComponentType<P>>,
): LazyChunk<P> {
  let Current = initial;
  function LazyChunkComponent(props: P) {
    return <Current {...props} />;
  }
  return {
    Component: LazyChunkComponent,
    preload: () => preloadChunk(load),
    reset() {
      Current = lazy(() =>
        load().then((component) => ({ default: component })),
      );
    },
  };
}

export interface LazyChunk<P extends object> {
  Component: ComponentType<P>;
  preload: () => Promise<void>;
  reset: () => void;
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

/**
 * The boundary of lazily loaded content: `loading` while its chunks load, the error boundary's fallback (with
 * "Try again" unless `fallback` replaces it) when one fails. A failure resets `chunks` at once, so a retry or a
 * later mount loads them afresh.
 */
export function ChunkBoundary({
  chunks,
  loading,
  children,
  onError,
  ...boundary
}: {
  chunks: readonly { reset: () => void }[];
  loading: ReactNode;
  children: ReactNode;
} & Omit<ComponentProps<typeof DefaultErrorBoundary>, "children">) {
  return (
    <DefaultErrorBoundary
      {...boundary}
      onError={(error, info) => {
        for (const chunk of chunks) chunk.reset();
        onError?.(error, info);
      }}
    >
      <Suspense fallback={loading}>{children}</Suspense>
    </DefaultErrorBoundary>
  );
}

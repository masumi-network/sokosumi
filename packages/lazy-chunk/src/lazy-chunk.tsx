"use client";

import {
  Component,
  type ComponentType,
  type ErrorInfo,
  lazy,
  type ReactNode,
  Suspense,
  useState,
} from "react";

/**
 * A lazily loaded component that can load its chunk again after a failure (an offline drop, a stale deploy).
 * `initial` is the `next/dynamic` component, so a server-rendered view still preloads its chunk. A failed load
 * leaves a lazy component rejected for good, so `reset` swaps in a fresh `React.lazy` of `load`: the next render
 * (a retry, a remount, a navigation back) loads the chunk again. Render it inside a `ChunkBoundary`, which resets
 * its chunks when they fail. Once `preload` has the chunk, a new instance renders it straight away.
 */
export function lazyChunk<P extends object>(
  initial: ComponentType<P>,
  load: () => Promise<ComponentType<P>>,
): LazyChunk<P> {
  let Current = initial;
  let loaded: ComponentType<P> | undefined;
  function LazyChunkComponent(props: P) {
    // A preloaded chunk renders in this pass, where a lazy component would still suspend for a tick and show the
    // loading frame. Each instance keeps what it first rendered, so a preload landing later never remounts it.
    const [Component] = useState(() => loaded ?? Current);
    return <Component {...props} />;
  }
  return {
    Component: LazyChunkComponent,
    ready: () => loaded !== undefined,
    preload: () =>
      preloadChunk(() =>
        load().then((component) => {
          loaded = component;
        }),
      ),
    reset() {
      loaded = undefined;
      Current = lazy(() =>
        load().then((component) => ({ default: component })),
      );
    },
  };
}

export interface LazyChunk<P extends object> {
  Component: ComponentType<P>;
  /** A preload has the chunk: a new instance renders it in this pass. */
  ready: () => boolean;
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

export interface ChunkBoundaryProps {
  chunks: readonly { reset: () => void }[];
  loading: ReactNode;
  children: ReactNode;
  /** What shows when a chunk failed; `retry` renders the children again, which loads the chunks afresh. */
  fallback: (retry: () => void) => ReactNode;
  onError?: (error: Error, info: ErrorInfo) => void;
}

/**
 * The boundary of lazily loaded content: `loading` while its chunks load, `fallback` when one fails. A failure
 * resets `chunks` at once, so a retry or a later mount loads them afresh.
 */
export function ChunkBoundary({
  chunks,
  loading,
  children,
  fallback,
  onError,
}: ChunkBoundaryProps) {
  return (
    <ChunkErrorBoundary
      fallback={fallback}
      onError={(error, info) => {
        for (const chunk of chunks) chunk.reset();
        onError?.(error, info);
      }}
    >
      <Suspense fallback={loading}>{children}</Suspense>
    </ChunkErrorBoundary>
  );
}

class ChunkErrorBoundary extends Component<
  Pick<ChunkBoundaryProps, "children" | "fallback" | "onError">,
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info);
  }

  render() {
    return this.state.failed
      ? this.props.fallback(this.retry)
      : this.props.children;
  }

  private retry = () => this.setState({ failed: false });
}

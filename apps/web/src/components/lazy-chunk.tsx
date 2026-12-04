"use client";

import { ChunkBoundary as SharedChunkBoundary } from "@sokosumi/lazy-chunk";
import type { ComponentProps, ReactNode } from "react";
import {
  DefaultErrorBoundaryError,
  type DefaultErrorBoundaryProps,
  reportBoundaryError,
} from "@/components/default-error-boundary";

/**
 * Web's boundary of lazily loaded content (`ChunkBoundary` from `@sokosumi/lazy-chunk`): `loading` while its
 * chunks load, the default error card (with "Try again" unless `fallback` replaces it) when one fails, reported
 * as `DefaultErrorBoundary` reports. A failure resets `chunks` at once, so a retry or a later mount loads them
 * afresh.
 */
export function ChunkBoundary({
  boundaryName,
  context,
  fallback,
  onError,
  ...rest
}: Omit<ComponentProps<typeof SharedChunkBoundary>, "fallback"> &
  Pick<DefaultErrorBoundaryProps, "boundaryName" | "context"> & {
    /** Replaces the error card; a function gets the boundary's retry. */
    fallback?: ReactNode | ((retry: () => void) => ReactNode);
  }) {
  return (
    <SharedChunkBoundary
      {...rest}
      fallback={(retry) =>
        typeof fallback === "function"
          ? fallback(retry)
          : (fallback ?? <DefaultErrorBoundaryError onRetry={retry} />)
      }
      onError={(error, info) => {
        reportBoundaryError(error, info, { boundaryName, context });
        onError?.(error, info);
      }}
    />
  );
}

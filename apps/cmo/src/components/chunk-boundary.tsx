"use client";

import {
  type ChunkBoundaryProps,
  ChunkBoundary as SharedChunkBoundary,
} from "@sokosumi/lazy-chunk";

/**
 * CMO's boundary of lazily loaded code (`ChunkBoundary` from `@sokosumi/lazy-chunk`): `loading` while its chunks
 * load, and when one fails (a dropped connection, a new deploy) a note with Try again, which loads them afresh.
 * The rest of the screen stays as it is.
 */
export function ChunkBoundary(props: Omit<ChunkBoundaryProps, "fallback">) {
  return (
    <SharedChunkBoundary
      {...props}
      fallback={(retry) => (
        <div className="chunk-failed" role="alert">
          <p>This page didn't load.</p>
          <button className="button" type="button" onClick={retry}>
            Try again
          </button>
        </div>
      )}
    />
  );
}

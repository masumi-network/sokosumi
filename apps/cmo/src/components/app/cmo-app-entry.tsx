"use client";

import { lazyChunk } from "@sokosumi/lazy-chunk";
import dynamic from "next/dynamic";
import type { ComponentProps } from "react";
import { ChunkBoundary } from "../chunk-boundary";
import type { CmoApp } from "./cmo-app";

// `dynamic` repeats the `import()` inline: Next reads it there to preload the chunk of a server-rendered page.
const app = lazyChunk(
  dynamic(() => import("./cmo-app").then((module) => module.CmoApp)),
  () => import("./cmo-app").then((module) => module.CmoApp),
);

/** Warms the app while the founder is on the last hiring step. */
export const preloadCmoApp = app.preload;

/**
 * The app on its own chunk, so hiring does not ship it, nor the app hiring. It still renders on the server and
 * preloads its chunk; until it is in, the app's frame holds its place.
 */
export function LazyCmoApp(props: ComponentProps<typeof CmoApp>) {
  return (
    <ChunkBoundary
      chunks={[app]}
      loading={<div className="app" aria-busy="true" />}
    >
      <app.Component {...props} />
    </ChunkBoundary>
  );
}

"use client";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";
import DefaultErrorBoundary from "@/components/default-error-boundary";
import { lazyChunk, preloadChunk } from "@/components/lazy-chunk";

const loadWorkspace = () =>
  import("./seo-workspace").then((module) => module.SeoWorkspace);

/** The workspace chunk: the Audit list warms it while idle, and when the reader reaches for an Audit. */
export const loadSeoWorkspace = () => preloadChunk(loadWorkspace);

// `dynamic` repeats the `import()` inline: Next reads it there to preload the chunk of a server-rendered view.
const workspace = lazyChunk(
  dynamic(() =>
    import("./seo-workspace").then((module) => module.SeoWorkspace),
  ),
  loadWorkspace,
);
const SeoWorkspace = workspace.Component;

/**
 * The workspace on its own chunk, so the Audit list does not ship it. It still renders on the server and
 * preloads its chunk when a URL opens it. A chunk that fails to load leaves the page shell and offers a retry.
 */
export function LazySeoWorkspace(props: ComponentProps<typeof SeoWorkspace>) {
  return (
    <DefaultErrorBoundary
      boundaryName="seo-workspace"
      onRetry={workspace.retry}
    >
      <SeoWorkspace {...props} />
    </DefaultErrorBoundary>
  );
}

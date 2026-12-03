"use client";

import { lazyChunk, preloadChunk } from "@sokosumi/lazy-chunk";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import type { ComponentProps } from "react";
import { ChunkBoundary } from "@/components/lazy-chunk";
import { SeoWorkspaceSkeleton } from "./seo-workspace-skeleton";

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
 * preloads its chunk when a URL opens it. While the chunk loads, the page shell holds the route's loading shape;
 * a chunk that fails leaves the shell and offers a retry.
 */
export function LazySeoWorkspace(props: ComponentProps<typeof SeoWorkspace>) {
  const t = useTranslations("App.Seo");
  return (
    <ChunkBoundary
      boundaryName="seo-workspace"
      chunks={[workspace]}
      loading={<SeoWorkspaceSkeleton label={t("loading")} />}
    >
      <SeoWorkspace {...props} />
    </ChunkBoundary>
  );
}

"use client";

import dynamic from "next/dynamic";

/** The workspace chunk: the Audit list warms it while idle, before the reader opens an Audit. */
// `dynamic` repeats the `import()` inline: Next reads it there to preload the chunk of a server-rendered view.
export const loadSeoWorkspace = () => import("./seo-workspace");

/**
 * The workspace on its own chunk, so the Audit list does not ship it. It still renders on the server and
 * preloads its chunk when a URL opens it.
 */
export const LazySeoWorkspace = dynamic(() =>
  import("./seo-workspace").then((module) => module.SeoWorkspace),
);

"use client";

import { lazyChunk } from "@sokosumi/lazy-chunk";
import dynamic from "next/dynamic";
import type { ComponentProps } from "react";
import { ChunkBoundary } from "../chunk-boundary";
import type { OnboardingFlow } from "./flow";

// `dynamic` repeats the `import()` inline: Next reads it there to preload the chunk of a server-rendered page.
const flow = lazyChunk(
  dynamic(() => import("./flow").then((module) => module.OnboardingFlow)),
  () => import("./flow").then((module) => module.OnboardingFlow),
);

/**
 * Hiring on its own chunk (its steps, the plan's tabs and their motion), so the app does not ship it. It still
 * renders on the server and preloads its chunk; until it is in, hiring's frame holds its place.
 */
export function LazyOnboardingFlow(
  props: ComponentProps<typeof OnboardingFlow>,
) {
  return (
    <ChunkBoundary
      chunks={[flow]}
      loading={<div className="ob" aria-busy="true" />}
    >
      <flow.Component {...props} />
    </ChunkBoundary>
  );
}

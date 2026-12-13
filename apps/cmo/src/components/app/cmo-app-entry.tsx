"use client";

import { lazyChunk } from "@sokosumi/lazy-chunk";
import dynamic from "next/dynamic";
import {
  Component,
  type ComponentProps,
  type ReactNode,
  Suspense,
  use,
} from "react";
import type { MonthParts } from "../../lib/month";
import { ChunkBoundary } from "../chunk-boundary";
import type { CmoApp } from "./cmo-app";

// `dynamic` repeats the `import()` inline: Next reads it there to preload the chunk of a server-rendered page.
const app = lazyChunk(
  dynamic(() => import("./cmo-app").then((module) => module.CmoApp)),
  () => import("./cmo-app").then((module) => module.CmoApp),
);

/** Warms the app while the founder is on the last hiring step. */
export const preloadCmoApp = app.preload;

type CmoAppProps = ComponentProps<typeof CmoApp>;

/**
 * The app on its own chunk, so hiring does not ship it, nor the app hiring. It still renders on the server and
 * preloads its chunk; until it is in, the app's frame holds its place.
 *
 * Opened on its shell with the `month` on its way, the app shows its frame with the month's loading state at
 * once, and the whole app as soon as the month is in: on the server when it arrives before the page is sent,
 * before any script runs. A month that could not be read leaves the frame with Try again.
 */
export function LazyCmoApp(props: CmoAppProps) {
  const { month } = props;
  const waiting = <app.Component {...props} />;
  return (
    <ChunkBoundary
      chunks={[app]}
      loading={<div className="app" aria-busy="true" />}
    >
      {month ? (
        <MonthFailed fallback={waiting}>
          <Suspense fallback={waiting}>
            <WithMonth {...props} month={month} />
          </Suspense>
        </MonthFailed>
      ) : (
        waiting
      )}
    </ChunkBoundary>
  );
}

/** The whole app once the month is in. */
function WithMonth({
  month,
  overview,
  ...props
}: CmoAppProps & { month: Promise<MonthParts> }) {
  const parts = use(month);
  return (
    <app.Component
      {...props}
      overview={{ ...overview, ...parts }}
      monthRevision={parts.calendarRevision}
    />
  );
}

/** Shows `fallback`, the app waiting on its month, when the month failed. */
class MonthFailed extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

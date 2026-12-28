"use client";

import type { ComponentProps, ReactNode } from "react";
import {
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { SeoFoldSummary } from "./seo-shared";

/**
 * A closed block of a tab: its name, its counts and what it holds on one head, the content under a line. Every fold
 * has this one shape, so the folds at the end of a tab read as one kind of thing.
 */
export function SeoFold({
  title,
  description,
  meta,
  heading: Heading = "h3",
  children,
  className,
  ...details
}: Omit<ComponentProps<"details">, "title"> & {
  title: ReactNode;
  /** What the fold holds, under the name. */
  description?: ReactNode;
  /** Counts beside the name, for example "2 suggestions". */
  meta?: ReactNode;
  heading?: "h2" | "h3";
}) {
  return (
    <details {...details} className={cn("group", HOLDER_ITEM_CLASS, className)}>
      {/* A summary holds phrasing content and a heading, so the heading is its own child of a grid; the chevron
          (the last child) takes the end column. */}
      <SeoFoldSummary
        className={cn(
          HOLDER_ITEM_HOVER_CLASS,
          "grid min-h-12 grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 gap-y-0.5 rounded-lg px-4 py-2.5 text-sm group-open:rounded-b-none [&>svg]:col-start-3 [&>svg]:row-span-2 [&>svg]:row-start-1",
        )}
      >
        <Heading className="col-start-1 row-start-1 min-w-0 text-sm font-semibold break-words">
          {title}
        </Heading>
        {meta ? (
          <span className="text-muted-foreground col-start-2 row-start-1 text-xs">
            {meta}
          </span>
        ) : null}
        {description ? (
          <span className="text-muted-foreground col-span-2 col-start-1 row-start-2 min-w-0 text-xs break-words">
            {description}
          </span>
        ) : null}
      </SeoFoldSummary>
      <div className="min-w-0 space-y-5 border-t p-3 sm:p-4">{children}</div>
    </details>
  );
}

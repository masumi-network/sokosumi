"use client";

import type { ReactNode } from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

/**
 * A count in a sentence that opens the pages it counts: the dotted underline says the words open something,
 * and the sentence stays one line.
 */
export function SeoPageListPopover({
  title,
  rows,
  more,
  children,
}: {
  title: string;
  rows: { url: string; note?: string }[];
  /** A closing line for the pages the list does not name. */
  more?: string;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger className="text-foreground hover:decoration-foreground focus-visible:ring-ring cursor-pointer rounded-sm underline decoration-dotted underline-offset-4 focus-visible:ring-2 focus-visible:outline-none">
        {children}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 max-w-[90vw] p-0">
        <p className="border-b px-4 py-3 text-sm font-medium">{title}</p>
        <ul className="max-h-72 divide-y overflow-y-auto text-sm">
          {rows.map(({ url, note }) => (
            <li
              key={url}
              className="flex items-baseline justify-between gap-4 px-4 py-2"
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">{url}</span>
              {note ? (
                <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                  {note}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        {more ? (
          <p className="text-muted-foreground border-t px-4 py-2 text-xs">
            {more}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

"use client";

import { type ReactNode, useRef } from "react";

import { SEGMENTED_TABS_LIST_CLASS_NAME } from "@/components/ui/tabs-classes";
import { useScrollChildIntoViewX } from "@/hooks/effects/use-scroll-child-into-view-x";
import { cn } from "@/lib/utils";

/** The strip of tabs. Where it is too narrow for them, it shows the current one. */
export function ViewTabs({
  shown,
  children,
}: {
  shown: string | null;
  children: ReactNode;
}) {
  const strip = useRef<HTMLDivElement>(null);
  useScrollChildIntoViewX(
    strip,
    () => strip.current?.querySelector<HTMLElement>("[aria-current=page]"),
    shown,
  );
  return (
    <div
      ref={strip}
      className={cn(
        SEGMENTED_TABS_LIST_CLASS_NAME,
        "app-scrollbar h-10 min-w-0 flex-1 overflow-x-auto p-0.5 md:h-8",
      )}
    >
      {children}
    </div>
  );
}

"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { usePendingPathname } from "@/components/navigation-progress.client";
import { ButtonLoadingBar } from "@/components/ui/button-loading-bar";

/**
 * The spend summary and the results. A search or filter change reloads this
 * page; until the new data arrives the old would read as the answer, so sweep
 * a bar along the top and say busy. Full contrast: dimming text fails WCAG
 * 1.4.3.
 */
export function HistoryBusyRegion({ children }: { children: ReactNode }) {
  const isRefreshing = usePendingPathname() === usePathname();

  return (
    <div
      aria-busy={isRefreshing || undefined}
      className="relative flex flex-col gap-6"
    >
      {isRefreshing ? (
        // Inset by the cards' radius so the sweep stays off their corners,
        // and clipped to itself so focus rings below are not cut off.
        <div className="pointer-events-none absolute inset-x-3 top-0 z-10 h-0.5 overflow-hidden">
          <ButtonLoadingBar label="" className="top-0 bottom-auto" />
        </div>
      ) : null}
      {children}
    </div>
  );
}

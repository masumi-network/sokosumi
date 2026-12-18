"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { SearchablePageContent } from "@/components/searchable-page-content";

/** Where the header's Find icon stands: the field opens there, inline, in its place. */
const SeoFindSlotContext = createContext<(slot: HTMLElement | null) => void>(
  () => {},
);

/** A ref for the element the Find field renders into, beside the header's Find icon. */
export function useSeoFindSlot() {
  return useContext(SeoFindSlotContext);
}

/**
 * Find on this page without a row of its own: the field stays out of sight until the icon in the title row (or
 * Ctrl+F) focuses it, and stays in view while it holds a query. sr-only, not hidden: the icon focuses the field
 * inside its tap, so a phone opens the keyboard. Once the header is on the page the field opens inside it, where
 * the icon is; before that (loading, an error) it keeps a row above the content.
 */
export function SeoSearchableContent({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const setter = useMemo(() => setSlot, []);
  return (
    <SeoFindSlotContext.Provider value={setter}>
      <SearchablePageContent
        renderHeader={(search) => {
          const toolbar = (
            <div
              data-page-search-toolbar
              className={
                slot
                  ? // The header's buttons are 32 px tall: the field matches them. It grows out of the icon each time
                    // it opens: the animation restarts as it leaves its closed state, where it has none. Closed it
                    // has no width instead of sr-only, so it can shrink back into the icon; the input stays focusable.
                    "@container/page-toolbar animate-find-open flex w-56 max-w-full items-center gap-1 not-focus-within:has-[input:placeholder-shown]:w-0 not-focus-within:has-[input:placeholder-shown]:animate-none not-focus-within:has-[input:placeholder-shown]:overflow-hidden not-focus-within:has-[input:placeholder-shown]:opacity-0 not-focus-within:has-[input:placeholder-shown]:transition-[width,opacity] not-focus-within:has-[input:placeholder-shown]:duration-150 not-focus-within:has-[input:placeholder-shown]:ease-out motion-reduce:animate-none motion-reduce:transition-none [&_input]:h-8"
                  : "@container/page-toolbar flex flex-wrap items-center gap-2 pb-4 not-focus-within:has-[input:placeholder-shown]:sr-only"
              }
            >
              {search}
            </div>
          );
          return slot ? createPortal(toolbar, slot) : toolbar;
        }}
      >
        {children}
      </SearchablePageContent>
    </SeoFindSlotContext.Provider>
  );
}

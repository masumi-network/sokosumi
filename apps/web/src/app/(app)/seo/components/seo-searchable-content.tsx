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

/** The search place of the workspace header, where the Find field renders. */
const SeoFindSlotContext = createContext<(slot: HTMLElement | null) => void>(
  () => {},
);

/** A ref for the element the Find field renders into: the header's search place. */
export function useSeoFindSlot() {
  return useContext(SeoFindSlotContext);
}

/**
 * Find on this page, in the search place of the workspace header. Until that header is on the page (loading, an
 * error) there is no field, and the browser's own find answers Ctrl+F.
 */
export function SeoSearchableContent({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const setter = useMemo(() => setSlot, []);
  return (
    <SeoFindSlotContext.Provider value={setter}>
      <SearchablePageContent
        renderHeader={(search) => {
          // The field is an icon until it is used, so it needs no other place: it waits for the header.
          return slot
            ? createPortal(
                <div
                  data-page-search-toolbar
                  className="flex max-w-full flex-wrap items-center justify-end gap-1"
                >
                  {search}
                </div>,
                slot,
              )
            : null;
        }}
      >
        {children}
      </SearchablePageContent>
    </SeoFindSlotContext.Provider>
  );
}

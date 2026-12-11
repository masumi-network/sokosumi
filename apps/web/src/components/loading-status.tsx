"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

const PAGE_LOADING_STATUS_ID = "page-loading-status";

const subscribe = () => () => {};

/**
 * A page's one loading announcement, mounted empty with its layout so it
 * stands before any loader writes into it. A live region inserted with its
 * text is announced inconsistently, and a busy one may not be announced.
 */
export function LoadingStatusRegion({
  id = PAGE_LOADING_STATUS_ID,
}: {
  id?: string;
}) {
  return <p id={id} role="status" className="sr-only" />;
}

/**
 * Writes `label` into the standing region while the loader is mounted, and
 * clears it when the loader goes. On a server render, and on a first client
 * render before the region is in the DOM, it writes nothing; React re-reads
 * the region after commit and writes then.
 */
export function LoadingStatus({
  label,
  regionId = PAGE_LOADING_STATUS_ID,
}: {
  label: string;
  regionId?: string;
}) {
  const region = useSyncExternalStore(
    subscribe,
    () => document.getElementById(regionId),
    () => null,
  );
  return region ? createPortal(label, region) : null;
}

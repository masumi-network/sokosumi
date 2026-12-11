"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

const subscribe = () => () => {};
const getServerRegion = () => null;

/**
 * A page's one loading announcement, mounted empty in a layout so it stands
 * before any skeleton writes into it. A live region inserted with its text,
 * or left `aria-busy`, is announced inconsistently.
 */
export function LoadingStatusRegion({ id }: { id: string }) {
  return <p id={id} role="status" className="sr-only" />;
}

/**
 * Writes `text` into the standing region `regionId` while it is mounted, and
 * clears it on unmount. On a server render, and on a first client render
 * before the region is in the DOM, it writes nothing; React re-reads the
 * region after commit and writes then.
 */
export function LoadingStatus({
  regionId,
  text,
}: {
  regionId: string;
  text: string;
}) {
  const region = useSyncExternalStore(
    subscribe,
    () => document.getElementById(regionId),
    getServerRegion,
  );
  return region ? createPortal(text, region) : null;
}

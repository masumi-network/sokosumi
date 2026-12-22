"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

// Kept outside React: a page for another range mounts a new Calendar.
/** When the newest page shown so far was read. */
let newestShown = Number.NEGATIVE_INFINITY;
/** Pages read up to here do not know the last save. */
let olderThanSave = Number.NEGATIVE_INFINITY;

/** Call after a save that opens another page: a copy the browser kept is old now. */
export function markPagesOlderThanSave() {
  olderThanSave = newestShown;
}

/**
 * Renders the page again when the browser shows a copy from before the last
 * save. Next keeps a visited page for a short time (the `stale` time of its
 * `"use cache: private"` reads) and opens it without asking the server.
 *
 * `loadedAt` is the server's clock when it read the page, so it is only ever
 * compared with other pages, not with the browser's clock.
 */
export function useRefreshAfterSave(loadedAt: number | undefined) {
  const router = useRouter();

  useEffect(() => {
    if (loadedAt === undefined) return;
    newestShown = Math.max(newestShown, loadedAt);
    if (loadedAt <= olderThanSave) router.refresh();
  }, [loadedAt, router]);
}

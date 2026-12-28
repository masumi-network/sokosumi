"use client";

import { useEffect, useOptimistic } from "react";
import { listenForNavigationStart } from "@/lib/navigation/navigation-start";

export interface PendingNavigation {
  pathname: string;
  onScreen: boolean;
}

/**
 * Tracks the destination of an in-flight Next.js navigation inside its own
 * transition so React drops the pending state automatically on arrival.
 */
export function usePendingNavigation(): PendingNavigation | null {
  // Set inside the navigation's transition, so React drops it on arrival. A
  // hard navigation the reader cancels at a "Leave site?" prompt never
  // arrives: the bar and the row mark then stay until the next navigation
  // does.
  const [pending, setPending] = useOptimistic<PendingNavigation | null>(null);

  useEffect(
    () =>
      listenForNavigationStart((pathname, onScreen) =>
        setPending({ pathname, onScreen }),
      ),
    [setPending],
  );

  // Next drops a navigation in flight when a `replaceState` reaches its
  // router, as search queries and section hashes do. With the entry's own
  // state the URL still changes and the router is left alone. An effect,
  // because the writers are outside React (nuqs timers, scroll frames).
  useEffect(() => {
    if (!pending) return;
    const { replaceState } = window.history;
    window.history.replaceState = (data, unused, url) => {
      // Writes on the page being opened, or filtering this one, sync as usual.
      const leaving = window.location.pathname !== pending.pathname;
      replaceState.call(
        window.history,
        leaving ? { ...window.history.state, ...data } : data,
        unused,
        url,
      );
    };
    const release = () => {
      window.history.replaceState = replaceState;
    };
    // A hard navigation the reader cancels never clears `pending`. It does
    // fire this, and if the page stays, writes must reach the router again.
    window.addEventListener("beforeunload", release);
    return () => {
      window.removeEventListener("beforeunload", release);
      release();
    };
  }, [pending]);

  return pending;
}

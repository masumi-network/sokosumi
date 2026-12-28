"use client";

import { usePathname } from "next/navigation";
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

/**
 * Next.js navigation: closes an open New Task modal when the page it belongs
 * to is left. A pathname change calls `onLeave` (the sidebar wizard lives in
 * the layout). A page that `<Activity>` hides after back navigation gets no
 * render, so its layout cleanup calls `onHide`; that cleanup also runs on a
 * real unmount, so `onHide` must only reset the modal's own state.
 */
export function useCreateTaskModalRouteClose({
  open,
  openedOnPath,
  onLeave,
  onHide,
}: {
  open: boolean;
  openedOnPath: string;
  onLeave: () => void;
  onHide: () => void;
}): void {
  const pathname = usePathname();
  const leaveIfMoved = useEffectEvent((currentPath: string) => {
    if (open && currentPath !== openedOnPath) onLeave();
  });
  const hideIfMoved = useEffectEvent((committedPath: string | null) => {
    if (open && window.location.pathname !== committedPath) onHide();
  });
  // The address bar as of the last commit. Compared against the address bar
  // at cleanup rather than the router pathname, because a page may rewrite
  // the URL (TaskCanonicalUrl) without a router navigation.
  const committedPathRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    committedPathRef.current = window.location.pathname;
  });

  useEffect(() => {
    leaveIfMoved(pathname);
  }, [pathname]);

  useLayoutEffect(() => {
    return () => {
      // StrictMode also runs this cleanup on mount, while the URL has not
      // moved, so a `?create=true` deep link stays open.
      hideIfMoved(committedPathRef.current);
    };
  }, []);
}

import { useRouter } from "next/navigation";
import { useCallback } from "react";

/**
 * `router.refresh()` for a calendar, whose URL is written shallowly (zone,
 * picked day). Next (16.5) keeps the search the page was last rendered with,
 * so a bare refresh gets a page it cannot apply and reloads the document,
 * closing the open panel. Navigating to the address shown first brings the
 * router up to date.
 */
export function useCalendarRefresh(): () => void {
  const router = useRouter();
  return useCallback(() => {
    router.replace(`${window.location.pathname}${window.location.search}`, {
      scroll: false,
    });
    router.refresh();
  }, [router]);
}

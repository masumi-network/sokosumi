import { useRouter } from "next/navigation";
import { useCallback } from "react";

import { refreshCalendarPage } from "@/lib/actions/refresh-page-action";

/**
 * `router.refresh()` for a calendar, whose URL is written shallowly (zone,
 * picked day): see `refreshCalendarPage`. The client refresh stays as the
 * fallback for an action that cannot run (deploy skew, offline, signed out).
 */
export function useCalendarRefresh(): () => void {
  const router = useRouter();
  return useCallback(() => {
    refreshCalendarPage()
      .then((refreshed) => {
        if (!refreshed) router.refresh();
      })
      .catch(() => router.refresh());
  }, [router]);
}

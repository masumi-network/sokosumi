"use client";

import { useRouter, useSearchParams } from "next/navigation";
import {
  type unstable_AdapterInterface as AdapterInterface,
  unstable_createAdapterProvider as createAdapterProvider,
  renderQueryString,
} from "nuqs/adapters/custom";
import {
  createContext,
  type ReactNode,
  startTransition,
  use,
  useCallback,
  useOptimistic,
} from "react";
import { usePendingPathname } from "@/components/navigation-progress.client";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";

const CalendarUrlContext = createContext<{
  adapter: AdapterInterface;
  showSearchParams: (search: URLSearchParams) => void;
} | null>(null);

const CalendarNuqsProvider = createAdapterProvider(() => {
  const url = use(CalendarUrlContext);
  if (!url) throw new Error("Calendar URL state needs CalendarUrlAdapter");
  return url.adapter;
});

/**
 * Opens a day the reader did not click, such as the one an event was saved on.
 * A nuqs write reaches the router up to 50 ms (Safari: 320 ms) later and would
 * replace a navigation the reader starts in between. This one starts at once,
 * so the reader's next navigation wins. Later nuqs writes build on it.
 */
export function useOpenCalendarDay(): (date: string) => void {
  const router = useRouter();
  // Null on `/social`, which embeds the calendar without the adapter.
  const url = use(CalendarUrlContext);
  return (date) => {
    const { pathname, search, hash } = window.location;
    const next =
      url?.adapter.getSearchParamsSnapshot?.() ?? new URLSearchParams(search);
    next.set("date", date);
    startTransition(() => {
      url?.showSearchParams(next);
      router.push(`${pathname}${renderQueryString(next)}${hash}`, {
        scroll: false,
      });
    });
  };
}

/**
 * Writes the Calendar's URL state by navigating, and never through `history`.
 *
 * nuqs' own Next adapter puts every write into the address first, which the
 * router takes as its URL while it keeps the search the page was rendered
 * with. A refresh in that state gets a page the router cannot apply: Next asks
 * once more, and after two such answers in a row it reloads the document. Here
 * the address, the history entry and the rendered page change together, so a
 * refresh can run at any time.
 *
 * The state shows at once and the page follows. `shallow` still means that
 * nothing on screen waits for the server.
 */
export function CalendarUrlAdapter({ children }: { children: ReactNode }) {
  const router = useRouter();
  // One value for every nuqs hook below: the address lags behind a write, so
  // the next write has to build on this and not on `location`.
  const [searchParams, showSearchParams] = useOptimistic<URLSearchParams>(
    useSearchParams(),
  );
  const latestSearchParams = useLatestRef(searchParams);
  const pendingPathname = useLatestRef(usePendingPathname());

  const getSearchParamsSnapshot = useCallback(
    () => new URLSearchParams(latestSearchParams.current),
    [latestSearchParams],
  );
  const updateUrl = useCallback<AdapterInterface["updateUrl"]>(
    (search, { shallow }) => {
      const { pathname, hash } = window.location;
      const leaving =
        pendingPathname.current !== null &&
        pendingPathname.current !== pathname;
      // Closing a panel on the way out must not cancel the way out.
      if (shallow && leaving) return;
      startTransition(() => {
        showSearchParams(search);
        router.replace(`${pathname}${renderQueryString(search)}${hash}`, {
          scroll: false,
        });
      });
    },
    [pendingPathname, router, showSearchParams],
  );

  return (
    <CalendarUrlContext
      value={{
        adapter: { searchParams, updateUrl, getSearchParamsSnapshot },
        showSearchParams,
      }}
    >
      <CalendarNuqsProvider>{children}</CalendarNuqsProvider>
    </CalendarUrlContext>
  );
}

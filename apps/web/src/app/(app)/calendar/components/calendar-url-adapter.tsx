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

const CalendarUrlContext = createContext<AdapterInterface | null>(null);

const CalendarNuqsProvider = createAdapterProvider(() => {
  const adapter = use(CalendarUrlContext);
  if (!adapter) throw new Error("Calendar URL state needs CalendarUrlAdapter");
  return adapter;
});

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
      value={{ searchParams, updateUrl, getSearchParamsSnapshot }}
    >
      <CalendarNuqsProvider>{children}</CalendarNuqsProvider>
    </CalendarUrlContext>
  );
}

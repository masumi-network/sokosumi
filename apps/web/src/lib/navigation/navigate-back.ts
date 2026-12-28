import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";

interface BackHistoryEntry {
  key: string;
  url: string | null;
  sameDocument: boolean;
}

/** The part of the Navigation API (`window.navigation`) back needs. */
export interface BackHistory {
  currentEntry: BackHistoryEntry | null;
  entries(): BackHistoryEntry[];
}

function browserHistory(): BackHistory | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { navigation?: BackHistory }).navigation;
}

/** The entry under this page, when both are in this document. */
function previousUrl(history: BackHistory | undefined): URL | null {
  const current = history?.currentEntry;
  if (!history || !current) return null;
  const entries = history.entries();
  const previous = entries[entries.findIndex((e) => e.key === current.key) - 1];
  return previous?.sameDocument && previous.url ? new URL(previous.url) : null;
}

/**
 * `pathname` with its query when this page was opened from it, else null. An
 * address opened directly starts a new document, so it was opened from nothing.
 */
export function openedFrom(
  pathname: string,
  history: BackHistory | undefined = browserHistory(),
): string | null {
  const from = previousUrl(history);
  return from?.pathname === pathname ? `${pathname}${from.search}` : null;
}

/**
 * True when the entry before this page is `href`'s page, in this document.
 * A query `href` names (a project scope, a list view) must match too.
 */
function cameFrom(href: string, history: BackHistory | undefined): boolean {
  const from = previousUrl(history);
  if (!from) return false;
  const to = new URL(href, from);
  return (
    from.pathname === to.pathname && (!to.search || from.search === to.search)
  );
}

/**
 * Back to a parent page the way a native app goes back: when the reader came
 * from the parent, pop to it (the same step as the swipe-back gesture, with
 * its view and scroll intact). Otherwise swap this page for the parent, so a
 * swipe back afterwards never reopens the page just left.
 *
 * Never pushes: a pushed parent leaves this page behind it in history.
 */
export function navigateBack(
  router: AppRouterInstance,
  href: string,
  history: BackHistory | undefined = browserHistory(),
): void {
  if (cameFrom(href, history)) router.back();
  else router.replace(href);
}

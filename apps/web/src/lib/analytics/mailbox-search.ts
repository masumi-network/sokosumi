import type { replayIntegration } from "@sentry/nextjs";

import { gtag } from "./consent";

/**
 * What someone searched in a Mailbox stands in the address of the list and of
 * a thread opened from it, and must not reach Sentry, Vercel or Google.
 */

/** The search in the address. Not `q`: Google reports that one as a site search. */
export const SEARCH_PARAM = "words";

/** Any address below a Mailbox, of the page or of Core, also inside another parameter. */
const MAILBOX_ADDRESS =
  /((?:\/|%2F)mailboxes(?:\/|%2F)[^\s?#"'<>&]*?)(?:\?|%3F)[^\s#"'<>]*/gi;

/** Without the query of every Mailbox address in it. */
export function withoutMailboxQuery(text: string): string {
  return text.replace(MAILBOX_ADDRESS, "$1");
}

/** The list's own address, or a thread's, whose `list` holds it encoded. */
const SEARCH = new RegExp(`${SEARCH_PARAM}(?:=|%3D)[^&]`, "i");

const isSearchAddress = (address: string) =>
  withoutMailboxQuery(address) !== address && SEARCH.test(address);

let hasSearched = false;

function setGooglePage(location: string, referrer: string) {
  // Every page after it too: Google keeps the last value set.
  hasSearched ||= isSearchAddress(location) || isSearchAddress(referrer);
  if (!hasSearched) return;
  gtag("set", {
    page_location: withoutMailboxQuery(location),
    page_referrer: withoutMailboxQuery(referrer),
  });
}

let replay: ReturnType<typeof replayIntegration> | undefined;

/**
 * Session replay records the bare address with every snapshot and offers no
 * way to clean it, so nothing is recorded from the first search on.
 * shortcut: until the next full page load, also after leaving the Mailbox;
 * start it again when replays of what follows are missed.
 */
export function replayWithoutSearch(
  start: () => ReturnType<typeof replayIntegration>,
) {
  if (isSearchAddress(window.location.href)) return [];
  replay = start();
  return [replay];
}

/** Before any tag of Google's loads. */
export function hideSearchOnLoad(): void {
  setGooglePage(window.location.href, document.referrer);
}

/** Before the address changes to `url`. */
export function hideSearchOnNavigation(url: string): void {
  const next = new URL(url, window.location.href).href;
  // Unsent recordings may hold it when Back already changed the address.
  if (isSearchAddress(next)) void replay?.stop({ flush: false });
  setGooglePage(next, window.location.href);
}

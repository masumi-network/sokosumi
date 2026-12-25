// @vitest-environment happy-dom

import type { replayIntegration } from "@sentry/nextjs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SEARCH = "/mailboxes/mb-1?words=secret";
const THREAD = "/mailboxes/mb-1/threads/th-1?list=words%3Dsecret";

const at = (path: string) => window.history.replaceState(null, "", path);
/** Calls to Google, whose `arguments` objects a matcher cannot read. */
const google = () =>
  (window.dataLayer ?? []).map((call) =>
    Array.from(call as ArrayLike<unknown>),
  );

const stop = vi.fn();
const start = () =>
  ({ stop }) as unknown as ReturnType<typeof replayIntegration>;

describe("Mailbox search in telemetry", () => {
  let search: typeof import("./mailbox-search");

  beforeEach(async () => {
    vi.resetModules();
    search = await import("./mailbox-search");
    stop.mockReset();
    window.dataLayer = [];
    at("/home");
  });

  it.each([SEARCH, THREAD])("starts no replay on %s", (path) => {
    at(path);
    expect(search.replayWithoutSearch(start)).toEqual([]);
  });

  it.each([SEARCH, THREAD])(
    "stops replay before %s, sending nothing",
    (path) => {
      expect(search.replayWithoutSearch(start)).toHaveLength(1);
      search.hideSearchOnNavigation(path);
      expect(stop).toHaveBeenCalledWith({ flush: false });
    },
  );

  it("leaves replay and Google alone without a search", () => {
    search.replayWithoutSearch(start);
    search.hideSearchOnLoad();
    search.hideSearchOnNavigation("/mailboxes/mb-1?view=done");
    search.hideSearchOnNavigation("/mailboxes/mb-1?words=");
    search.hideSearchOnNavigation("/tasks?words=a");
    expect(stop).not.toHaveBeenCalled();
    expect(google()).toEqual([]);
  });

  it("names Google the page without the search, and every page after it", () => {
    const origin = window.location.origin;
    const set = (page: string, referrer: string) => [
      "set",
      { page_location: origin + page, page_referrer: origin + referrer },
    ];
    search.hideSearchOnNavigation(SEARCH);
    at(SEARCH);
    search.hideSearchOnNavigation("/tasks?view=board");
    at("/tasks?view=board");
    search.hideSearchOnNavigation("/home");
    expect(google()).toEqual([
      set("/mailboxes/mb-1", "/home"),
      set("/tasks?view=board", "/mailboxes/mb-1"),
      set("/home", "/tasks?view=board"),
    ]);
  });

  it("names Google the clean page on a load at a search", () => {
    at(SEARCH);
    search.hideSearchOnLoad();
    expect(google()).toEqual([
      [
        "set",
        {
          page_location: `${window.location.origin}/mailboxes/mb-1`,
          page_referrer: "",
        },
      ],
    ]);
  });
});

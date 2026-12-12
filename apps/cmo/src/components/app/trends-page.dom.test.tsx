// @vitest-environment happy-dom

import type { ProjectTrendWatchlist } from "@sokosumi/core-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  emptyTrendBreakouts,
  emptyTrendWatchlist,
  trendBreakouts,
  trendPostDetail,
  trendRefreshSummary,
  trendWatchlist,
} from "../../app/design-system/app/trends-fixture";
import type { TrendActions } from "../../lib/trends";
import { cmoOverview } from "../../test-fixtures/cmo";
import { TrendsPage } from "./trends-page";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", "/trends");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.history.replaceState(null, "", "/trends");
  vi.unstubAllGlobals();
});

const text = () => container.textContent ?? "";

function findButton(label: string, index = 0): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].filter(
    (element) => element.textContent?.trim() === label,
  )[index];
  if (!found) throw new Error(`No button "${label}"`);
  return found;
}

function findTab(startsWith: string): HTMLButtonElement {
  const found = [
    ...container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  ].find((element) => element.textContent?.trim().startsWith(startsWith));
  if (!found) throw new Error(`No tab "${startsWith}"`);
  return found;
}

const press = (label: string, index = 0) =>
  act(async () => {
    findButton(label, index).click();
  });

const openTab = (startsWith: string) =>
  act(async () => {
    findTab(startsWith).click();
  });

function stubActions(patch: Partial<TrendActions> = {}): TrendActions {
  return {
    loadWatchlist: vi.fn(async () => ({
      watchlist: trendWatchlist,
      error: null,
    })),
    discoverSources: vi.fn(async () => ({
      result: {
        added: 0,
        sources: [],
        maxSources: 15,
        remainingSlots: 15,
      },
      error: null,
    })),
    addSource: vi.fn(async () => ({
      source: trendWatchlist.sources[0] ?? null,
      error: null,
    })),
    removeSource: vi.fn(async (sourceId: string) => ({
      removedId: sourceId,
      error: null,
    })),
    loadBreakouts: vi.fn(async () => ({
      data: trendBreakouts,
      error: null,
    })),
    loadPost: vi.fn(async () => ({
      post: trendPostDetail,
      error: null,
    })),
    refresh: vi.fn(async () => ({
      summary: trendRefreshSummary,
      error: null,
    })),
    ...patch,
  };
}

function render(actions: TrendActions, compose = vi.fn()) {
  return act(async () =>
    root.render(
      <TrendsPage
        overview={cmoOverview({ businessName: "Acme Rockets" })}
        actions={actions}
        compose={compose}
      />,
    ),
  );
}

describe("TrendsPage", () => {
  it("shows a skeleton while loading, then renders tabs, rising formats, editorial breakouts and watchlist", async () => {
    let finishWatchlist: () => void = () => {};
    let finishBreakouts: () => void = () => {};
    await render(
      stubActions({
        loadWatchlist: () =>
          new Promise((resolve) => {
            finishWatchlist = () =>
              resolve({ watchlist: trendWatchlist, error: null });
          }),
        loadBreakouts: () =>
          new Promise((resolve) => {
            finishBreakouts = () =>
              resolve({ data: trendBreakouts, error: null });
          }),
      }),
    );

    expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(text()).toContain("Loading what's working");

    await act(async () => {
      finishWatchlist();
      finishBreakouts();
    });

    expect(container.querySelector("[aria-busy='true']")).toBeNull();
    expect(findTab("What's working").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(findTab("Watched accounts").getAttribute("aria-selected")).toBe(
      "false",
    );
    expect(findTab("Watched accounts").textContent).toContain("3 / 15");

    expect(text()).toContain("Rising formats");
    expect(text()).toContain("4 accounts");
    expect(text()).toContain("Rising 3.0x");
    expect(text()).toContain("Split-screen stopwatch proving a faster setup");
    expect(text()).toContain("3.4x usual");
    expect(text()).toContain("45d active ad");
    // Watchlist management stays tucked behind the Watched accounts tab.
    expect(container.querySelector(".trend-form")).toBeNull();

    // External post links use safe noopener noreferrer.
    const postLinks = [...container.querySelectorAll(".trend-card a")];
    expect(postLinks.length).toBeGreaterThan(0);
    for (const link of postLinks) {
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.getAttribute("target")).toBe("_blank");
    }

    // Switching to Watched accounts shows the calm list and inline add form.
    await openTab("Watched accounts");
    expect(findTab("Watched accounts").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(text()).toContain("3 / 15 watched accounts · 12 slots left");
    expect(text()).toContain("Category creator");
    expect(text()).toContain("Competitor");
    expect(text()).toContain("Curated");
    expect(container.querySelector(".trend-form")).not.toBeNull();
  });

  it("supports keyboard navigation across the tablist and #trend-watchlist deep-link focus", async () => {
    await render(stubActions());

    const feedTab = findTab("What's working");
    const watchlistTab = findTab("Watched accounts");
    expect(feedTab.getAttribute("tabindex")).toBe("0");
    expect(watchlistTab.getAttribute("tabindex")).toBe("-1");

    await act(async () => {
      feedTab.focus();
      feedTab.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(watchlistTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(watchlistTab);

    await act(async () => {
      watchlistTab.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    });
    expect(feedTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(feedTab);

    // Clicking the top Watchlist link switches tabs and focuses the handle input.
    const jumpLink = container.querySelector<HTMLAnchorElement>(
      'a[href="#trend-watchlist"]',
    );
    expect(jumpLink).not.toBeNull();
    await act(async () => {
      jumpLink?.click();
    });
    expect(findTab("Watched accounts").getAttribute("aria-selected")).toBe(
      "true",
    );
    const input =
      container.querySelector<HTMLInputElement>(".trend-form input");
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);

    // Direct URL hash deep-link on mount opens the Watchlist tab and focuses input.
    await act(async () => root.unmount());
    window.history.replaceState(null, "", "/trends#trend-watchlist");
    root = createRoot(container);
    await render(stubActions());
    expect(findTab("Watched accounts").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(document.activeElement).toBe(
      container.querySelector<HTMLInputElement>(".trend-form input"),
    );
  });

  it("filters by platform and time window via loadBreakouts", async () => {
    const loadBreakouts = vi.fn(async () => ({
      data: trendBreakouts,
      error: null,
    }));
    await render(stubActions({ loadBreakouts }));

    expect(loadBreakouts).toHaveBeenLastCalledWith({
      platform: undefined,
      windowDays: 14,
    });

    await press("TikTok");
    expect(loadBreakouts).toHaveBeenLastCalledWith({
      platform: "tiktok",
      windowDays: 14,
    });
    expect(findButton("TikTok").getAttribute("aria-pressed")).toBe("true");

    await press("30d");
    expect(loadBreakouts).toHaveBeenLastCalledWith({
      platform: "tiktok",
      windowDays: 30,
    });
    expect(findButton("30d").getAttribute("aria-pressed")).toBe("true");
  });

  it("opens the detail inspection drawer on Inspect and loads full caption and transcript on demand", async () => {
    const loadPost = vi.fn(async () => ({
      post: trendPostDetail,
      error: null,
    }));
    const compose = vi.fn<(text: string) => void>();
    await render(stubActions({ loadPost }), compose);

    expect(loadPost).not.toHaveBeenCalled();
    expect(container.querySelector("dialog")).toBeNull();

    await press("Inspect", 0);

    expect(loadPost).toHaveBeenCalledWith(trendBreakouts.breakouts[0].id);
    const dialog = container.querySelector("dialog");
    expect(dialog).not.toBeNull();
    expect(dialog?.open).toBe(true);
    expect(dialog?.textContent).toContain("How it unfolds");
    expect(dialog?.textContent).toContain("What's on screen");
    expect(dialog?.textContent).toContain("Closing prompt");
    expect(dialog?.textContent).toContain("Watch the timer on both sides.");

    // Triggering "Use in next month's strategy" from the drawer calls compose and closes it.
    await press("Use in next month's strategy", 0);
    expect(compose).toHaveBeenCalledTimes(1);
    const strategyPrompt = compose.mock.calls[0]?.[0];
    expect(strategyPrompt).toContain("next monthly strategy");
    expect(strategyPrompt).toContain(trendBreakouts.breakouts[0].id);
    expect(container.querySelector("dialog")).toBeNull();
  });

  it("opens Cuso chat with a prefilled adaptation prompt on 1-click Adapt using secondary buttons", async () => {
    const compose = vi.fn<(text: string) => void>();
    await render(stubActions(), compose);

    const adaptButtons = [...container.querySelectorAll("button")].filter(
      (element) => element.textContent?.trim() === "Adapt with Cuso",
    );
    expect(adaptButtons.length).toBeGreaterThan(0);
    for (const button of adaptButtons) {
      expect(button.classList.contains("button-secondary")).toBe(true);
    }

    await press("Adapt with Cuso", 0);

    expect(compose).toHaveBeenCalledTimes(1);
    const prompt = compose.mock.calls[0]?.[0];
    expect(prompt).toBeDefined();
    expect(prompt).toContain("Split-screen stopwatch proving a faster setup");
    expect(prompt).toContain("@rocketbuilders");
    expect(prompt).toContain("Acme Rockets");
    expect(prompt).toContain("never copy their wording or claims");
  });

  it("filters breakout posts when clicking a Rising format tile and clears on second tap or Clear format filter", async () => {
    await render(stubActions());

    const formatTiles = [
      ...container.querySelectorAll<HTMLButtonElement>(
        "button.trend-rising-item",
      ),
    ];
    expect(formatTiles.length).toBeGreaterThanOrEqual(2);
    expect(container.querySelectorAll("article.trend-card")).toHaveLength(2);

    await act(async () => {
      formatTiles[0]?.click();
    });

    expect(formatTiles[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(formatTiles[1]?.getAttribute("aria-pressed")).toBe("false");
    expect(text()).toContain("Showing Split screen on TikTok");
    expect(container.querySelectorAll("article.trend-card")).toHaveLength(1);
    expect(text()).toContain("@rocketbuilders");
    expect(text()).not.toContain("@growthstudio");

    // Clicking the active tile again clears the format filter cleanly.
    await act(async () => {
      formatTiles[0]?.click();
    });

    expect(formatTiles[0]?.getAttribute("aria-pressed")).toBe("false");
    expect(text()).not.toContain("Clear format filter");
    expect(container.querySelectorAll("article.trend-card")).toHaveLength(2);

    // Selecting again and using Clear format filter also clears it.
    await act(async () => {
      formatTiles[0]?.click();
    });
    expect(container.querySelectorAll("article.trend-card")).toHaveLength(1);
    await press("Clear format filter", 0);
    expect(container.querySelectorAll("article.trend-card")).toHaveLength(2);
  });

  it("keeps multi-niche rising formats with identical format and hook distinct and focuses the platform filter", async () => {
    const firstFormat = trendBreakouts.risingFormats[0];
    if (!firstFormat) throw new Error("Missing rising format fixture");
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    try {
      const loadBreakouts = vi.fn<TrendActions["loadBreakouts"]>(async () => ({
        data: {
          ...trendBreakouts,
          risingFormats: [
            firstFormat,
            {
              ...firstFormat,
              nicheKey: "developer-tools",
            },
          ],
        },
        error: null,
      }));

      await render(stubActions({ loadBreakouts }));

      const formatTiles = [
        ...container.querySelectorAll<HTMLButtonElement>(
          "button.trend-rising-item",
        ),
      ];
      expect(formatTiles).toHaveLength(2);
      expect(consoleError).not.toHaveBeenCalled();

      await act(async () => {
        formatTiles[0]?.click();
      });

      expect(formatTiles[0]?.getAttribute("aria-pressed")).toBe("true");
      expect(formatTiles[1]?.getAttribute("aria-pressed")).toBe("false");
      expect(findButton("TikTok").getAttribute("aria-pressed")).toBe("true");
      expect(findButton("All").getAttribute("aria-pressed")).toBe("false");
      expect(loadBreakouts).toHaveBeenLastCalledWith({
        platform: "tiktok",
        windowDays: 14,
      });

      await act(async () => {
        formatTiles[1]?.click();
      });

      expect(formatTiles[0]?.getAttribute("aria-pressed")).toBe("false");
      expect(formatTiles[1]?.getAttribute("aria-pressed")).toBe("true");
    } finally {
      consoleError.mockRestore();
    }
  });

  it("adds and removes watched accounts and shows inline API errors on the Watched accounts tab", async () => {
    const addSource = vi
      .fn<TrendActions["addSource"]>()
      .mockResolvedValueOnce({
        source: null,
        error:
          "Enter a valid handle or profile link for the chosen network and try again.",
      })
      .mockResolvedValueOnce({
        source: trendWatchlist.sources[0],
        error: null,
      });
    const removeSource = vi.fn(async (id: string) => ({
      removedId: id,
      error: null,
    }));

    await render(stubActions({ addSource, removeSource }));
    await openTab("Watched accounts");

    const input =
      container.querySelector<HTMLInputElement>(".trend-form input");
    if (!input) throw new Error("No handle input");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "bad handle");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Add");
    expect(text()).toContain("valid handle or profile link");

    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "@newcreator");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Add");
    expect(addSource).toHaveBeenLastCalledWith({
      platform: "tiktok",
      handle: "@newcreator",
      role: "CATEGORY_CREATOR",
    });

    await press("Remove", 0);
    expect(removeSource).toHaveBeenCalledWith(trendWatchlist.sources[0].id);
  });

  it("disables the add form with a clear message when the 15-account cap is reached", async () => {
    const fullWatchlist: ProjectTrendWatchlist = {
      maxSources: 15,
      remainingSlots: 0,
      sources: Array.from({ length: 15 }, (_, index) => ({
        ...trendWatchlist.sources[0],
        id: `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
        account: {
          ...trendWatchlist.sources[0].account,
          id: `22222222-2222-4222-8222-${String(index).padStart(12, "0")}`,
          canonicalHandle: `creator_${index + 1}`,
        },
      })),
    };
    await render(
      stubActions({
        loadWatchlist: async () => ({ watchlist: fullWatchlist, error: null }),
      }),
    );

    await openTab("Watched accounts");

    expect(text()).toContain("15 / 15 watched accounts · 0 slots left");
    expect(text()).toContain("Watchlist limit reached (15 / 15");
    const submit = container.querySelector<HTMLButtonElement>(
      ".trend-form button[type='submit']",
    );
    expect(submit?.disabled).toBe(true);
    const input =
      container.querySelector<HTMLInputElement>(".trend-form input");
    expect(input?.disabled).toBe(true);
  });

  it("runs manual refresh and displays summary feedback", async () => {
    const refresh = vi.fn(async () => ({
      summary: trendRefreshSummary,
      error: null,
    }));
    const loadBreakouts = vi.fn(async () => ({
      data: trendBreakouts,
      error: null,
    }));
    await render(stubActions({ refresh, loadBreakouts }));

    await press("Refresh");

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(text()).toContain(
      "Checked 2 accounts, found 1 breakout post (1 account skipped on cooldown).",
    );
    expect(loadBreakouts).toHaveBeenCalledTimes(2);
  });

  it("auto-discovers accounts once when the watchlist loads empty and refreshes if accounts were added", async () => {
    const loadWatchlist = vi
      .fn<TrendActions["loadWatchlist"]>()
      .mockResolvedValueOnce({
        watchlist: emptyTrendWatchlist,
        error: null,
      })
      .mockResolvedValue({
        watchlist: trendWatchlist,
        error: null,
      });
    const discoverSources = vi.fn<TrendActions["discoverSources"]>(
      async () => ({
        result: {
          added: 3,
          sources: trendWatchlist.sources,
          maxSources: 15,
          remainingSlots: 12,
        },
        error: null,
      }),
    );
    const refresh = vi.fn<TrendActions["refresh"]>(async () => ({
      summary: trendRefreshSummary,
      error: null,
    }));

    await render(
      stubActions({
        loadWatchlist,
        discoverSources,
        refresh,
        loadBreakouts: async () => ({
          data: emptyTrendBreakouts,
          error: null,
        }),
      }),
    );

    expect(discoverSources).toHaveBeenCalledTimes(1);
    expect(discoverSources).toHaveBeenCalledWith({ onlyIfNeverSeeded: true });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(text()).toContain("Cuso added 3 accounts in your market.");
    expect(findTab("Watched accounts").textContent).toContain("3 / 15");
  });

  it("renders a clean empty state with Find accounts and Add an account jump when no accounts are watched", async () => {
    const discoverSources = vi.fn<TrendActions["discoverSources"]>(
      async () => ({
        result: {
          added: 0,
          sources: [],
          maxSources: 15,
          remainingSlots: 15,
        },
        error: null,
      }),
    );

    await render(
      stubActions({
        discoverSources,
        loadWatchlist: async () => ({
          watchlist: emptyTrendWatchlist,
          error: null,
        }),
        loadBreakouts: async () => ({
          data: emptyTrendBreakouts,
          error: null,
        }),
      }),
    );

    expect(discoverSources).toHaveBeenCalledWith({ onlyIfNeverSeeded: true });
    expect(text()).toContain("No accounts watched yet.");
    expect(text()).toContain("Cuso watches accounts in your market for you");
    expect(text()).not.toContain("Rising formats");
    expect(findTab("Watched accounts").textContent).toContain("0 / 15");

    await press("Find accounts", 0);
    expect(discoverSources).toHaveBeenLastCalledWith({
      onlyIfNeverSeeded: false,
    });

    await press("Add an account", 0);
    expect(findTab("Watched accounts").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(text()).toContain("0 / 15 watched accounts · 15 slots left");
    expect(document.activeElement).toBe(
      container.querySelector<HTMLInputElement>(".trend-form input"),
    );

    await press("Find accounts for my market", 0);
    expect(discoverSources).toHaveBeenLastCalledWith({
      onlyIfNeverSeeded: false,
    });
  });

  it("shows API refusal errors cleanly and supports retry", async () => {
    const loadBreakouts = vi
      .fn<TrendActions["loadBreakouts"]>()
      .mockResolvedValueOnce({
        data: null,
        error:
          "What's working is only available on the live network, not on Preprod.",
      })
      .mockResolvedValueOnce({
        data: trendBreakouts,
        error: null,
      });
    await render(stubActions({ loadBreakouts }));

    expect(text()).toContain("not on Preprod");
    await press("Try again");
    expect(text()).toContain("Split-screen stopwatch proving a faster setup");
  });

  it("keeps the loading skeleton visible across staggered parallel initial loads", async () => {
    let finishWatchlist: () => void = () => {};
    let finishBreakouts: () => void = () => {};
    await render(
      stubActions({
        loadWatchlist: () =>
          new Promise((resolve) => {
            finishWatchlist = () =>
              resolve({ watchlist: trendWatchlist, error: null });
          }),
        loadBreakouts: () =>
          new Promise((resolve) => {
            finishBreakouts = () =>
              resolve({ data: trendBreakouts, error: null });
          }),
      }),
    );

    // Watchlist resolves first: breakouts still in flight -> no empty-state flash.
    await act(async () => {
      finishWatchlist();
    });
    expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(text()).not.toContain("Watch accounts to spot repeatable formats");

    await act(async () => {
      finishBreakouts();
    });
    expect(container.querySelector("[aria-busy='true']")).toBeNull();
    expect(text()).toContain("Split-screen stopwatch proving a faster setup");

    // Reverse order: breakouts resolves first while watchlist is still in flight -> no 0/15 flash.
    let finishWatchlist2: () => void = () => {};
    let finishBreakouts2: () => void = () => {};
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(
      stubActions({
        loadWatchlist: () =>
          new Promise((resolve) => {
            finishWatchlist2 = () =>
              resolve({ watchlist: trendWatchlist, error: null });
          }),
        loadBreakouts: () =>
          new Promise((resolve) => {
            finishBreakouts2 = () =>
              resolve({ data: trendBreakouts, error: null });
          }),
      }),
    );

    await act(async () => {
      finishBreakouts2();
    });
    expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(text()).not.toContain("0 / 15");

    await act(async () => {
      finishWatchlist2();
    });
    expect(container.querySelector("[aria-busy='true']")).toBeNull();
    expect(findTab("Watched accounts").textContent).toContain("3 / 15");
  });

  it("clears the updating filters status if a filter reload rejects", async () => {
    const loadBreakouts = vi
      .fn<TrendActions["loadBreakouts"]>()
      .mockResolvedValueOnce({ data: trendBreakouts, error: null })
      .mockRejectedValueOnce(new Error("network down"));

    await render(stubActions({ loadBreakouts }));
    expect(text()).toContain("Split-screen stopwatch proving a faster setup");

    await press("TikTok");
    expect(text()).toContain("Breakout posts did not load");
    expect(text()).not.toContain("Updating breakout posts");
  });

  it("renders an error PageLead and hides fake 0/15 slots and add form on initial load failure", async () => {
    const loadWatchlist = vi
      .fn<TrendActions["loadWatchlist"]>()
      .mockResolvedValueOnce({
        watchlist: null,
        error: "Could not load your watched accounts. Try again.",
      })
      .mockResolvedValueOnce({
        watchlist: trendWatchlist,
        error: null,
      });
    const loadBreakouts = vi
      .fn<TrendActions["loadBreakouts"]>()
      .mockResolvedValueOnce({
        data: null,
        error: "Could not load what's working right now. Try again.",
      })
      .mockResolvedValueOnce({
        data: trendBreakouts,
        error: null,
      });

    await render(stubActions({ loadWatchlist, loadBreakouts }));

    expect(text()).toContain("What's working did not load.");
    expect(text()).not.toContain("0 / 15");
    expect(container.querySelector(".trend-form")).toBeNull();

    await press("Try again");
    await openTab("Watched accounts");
    expect(text()).toContain("3 / 15 watched accounts");
    expect(container.querySelector(".trend-form")).not.toBeNull();

    // Watchlist-only failure hides 0 / 15 counter and Add form while keeping breakouts visible.
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(
      stubActions({
        loadWatchlist: async () => ({
          watchlist: null,
          error: "Could not load your watched accounts. Try again.",
        }),
      }),
    );
    expect(text()).toContain("Split-screen stopwatch proving a faster setup");
    expect(text()).toContain(
      "Could not load your watched accounts. Try again.",
    );
    expect(text()).not.toContain("0 / 15");
    await openTab("Watched accounts");
    expect(container.querySelector(".trend-form")).toBeNull();
  });

  it("retries failed detail loads inside the inspection drawer and resets detail after Refresh", async () => {
    const loadPost = vi
      .fn<TrendActions["loadPost"]>()
      .mockResolvedValueOnce({
        post: null,
        error: "Could not load the full post details. Try again.",
      })
      .mockResolvedValueOnce({
        post: trendPostDetail,
        error: null,
      });

    await render(stubActions({ loadPost }));

    await press("Inspect", 0);
    expect(text()).toContain(
      "Could not load the full post details. Try again.",
    );
    expect(loadPost).toHaveBeenCalledTimes(1);

    await press("Try again");
    expect(loadPost).toHaveBeenCalledTimes(2);
    expect(text()).toContain("Watch the timer on both sides.");

    // Refresh reloads breakouts and closes/resets the inspection drawer cleanly.
    await press("Refresh");
    expect(container.querySelector("dialog")).toBeNull();
    expect(text()).not.toContain("Watch the timer on both sides.");
  });

  it("blocks duplicate concurrent Add and Remove submissions at runtime", async () => {
    let finishAdd: () => void = () => {};
    const addSource = vi.fn(
      () =>
        new Promise<{
          source: (typeof trendWatchlist.sources)[number] | null;
          error: string | null;
        }>((resolve) => {
          finishAdd = () =>
            resolve({ source: trendWatchlist.sources[0] ?? null, error: null });
        }),
    );
    let finishRemove: () => void = () => {};
    const removeSource = vi.fn(
      (sourceId: string) =>
        new Promise<{ removedId: string | null; error: string | null }>(
          (resolve) => {
            finishRemove = () => resolve({ removedId: sourceId, error: null });
          },
        ),
    );
    await render(stubActions({ addSource, removeSource }));
    await openTab("Watched accounts");

    const input =
      container.querySelector<HTMLInputElement>(".trend-form input");
    const form = container.querySelector<HTMLFormElement>(".trend-form");
    if (!input || !form) throw new Error("Missing watchlist form");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "@doubleclick");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const addBtn = findButton("Add");
    await act(async () => {
      addBtn.click();
      addBtn.click();
    });
    expect(addSource).toHaveBeenCalledTimes(1);
    await act(async () => {
      finishAdd();
    });

    const removeBtn = findButton("Remove", 0);
    await act(async () => {
      removeBtn.click();
      removeBtn.click();
    });
    expect(removeSource).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishRemove();
    });
  });

  it("switches between All trends, Across networks, and In your market lenses and labels global breakouts", async () => {
    const globalBreakout = {
      ...trendBreakouts.breakouts[0]!,
      id: "99999999-9999-4999-8999-000000000099",
      sourceScope: "global_platform" as const,
      platform: "tiktok" as const,
    };
    const loadBreakouts = vi.fn(async () => ({
      data: {
        ...trendBreakouts,
        breakouts: [globalBreakout],
      },
      error: null,
    }));

    await render(stubActions({ loadBreakouts }));

    expect(text()).toContain("Across TikTok");
    await press("Across networks");
    expect(loadBreakouts).toHaveBeenLastCalledWith({
      platform: undefined,
      windowDays: 14,
      scope: "global",
    });

    await press("In your market");
    expect(loadBreakouts).toHaveBeenLastCalledWith({
      platform: undefined,
      windowDays: 14,
      scope: "market",
    });

    await press("All trends");
    expect(loadBreakouts).toHaveBeenLastCalledWith({
      platform: undefined,
      windowDays: 14,
    });
  });
});

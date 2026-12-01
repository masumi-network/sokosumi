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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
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

const press = (label: string, index = 0) =>
  act(async () => {
    findButton(label, index).click();
  });

function stubActions(patch: Partial<TrendActions> = {}): TrendActions {
  return {
    loadWatchlist: vi.fn(async () => ({
      watchlist: trendWatchlist,
      error: null,
    })),
    addSource: vi.fn(async () => ({
      source: trendWatchlist.sources[0] ?? null,
      watchlist: trendWatchlist,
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
  it("shows a skeleton while loading, then renders rising formats, breakouts and watchlist", async () => {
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
    expect(text()).toContain("Rising formats");
    expect(text()).toContain("4 accounts");
    expect(text()).toContain("Rising 3.0x");
    expect(text()).toContain("Split-screen stopwatch proving a faster setup");
    expect(text()).toContain("3.4x usual");
    expect(text()).toContain("45d active ad");
    expect(text()).toContain("3 / 15 watched accounts · 12 slots left");
    expect(text()).toContain("Category creator");
    expect(text()).toContain("Competitor");
    expect(text()).toContain("Curated");

    // External post links use safe noopener noreferrer.
    const postLinks = [...container.querySelectorAll(".trend-card a")];
    expect(postLinks.length).toBeGreaterThan(0);
    for (const link of postLinks) {
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.getAttribute("target")).toBe("_blank");
    }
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

  it("expands breakdown steps and loads full post caption and transcript on demand", async () => {
    const loadPost = vi.fn(async () => ({
      post: trendPostDetail,
      error: null,
    }));
    await render(stubActions({ loadPost }));

    expect(loadPost).not.toHaveBeenCalled();
    expect(text()).not.toContain("How it unfolds");

    await press("Show format breakdown", 0);

    expect(loadPost).toHaveBeenCalledWith(trendBreakouts.breakouts[0].id);
    expect(text()).toContain("How it unfolds");
    expect(text()).toContain("What's on screen");
    expect(text()).toContain("Closing prompt");
    expect(text()).toContain("Watch the timer on both sides.");
  });

  it("opens Cuso chat with a prefilled adaptation prompt on 1-click Adapt", async () => {
    const compose = vi.fn();
    await render(stubActions(), compose);

    await press("Adapt this with Cuso", 0);

    expect(compose).toHaveBeenCalledTimes(1);
    const prompt = compose.mock.calls[0]?.[0] as string;
    expect(prompt).toContain("Split-screen stopwatch proving a faster setup");
    expect(prompt).toContain("@rocketbuilders");
    expect(prompt).toContain("Acme Rockets");
    expect(prompt).toContain("never copy their wording or claims");
  });

  it("adds and removes watched accounts and shows inline API errors", async () => {
    const addSource = vi
      .fn<TrendActions["addSource"]>()
      .mockResolvedValueOnce({
        source: null,
        watchlist: null,
        error:
          "Enter a valid handle or profile link for the chosen network and try again.",
      })
      .mockResolvedValueOnce({
        source: trendWatchlist.sources[0],
        watchlist: trendWatchlist,
        error: null,
      });
    const removeSource = vi.fn(async (id: string) => ({
      removedId: id,
      error: null,
    }));

    await render(stubActions({ addSource, removeSource }));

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
    await press("Add account");
    expect(text()).toContain("valid handle or profile link");

    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "@newcreator");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Add account");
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

  it("renders a clean empty state when no accounts are watched", async () => {
    await render(
      stubActions({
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

    expect(text()).toContain("No accounts watched yet.");
    expect(text()).toContain("Add up to 15 accounts");
    expect(text()).not.toContain("Rising formats");
    expect(text()).toContain("0 / 15 watched accounts · 15 slots left");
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
});

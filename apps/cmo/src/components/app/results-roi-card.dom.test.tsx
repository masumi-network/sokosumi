// @vitest-environment happy-dom

import type { CmoResults } from "@sokosumi/core-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ResultsRoiCard } from "./results-roi-card";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const populated: CmoResults = {
  windowDays: 28,
  social: {
    publishedPosts: 6,
    measuredPosts: 4,
    totalViews: 12400,
    totalReactions: 315,
    totalClicks: 92,
    byNetwork: [
      {
        provider: "linkedin",
        publishedPosts: 4,
        measuredPosts: 3,
        views: 8400,
        reactions: 215,
        clicks: 70,
      },
      {
        provider: "x",
        publishedPosts: 2,
        measuredPosts: 1,
        views: 4000,
        reactions: 100,
        clicks: 22,
      },
    ],
    topPosts: [
      {
        id: "post-1",
        provider: "linkedin",
        title: "Why founders automate distribution",
        publishedAt: new Date("2026-11-18T09:00:00Z"),
        views: 5200,
        reactions: 140,
        clicks: 44,
        signups: 3,
        revenue: 39.95,
        currency: "EUR",
      },
    ],
  },
  search: {
    from: "2026-10-23",
    to: "2026-11-20",
    clicks: 412,
    views: 9850,
    previousClicks: 310,
    previousViews: 7400,
    observedAt: new Date("2026-11-20T06:00:00Z"),
  },
};

describe("ResultsRoiCard", () => {
  it("renders 28-day social and search numbers in plain founder language", async () => {
    await act(async () => {
      root.render(
        <ResultsRoiCard
          projectId="project-1"
          trackingConnected
          loadResults={async () => populated}
          fallback={<p>Waiting fallback</p>}
        />,
      );
    });

    const text = host.textContent ?? "";
    expect(text).toContain("Your last 28 days");
    expect(text).toContain("Post clicks");
    expect(text).toContain("44 clicks");
    expect(text).toContain("3 signups");
    expect(text).toContain("EUR 39.95 in revenue");
    expect(text).toContain("12,400");
    expect(text).toContain("315");
    expect(text).toContain("412");
    expect(text).toContain("+102 (+33%) vs previous 28 days");
    expect(text).toContain("9,850");
    expect(text).toContain("Why founders automate distribution");
    expect(text).not.toContain("Waiting fallback");
    expect(text.toLowerCase()).not.toContain("impressions");
    expect(text.toLowerCase()).not.toContain("engagements");
  });

  it("keeps missing views and reactions distinct from zero clicks", async () => {
    const social = {
      ...populated.social,
      totalViews: null,
      totalReactions: null,
      totalClicks: 0,
      byNetwork: [],
      topPosts: [
        {
          ...populated.social.topPosts[0]!,
          views: null,
          reactions: null,
          clicks: 0,
          signups: undefined,
          revenue: undefined,
        },
      ],
    };
    await act(async () => {
      root.render(
        <ResultsRoiCard
          projectId="one"
          trackingConnected={false}
          loadResults={async () => ({ windowDays: 28, social, search: null })}
          fallback={null}
        />,
      );
    });
    expect(host.textContent).toContain("0 clicks");
    expect(host.textContent).toContain("tracking is not connected");
    expect(host.textContent).not.toMatch(/0 views|0 reactions|Post views/);
  });
  it("keeps the previous trend on failure and a way back after an empty retry", async () => {
    const loadResults = vi
      .fn()
      .mockResolvedValueOnce(populated)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({
        ...populated,
        social: { ...populated.social, measuredPosts: 0 },
        search: null,
      })
      .mockResolvedValueOnce(populated);
    await act(async () =>
      root.render(
        <ResultsRoiCard
          projectId="p"
          loadResults={loadResults}
          fallback={null}
        />,
      ),
    );
    const pick = (label: string) =>
      [...host.querySelectorAll("button")].find(
        (button) => button.textContent === label,
      );
    await act(async () => pick("30d")?.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("30");
    expect(pick("90d")?.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain("Your last 28 days");
    await act(async () => pick("Try again")?.click());
    expect(loadResults).toHaveBeenLastCalledWith(30);
    expect(host.textContent).toContain("No results in the last 30 days.");
    await act(async () => pick("90d")?.click());
    expect(loadResults).toHaveBeenLastCalledWith(90);
    expect(host.textContent).toContain("Your last 28 days");
  });

  it("renders the fallback card when no real numbers exist yet", async () => {
    await act(async () => {
      root.render(
        <ResultsRoiCard
          projectId="project-1"
          loadResults={async () => ({
            windowDays: 28,
            social: {
              publishedPosts: 2,
              measuredPosts: 0,
              totalViews: 0,
              totalReactions: 0,
              totalClicks: null,
              byNetwork: [],
              topPosts: [],
            },
            search: null,
          })}
          fallback={<p>Waiting fallback</p>}
        />,
      );
    });

    expect(host.textContent).toContain("Waiting fallback");
    expect(host.textContent).not.toContain("Your last 28 days");
  });

  it("shows an error notice instead of falsely claiming no numbers when loading fails", async () => {
    await act(async () => {
      root.render(
        <ResultsRoiCard
          projectId="project-1"
          loadResults={async () => {
            throw new Error("Core unreachable");
          }}
          fallback={<p>Waiting fallback</p>}
        />,
      );
    });

    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not load your 28-day numbers right now.",
    );
    expect(host.textContent).not.toContain("Waiting fallback");
  });

  it("resets immediately to loading when projectId changes and drops stale resolutions", async () => {
    const first = Promise.withResolvers<CmoResults | null>();
    const second = Promise.withResolvers<CmoResults | null>();
    const loadResults = vi
      .fn<() => Promise<CmoResults | null>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    await act(async () => {
      root.render(
        <ResultsRoiCard
          projectId="project-1"
          loadResults={loadResults}
          fallback={<p>Waiting fallback</p>}
        />,
      );
    });
    expect(host.textContent).toContain("Loading your views and clicks");

    await act(async () => {
      first.resolve(populated);
      await Promise.resolve();
    });
    expect(host.textContent).toContain("12,400");

    await act(async () => {
      root.render(
        <ResultsRoiCard
          projectId="project-2"
          loadResults={loadResults}
          fallback={<p>Waiting fallback</p>}
        />,
      );
    });
    expect(host.textContent).toContain("Loading your views and clicks");
    expect(host.textContent).not.toContain("12,400");

    await act(async () => {
      second.resolve(null);
      await Promise.resolve();
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not load your 28-day numbers right now.",
    );
  });

  it("renders the fallback directly when loadResults is omitted", async () => {
    await act(async () => {
      root.render(
        <ResultsRoiCard
          projectId="project-1"
          fallback={<p>Waiting fallback</p>}
        />,
      );
    });
    expect(host.textContent).toContain("Waiting fallback");
    expect(host.textContent).not.toContain("Loading your views and clicks");
  });

  it("renders the Before/After CMO.xyz trend chart, Followers KPI, metric & range pickers, and keyboard scrubber", async () => {
    const withSeries: CmoResults = {
      ...populated,
      cmoStartedAt: new Date("2026-11-10T00:00:00Z"),
      series: [
        {
          date: "2026-11-01",
          posts: 1,
          views: 600,
          reactions: 18,
          clicks: 5,
          followers: 1000,
        },
        {
          date: "2026-11-10",
          posts: 2,
          views: 2400,
          reactions: 82,
          clicks: 24,
          followers: 1120,
        },
        {
          date: "2026-11-18",
          posts: 3,
          views: 5200,
          reactions: 140,
          clicks: 44,
          followers: 1280,
        },
      ],
      followers: {
        current: 1280,
        delta: 280,
        baseline: {
          total: 1000,
          observedAt: new Date("2026-11-01T00:00:00Z"),
          basis: "measured",
        },
        byNetwork: [{ provider: "linkedin", current: 1280, delta: 280 }],
      },
      beforeAfter: {
        before: {
          days: 9,
          postsPerWeek: 0.8,
          avgViewsPerPost: 600,
          avgReactionsPerPost: 18,
          clicksPerWeek: 3.9,
        },
        after: {
          days: 9,
          postsPerWeek: 3.9,
          avgViewsPerPost: 3800,
          avgReactionsPerPost: 111,
          clicksPerWeek: 52.9,
        },
      },
    };
    const loadResults = vi.fn(async (_days?: 30 | 90) => withSeries);

    await act(async () => {
      root.render(
        <ResultsRoiCard
          projectId="project-chart"
          trackingConnected
          loadResults={loadResults}
          fallback={<p>Waiting fallback</p>}
        />,
      );
    });

    const text = host.textContent ?? "";
    expect(text).toContain("Before CMO.xyz");
    expect(text).toContain("After CMO.xyz");
    expect(text).toContain("Before vs after CMO.xyz");
    expect(text).toContain("Followers");
    expect(text).toContain("1,280");
    expect(text).toContain("+280 vs baseline");
    expect(host.querySelector(".trend-cutoff-line")).not.toBeNull();
    expect(host.querySelector(".trend-dot-latest")).not.toBeNull();

    // Keyboard scrubber moves from latest point (18 Nov) to previous (10 Nov)
    const frame = host.querySelector<HTMLDivElement>(".trend-plot-frame");
    expect(frame).not.toBeNull();
    await act(async () => {
      frame?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    });
    expect(host.querySelector(".trend-readout")?.textContent).toContain(
      "2,400 views",
    );

    // Switching metric chip to Followers updates readout
    const followersChip = [
      ...host.querySelectorAll<HTMLButtonElement>("button.chip"),
    ].find((btn) => btn.textContent === "Followers");
    await act(async () => {
      followersChip?.click();
    });
    expect(host.querySelector(".trend-readout")?.textContent).toContain(
      "1,280 followers",
    );

    // Switching range chip to 30d calls loadResults(30) and updates active range
    const range30 = [
      ...host.querySelectorAll<HTMLButtonElement>("button.chip"),
    ].find((btn) => btn.textContent === "30d");
    await act(async () => {
      range30?.click();
    });
    expect(loadResults).toHaveBeenCalledWith(30);
    expect(
      [...host.querySelectorAll<HTMLButtonElement>("button.chip")]
        .find((btn) => btn.textContent === "30d")
        ?.getAttribute("aria-pressed"),
    ).toBe("true");

    // Switching projectId resets active range back to 90d
    await act(async () => {
      root.render(
        <ResultsRoiCard
          projectId="p-other"
          trackingConnected
          loadResults={loadResults}
          fallback={<p>Waiting fallback</p>}
        />,
      );
    });
    expect(
      [...host.querySelectorAll<HTMLButtonElement>("button.chip")]
        .find((btn) => btn.textContent === "90d")
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("deduplicates y-axis ticks when max value is 1", async () => {
    const tinyResults: CmoResults = {
      ...populated,
      series: [
        {
          date: "2026-12-10",
          posts: 1,
          views: 0,
          reactions: null,
          clicks: null,
          followers: null,
        },
        {
          date: "2026-12-11",
          posts: 1,
          views: 1,
          reactions: null,
          clicks: null,
          followers: null,
        },
      ],
    };
    await act(async () => {
      root.render(
        <ResultsRoiCard
          projectId="p-tiny"
          trackingConnected
          loadResults={async () => tinyResults}
          fallback={<p>Waiting fallback</p>}
        />,
      );
    });

    const tickTexts = [...host.querySelectorAll("g > text.trend-axis.num")].map(
      (node) => node.textContent,
    );
    expect(tickTexts).toEqual(["0", "1"]);
  });
});

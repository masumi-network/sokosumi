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
});

// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { Activity, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fixtureActions } from "../../app/design-system/app/fixture-app";
import { overview } from "../../app/design-system/app/fixtures";
import type { PolledOverview } from "../../lib/month";
import { CmoApp, type CmoAppActions } from "./cmo-app";
import { preloadViewsInTurn } from "./view-chunks";

vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
beforeAll(async () => {
  await nextDynamicLoaded();
  await preloadViewsInTurn();
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(
  shown: CmoOverview,
  loadApp: CmoAppActions["loadApp"],
  monthRevision?: string,
  mode: "visible" | "hidden" = "visible",
) {
  act(() =>
    root.render(
      <Activity mode={mode}>
        <CmoApp
          overview={shown}
          monthRevision={monthRevision}
          messages={[]}
          name="Ada"
          email="ada@acme.io"
          initialView="calendar"
          actions={{ ...fixtureActions, loadApp }}
        />
      </Activity>,
    ),
  );
}

async function poll() {
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

/** The overview as a poll sends it while the page holds the month. */
function withoutMonth(revision: string): PolledOverview {
  const {
    strategy: _strategy,
    approvedStrategy: _approved,
    media: _media,
    postRevisions: _revisions,
    ...rest
  } = overview;
  return { ...rest, businessName: "Acme Rockets", monthRevision: revision };
}

it("names the month it holds and keeps showing it when the poll leaves it out", async () => {
  const loadApp = vi.fn(async () => ({
    overview: withoutMonth("r1"),
    messages: [],
    work: [],
  }));
  render(overview, loadApp, "r1");
  expect(host.textContent).toContain("Why we built it");

  await poll();
  await poll();

  expect(loadApp).toHaveBeenNthCalledWith(1, {
    view: "calendar",
    calendarRevision: "r1",
    updatesRevision: undefined,
    brandBrainUpdatedAt: "2026-11-01T09:01:00.000Z",
  });
  expect(loadApp).toHaveBeenNthCalledWith(2, {
    view: "calendar",
    calendarRevision: "r1",
    updatesRevision: undefined,
    brandBrainUpdatedAt: "2026-11-01T09:01:00.000Z",
  });
  expect(host.textContent).toContain("Acme Rockets");
  expect(host.textContent).toContain("Why we built it");
});

it("asks for the whole month until it holds one it can name", async () => {
  const loadApp = vi.fn(async () => ({
    overview: { ...overview, monthRevision: "r2" },
    messages: [],
    work: [],
  }));
  render(overview, loadApp);

  await poll();
  await poll();

  expect(loadApp).toHaveBeenNthCalledWith(1, {
    view: "calendar",
    calendarRevision: undefined,
    updatesRevision: undefined,
    brandBrainUpdatedAt: "2026-11-01T09:01:00.000Z",
  });
  expect(loadApp).toHaveBeenNthCalledWith(2, {
    view: "calendar",
    calendarRevision: "r2",
    updatesRevision: undefined,
    brandBrainUpdatedAt: "2026-11-01T09:01:00.000Z",
  });
});

it("polls on the 4s cadence and on tab return, and stops when the app is hidden", async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("visible");
  const loadApp = vi.fn(async () => ({
    overview: null,
    messages: [],
    work: [],
  }));
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  render(overview, loadApp);
  await advance(3_999);
  expect(loadApp).not.toHaveBeenCalled();
  await advance(1);
  expect(loadApp).toHaveBeenCalledTimes(1);

  visibility.mockReturnValue("hidden");
  await advance(8_000);
  expect(loadApp).toHaveBeenCalledTimes(1);
  visibility.mockReturnValue("visible");
  await poll();
  expect(loadApp).toHaveBeenCalledTimes(2);

  render(overview, loadApp, undefined, "hidden");
  await advance(8_000);
  await poll();
  expect(loadApp).toHaveBeenCalledTimes(2);

  render(overview, loadApp);
  await advance(3_999);
  expect(loadApp).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(loadApp).toHaveBeenCalledTimes(3);
});

it("queues a view refresh requested during an in-flight poll instead of discarding it", async () => {
  let resolveFirst!: (value: {
    overview: PolledOverview;
    messages?: [];
    work?: [];
  }) => void;
  const loadApp = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    )
    .mockResolvedValueOnce({
      overview: {
        ...withoutMonth("r1"),
        updatesRevision: "u2",
      },
      messages: [],
      work: [],
    });

  render(overview, loadApp, "r1");

  // Start an in-flight poll on calendar.
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(loadApp).toHaveBeenCalledTimes(1);
  expect(loadApp).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ view: "calendar" }),
  );

  // Switch to Chat while the calendar poll is still in flight.
  const chatLink = Array.from(host.querySelectorAll("a, button")).find((el) =>
    el.textContent?.trim().startsWith("Chat"),
  );
  expect(chatLink).toBeTruthy();
  await act(async () => {
    chatLink?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

  // Resolve the first poll; the queued "chat" refresh must immediately run.
  await act(async () => {
    resolveFirst({ overview: withoutMonth("r1") });
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(loadApp).toHaveBeenCalledTimes(2);
  expect(loadApp).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ view: "chat" }),
  );
});

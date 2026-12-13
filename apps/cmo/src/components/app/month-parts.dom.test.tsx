// @vitest-environment happy-dom

import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { fixtureActions } from "../../app/design-system/app/fixture-app";
import { overview } from "../../app/design-system/app/fixtures";
import type { MonthParts, PolledOverview } from "../../lib/month";
import type { View } from "../../lib/views";
import { CmoApp, type CmoAppActions } from "./cmo-app";
import { LazyCmoApp } from "./cmo-app-entry";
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
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The overview cut as Core sends it in parts: the shell, then the rest. */
function inParts(): { shell: PolledOverview; parts: MonthParts } {
  const {
    strategy,
    approvedStrategy,
    strategyShort,
    strategyCalendarIncomplete,
    strategyVersions,
    media,
    postRevisions,
    updates,
    brandBrain,
    brandMedia: _brandMedia,
    upNext,
    production,
    ...shell
  } = overview;
  return {
    shell,
    parts: {
      strategy,
      approvedStrategy,
      strategyShort,
      strategyCalendarIncomplete,
      strategyVersions,
      media,
      postRevisions,
      updates,
      brandBrain,
      upNext,
      production,
      strategyVersion: overview.strategyVersion,
      brandBrainUpdatedAt: overview.brandBrainUpdatedAt,
      calendarRevision: "cal-1",
      monthRevision: "cal-1",
      updatesRevision: "upd-1",
    },
  };
}

function render(
  props: { overview: PolledOverview; month?: Promise<MonthParts> },
  view: View,
  actions: Partial<CmoAppActions> = {},
) {
  act(() =>
    root.render(
      <CmoApp
        {...props}
        messages={[]}
        name="Ada"
        email="ada@acme.io"
        initialView={view}
        actions={{ ...fixtureActions, ...actions }}
      />,
    ),
  );
}

function main(): string {
  return host.querySelector("main")?.textContent ?? "";
}

it("shows the frame at once and the calendar's loading state until the month is in", async () => {
  const { shell, parts } = inParts();
  let arrive: (parts: MonthParts) => void = () => undefined;
  const month = new Promise<MonthParts>((resolve) => {
    arrive = resolve;
  });
  const loadApp = vi.fn(fixtureActions.loadApp);
  render({ overview: shell, month }, "calendar", { loadApp });

  // The frame: the sidebar's pages and Cuso saying what he is doing.
  expect(host.querySelector("nav.side")?.textContent).toContain("Calendar");
  expect(host.textContent).toContain("Opening your month");
  expect(host.querySelector("main [aria-busy='true']")?.textContent).toBe(
    "Loading your calendar",
  );
  expect(main()).not.toContain("Why we built it");
  // Nothing is counted from the stand-ins: no "need you" badge, no poll.
  expect(host.querySelector(".count")).toBeNull();
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(loadApp).not.toHaveBeenCalled();

  await act(async () => arrive(parts));

  expect(main()).toContain("Why we built it");
  expect(host.textContent).not.toContain("Opening your month");
  expect(host.querySelector("main [aria-busy='true']")).toBeNull();
  // The next poll names the month the parts brought.
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(loadApp).toHaveBeenCalledWith(
    expect.objectContaining({
      calendarRevision: "cal-1",
      updatesRevision: "upd-1",
    }),
  );
});

it("says the calendar didn't load and loads it again on Try again", async () => {
  const { shell, parts } = inParts();
  const month = Promise.reject(new Error("Core is down"));
  const loadMonth = vi.fn(async () => parts);
  render({ overview: shell, month }, "calendar", { loadMonth });
  await act(async () => {
    await month.catch(() => undefined);
  });

  const alert = host.querySelector("main [role='alert']");
  expect(alert?.textContent).toContain("Your calendar didn't load.");
  const retry = [...(alert?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Try again",
  );
  await act(async () => retry?.click());

  expect(loadMonth).toHaveBeenCalledTimes(1);
  expect(main()).toContain("Why we built it");
  expect(host.querySelector("main [role='alert']")).toBeNull();
});

it.each<View>([
  "today",
  "chat",
  "calendar",
  "strategy",
  "brain",
  "results",
  "channels",
  "settings",
])(
  "shows %s as the whole overview shows it once the month is in",
  async (view) => {
    render({ overview }, view);
    // Both renders settle what their pages load themselves (TikTok's account).
    await act(async () => undefined);
    const whole = host.textContent;
    act(() => root.unmount());
    root = createRoot(host);

    const { shell, parts } = inParts();
    render({ overview: shell, month: Promise.resolve(parts) }, view);
    await act(async () => undefined);

    expect(host.textContent?.split(/(?=[A-Z])/)).toEqual(
      whole?.split(/(?=[A-Z])/),
    );
  },
);

describe("the app's entry", () => {
  // React reveals a resolved Suspense boundary after its fallback throttle.
  const revealed = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });

  async function renderEntry(month: Promise<MonthParts>, actions = {}) {
    const { shell } = inParts();
    // Awaited: a render that suspends only retries inside an awaited act.
    await act(async () =>
      root.render(
        <LazyCmoApp
          overview={shell}
          month={month}
          messages={[]}
          name="Ada"
          email="ada@acme.io"
          initialView="calendar"
          actions={{ ...fixtureActions, ...actions }}
        />,
      ),
    );
  }

  it("holds the frame while the month is on its way, then shows the whole app", async () => {
    const { parts } = inParts();
    let arrive: (parts: MonthParts) => void = () => undefined;
    await renderEntry(
      new Promise<MonthParts>((resolve) => {
        arrive = resolve;
      }),
    );
    expect(host.textContent).toContain("Opening your month");
    expect(main()).not.toContain("Why we built it");

    await act(async () => arrive(parts));
    await revealed();

    expect(main()).toContain("Why we built it");
    expect(host.textContent).not.toContain("Opening your month");
  });

  it("leaves the frame with Try again when the month failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { parts } = inParts();
    const month = Promise.reject(new Error("Core is down"));
    month.catch(() => undefined);
    const loadMonth = vi.fn(async () => parts);
    await renderEntry(month, { loadMonth });
    await revealed();

    const alert = host.querySelector("main [role='alert']");
    expect(alert?.textContent).toContain("Your calendar didn't load.");
    await act(async () => alert?.querySelector("button")?.click());

    expect(loadMonth).toHaveBeenCalledTimes(1);
    expect(main()).toContain("Why we built it");
  });
});

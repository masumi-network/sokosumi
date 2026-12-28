// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { fixtureActions } from "../../app/design-system/app/fixture-app";
import type { View } from "../../lib/views";
import {
  cmoOverview,
  cmoStrategy,
  cmoStrategyVersion,
} from "../../test-fixtures/cmo";
import { CmoApp } from "./cmo-app";
import { preloadViewsInTurn } from "./view-chunks";

// The app's pages load on their own chunks; here they are in before the first
// render, and warm, so a press opens its page in the same pass.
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
  vi.unstubAllGlobals();
});

const approved = cmoStrategyVersion(new Date("2026-11-01T09:00:00Z"));
const connectedChannel = {
  id: "c1",
  provider: "linkedin",
  handle: "acme",
  displayName: "Acme",
  status: "ACTIVE",
  personalProfile: false,
};

function render(
  overview: CmoOverview,
  loadApp?: () => Promise<{
    overview: CmoOverview | null;
    messages: [];
    work: [];
  }>,
  initialView: View = "results",
) {
  act(() =>
    root.render(
      <CmoApp
        overview={overview}
        messages={[]}
        name="Patrick"
        email="patrick@example.com"
        initialView={initialView}
        actions={{
          ...fixtureActions,
          ...(loadApp ? { loadApp } : {}),
        }}
      />,
    ),
  );
}

const production: CmoOverview["production"] = {
  state: "running",
  ready: 4,
  total: 10,
  written: 10,
  pictured: 2,
  needPictures: 4,
  finishedAt: null,
  pillars: null,
  level: "all_in",
  beyondPlan: [],
  parkedForChannel: [],
  withoutPicture: [],
  retryAt: null,
  writerFailed: false,
  floor: null,
};

function month(patch: Partial<CmoOverview["production"]>): CmoOverview {
  return cmoOverview({
    ...approved,
    channels: [connectedChannel],
    timeZone: "UTC",
    production: { ...production, ...patch },
  });
}

function go(page: string) {
  const link = [...host.querySelectorAll<HTMLAnchorElement>(".nav a")].find(
    (each) => each.textContent?.includes(page),
  );
  expect(link).toBeDefined();
  act(() => link?.click());
}

it("sits on top of every page, Today included, while the month is made, and opens the Calendar", () => {
  render(month({}), undefined, "today");
  expect(host.querySelector(".month-strip")?.textContent).toContain(
    "4 of 10 ready",
  );
  expect(
    host.querySelector(".today-month .month-status")?.textContent,
  ).toContain("Making visuals and videos");

  go("Results");
  const strip = host.querySelector(".month-strip[role='status']");
  expect(strip?.textContent).toContain("Making visuals and videos");
  expect(strip?.textContent).toContain("4 of 10 ready");
  expect(strip?.querySelector('[role="progressbar"]')).not.toBeNull();

  const see = [...(strip?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("See calendar"),
  );
  expect(see).toBeDefined();
  act(() => see?.click());
  expect(host.querySelector(".page-calendar")).not.toBeNull();
  // The strip carries the month on the Calendar too, without a link to itself.
  expect(host.querySelector(".month-strip")?.textContent).toContain(
    "Making visuals and videos",
  );
  expect(host.querySelector(".month-strip button")).toBeNull();
  expect(host.querySelector(".live-gen-inline")).toBeNull();

  go("Results");
  expect(host.querySelector(".month-strip")).not.toBeNull();
});

it("leaves once the month is made", async () => {
  let polled = month({});
  render(
    polled,
    async () => ({ overview: polled, messages: [], work: [] }),
    "results",
  );
  expect(host.querySelector(".month-strip")).not.toBeNull();

  polled = month({ state: "ready", ready: 10 });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  });
  expect(host.querySelector(".month-strip")).toBeNull();
});

it("leaves a stopped month to Today and the chat card, since the owner can't act on it", () => {
  render(
    month({
      state: "stuck",
      writerFailed: true,
      retryAt: new Date(Date.now() + 60_000).toISOString(),
    }),
    undefined,
    "results",
  );
  expect(host.querySelector(".month-strip")).toBeNull();
});

it("follows the approved strategy while a newer draft waits", () => {
  const newerDraft = cmoStrategyVersion(null);
  const overview = cmoOverview({
    ...newerDraft,
    channels: [connectedChannel],
    strategy: { ...cmoStrategy, summary: "Unapproved draft edit" },
    approvedStrategy: {
      ...cmoStrategy,
      channels: [
        { channel: "x", cadence: "4 a day" },
        { channel: "linkedin", cadence: "4 a week" },
      ],
      monthWriter: { state: "examples", attempts: 0 },
    },
    production: { ...production, state: "planning", ready: 0, total: 6 },
  });
  render(overview);
  const strip = host.querySelector(".month-strip");
  expect(strip?.textContent).toContain("Planning your month, topic by topic");
  expect(strip?.textContent).toContain("At least 128 posts");
});

it("says Scheduling, not Making visuals, when the only picture left was given up", () => {
  render(
    month({
      ready: 0,
      total: 2,
      written: 2,
      pictured: 0,
      needPictures: 1,
      withoutPicture: ["x-image-1"],
    }),
  );
  const strip = host.querySelector(".month-strip");
  expect(strip?.textContent).toContain("Scheduling your posts");
  expect(strip?.textContent).toContain("0 of 2 ready");
  expect(strip?.textContent).not.toContain("Making visuals");
});

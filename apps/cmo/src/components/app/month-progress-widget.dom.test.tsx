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
  loadState?: () => Promise<{ overview: CmoOverview | null; messages: [] }>,
  initialView: View = "chat",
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
          ...(loadState ? { loadState } : {}),
        }}
      />,
    ),
  );
}

it("stays hidden on Today and Calendar where inline progress is shown, works collapsed/expanded on other tabs, and hides when ready", async () => {
  const planning = cmoOverview({
    ...approved,
    channels: [connectedChannel],
    botStatus: "RUNNING",
    strategy: {
      ...cmoStrategy,
      channels: [
        { channel: "x", cadence: "6 a day" },
        { channel: "linkedin", cadence: "1 a day" },
      ],
      monthWriter: { state: "examples", attempts: 0 },
    },
    production: {
      state: "planning",
      ready: 0,
      total: 6,
      written: 0,
      pictured: 0,
      needPictures: 0,
      finishedAt: null,
      pillars: null,
      level: "all_in",
      beyondPlan: [],
      withoutPicture: [],
      retryAt: null,
      writerFailed: false,
      floor: null,
    },
  });
  let polledOverview: CmoOverview = planning;
  // Today renders the inline "This month" progress card cleanly without duplicating the top-right pill.
  render(
    planning,
    async () => ({ overview: polledOverview, messages: [] }),
    "today",
  );
  expect(host.querySelector(".today-month [role='status']")).not.toBeNull();
  expect(host.querySelector(".live-gen-wrap")).toBeNull();
  // Sidebar Cuso shows the active working pose, not the confused thinking pose.
  expect(
    host.querySelector(".side .cuso-poses")?.getAttribute("data-art"),
  ).toBe("researching");

  // Navigating to Chat shows the collapsed top-right pill without covering page CTAs.
  const chatLink = [...host.querySelectorAll<HTMLAnchorElement>(".nav a")].find(
    (link) => link.textContent?.includes("Chat"),
  );
  expect(chatLink).toBeDefined();
  act(() => chatLink?.click());

  expect(host.querySelector("aside.live-gen")).toBeNull();
  const initialPill = host.querySelector<HTMLButtonElement>(".live-gen-pill");
  expect(initialPill).not.toBeNull();
  expect(initialPill?.getAttribute("aria-expanded")).toBe("false");
  expect(initialPill?.textContent).toContain("Planning your month");

  // Expanding opens the full panel and moves focus onto the minimize toggle button.
  act(() => {
    initialPill?.focus();
    initialPill?.click();
  });
  const panel = host.querySelector("aside.live-gen");
  expect(panel).not.toBeNull();
  expect(panel?.getAttribute("role")).toBeNull();
  expect(panel?.querySelector('[aria-live="polite"]')).not.toBeNull();
  expect(panel?.textContent).toContain("Planning your month, topic by topic");
  expect(panel?.querySelector('[role="progressbar"]')).not.toBeNull();
  const toggle = host.querySelector<HTMLButtonElement>(".live-gen-toggle");
  expect(document.activeElement).toBe(toggle);

  // Navigating to Results preserves the top-right widget so collapse/expand focus works across non-inline views.
  const resultsLink = [
    ...host.querySelectorAll<HTMLAnchorElement>(".nav a"),
  ].find((link) => link.textContent?.includes("Results"));
  expect(resultsLink).toBeDefined();
  act(() => resultsLink?.click());
  const resultsToggle =
    host.querySelector<HTMLButtonElement>(".live-gen-toggle");
  act(() => {
    resultsToggle?.focus();
    resultsToggle?.click();
  });
  expect(host.querySelector(".live-gen")).toBeNull();
  const pill = host.querySelector<HTMLButtonElement>(".live-gen-pill");
  expect(pill?.textContent).toContain("Planning your month");
  expect(document.activeElement).toBe(pill);

  // Re-expanding brings the full panel back and moves focus onto the minimize toggle button.
  act(() => pill?.click());
  const nextToggle = host.querySelector<HTMLButtonElement>(".live-gen-toggle");
  expect(host.querySelector(".live-gen")).not.toBeNull();
  expect(document.activeElement).toBe(nextToggle);

  // Quick link to Calendar navigates cleanly and hands off to Calendar's inline banner without duplication.
  const calButton = [
    ...(host.querySelectorAll<HTMLButtonElement>(".live-gen button") ?? []),
  ].find((b) => b.textContent?.includes("Calendar"));
  expect(calButton).toBeDefined();
  act(() => calButton?.click());
  expect(host.querySelector(".page-calendar")).not.toBeNull();
  expect(
    host.querySelector(".page-calendar .live-gen-inline[role='status']"),
  ).not.toBeNull();
  expect(host.querySelector(".live-gen-wrap")).toBeNull();

  // Switch back to Results and poll into scheduling (connected text draft awaiting scheduling).
  const resultsAgain = [
    ...host.querySelectorAll<HTMLAnchorElement>(".nav a"),
  ].find((link) => link.textContent?.includes("Results"));
  act(() => resultsAgain?.click());
  act(() => host.querySelector<HTMLButtonElement>(".live-gen-pill")?.click());
  polledOverview = cmoOverview({
    ...approved,
    channels: [connectedChannel],
    botStatus: "RUNNING",
    strategy: {
      ...cmoStrategy,
      calendar: [
        {
          id: "t1",
          date: "2026-11-15",
          channel: "linkedin",
          format: "text",
          title: "Launch note",
          status: "draft",
          draft: "Ready words awaiting schedule.",
        },
      ],
    },
    production: {
      ...planning.production,
      state: "running",
      ready: 0,
      total: 1,
      written: 1,
      pictured: 0,
      needPictures: 0,
    },
  });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  });
  expect(host.querySelector(".live-gen")?.textContent).toContain(
    "Scheduling your posts",
  );
  expect(host.querySelector(".live-gen")?.textContent).toContain(
    "0 of 1 ready",
  );
  expect(host.querySelector(".live-gen")?.textContent).not.toContain(
    "Making visuals",
  );

  // Ready month hides the widget completely.
  polledOverview = cmoOverview({
    ...approved,
    channels: [connectedChannel],
    production: {
      ...planning.production,
      state: "ready",
      ready: 1,
      total: 1,
      written: 1,
    },
  });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  });
  expect(host.querySelector(".live-gen-wrap")).toBeNull();
});

it("keeps the live progress widget visible while an approved strategy produces even if a newer unapproved draft exists", () => {
  const newerDraft = cmoStrategyVersion(null);
  const overview = cmoOverview({
    ...newerDraft,
    channels: [connectedChannel],
    strategy: { ...cmoStrategy, summary: "Unapproved draft edit" },
    approvedStrategy: {
      ...cmoStrategy,
      channels: [
        { channel: "x", cadence: "6 a day" },
        { channel: "linkedin", cadence: "1 a day" },
      ],
      monthWriter: { state: "examples", attempts: 0 },
    },
    production: {
      state: "planning",
      ready: 0,
      total: 6,
      written: 0,
      pictured: 0,
      needPictures: 0,
      finishedAt: null,
      pillars: null,
      level: "all_in",
      beyondPlan: [],
      withoutPicture: [],
      retryAt: null,
      writerFailed: false,
      floor: null,
    },
  });
  render(overview);
  act(() => host.querySelector<HTMLButtonElement>(".live-gen-pill")?.click());
  expect(host.querySelector(".live-gen")?.textContent).toContain(
    "Planning your month, topic by topic",
  );
  expect(host.querySelector(".live-gen")?.textContent).toContain(
    "At least 196 posts",
  );
});

it("shows Scheduling instead of Making visuals when only an abandoned withoutPicture post needed media", () => {
  const overview = cmoOverview({
    ...approved,
    channels: [connectedChannel],
    botStatus: "RUNNING",
    production: {
      state: "running",
      ready: 0,
      total: 2,
      written: 2,
      pictured: 0,
      needPictures: 1,
      finishedAt: null,
      pillars: null,
      level: "all_in",
      beyondPlan: [],
      withoutPicture: ["x-image-1"],
      retryAt: null,
      writerFailed: false,
      floor: null,
    },
  });
  render(overview);
  act(() => host.querySelector<HTMLButtonElement>(".live-gen-pill")?.click());
  const panel = host.querySelector(".live-gen");
  expect(panel?.textContent).toContain("Scheduling your posts");
  expect(panel?.textContent).toContain("0 of 2 ready");
  expect(panel?.textContent).not.toContain("Making visuals");
});

it("keeps collapsed pill and expanded detail aligned when one picture is abandoned and another is still processing", () => {
  const overview = cmoOverview({
    ...approved,
    channels: [connectedChannel],
    botStatus: "RUNNING",
    production: {
      state: "running",
      ready: 0,
      total: 3,
      written: 3,
      pictured: 0,
      needPictures: 2,
      finishedAt: null,
      pillars: null,
      level: "all_in",
      beyondPlan: [],
      withoutPicture: ["x-image-1"],
      retryAt: null,
      writerFailed: false,
      floor: null,
    },
  });
  render(overview);
  expect(host.querySelector(".live-gen-pill")?.textContent).toContain(
    "Making visuals (0 of 1)",
  );

  act(() => host.querySelector<HTMLButtonElement>(".live-gen-pill")?.click());
  const panel = host.querySelector(".live-gen");
  expect(panel?.textContent).toContain("Pictures 0 of 1 · 1 without picture");
  expect(panel?.textContent).not.toContain("Pictures 0 of 2");
});

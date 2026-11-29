// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { fixtureActions } from "../../app/design-system/app/fixture-app";
import {
  cmoOverview,
  cmoStrategy,
  cmoStrategyVersion,
} from "../../test-fixtures/cmo";
import { CmoApp } from "./cmo-app";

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
) {
  act(() =>
    root.render(
      <CmoApp
        overview={overview}
        messages={[]}
        name="Patrick"
        email="patrick@example.com"
        actions={{
          ...fixtureActions,
          ...(loadState ? { loadState } : {}),
        }}
      />,
    ),
  );
}

it("shows the live progress widget expanded on arrival while planning, updates across stages, collapses to a pill across pages, and hides when ready", async () => {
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
  render(planning, async () => ({ overview: polledOverview, messages: [] }));

  // Expanded by default on Today.
  const panel = host.querySelector(".live-gen");
  expect(panel).not.toBeNull();
  expect(panel?.textContent).toContain("Planning your month, topic by topic");
  expect(panel?.querySelector('[role="progressbar"]')).not.toBeNull();
  // Sidebar Cuso shows the active working pose, not the confused thinking pose.
  expect(
    host.querySelector(".side .cuso-poses")?.getAttribute("data-art"),
  ).toBe("researching");

  // Quick link to Calendar navigates cleanly.
  const calButton = [...(panel?.querySelectorAll("button") ?? [])].find((b) =>
    b.textContent?.includes("Calendar"),
  );
  expect(calButton).toBeDefined();
  act(() => calButton?.click());
  expect(host.querySelector(".page-calendar")).not.toBeNull();

  // Collapsing turns the panel into a compact pill that persists across views.
  const toggle = host.querySelector<HTMLButtonElement>(".live-gen-toggle");
  act(() => toggle?.click());
  expect(host.querySelector(".live-gen")).toBeNull();
  const pill = host.querySelector<HTMLButtonElement>(".live-gen-pill");
  expect(pill?.textContent).toContain("Planning your month");

  // Re-expanding brings the full panel back.
  act(() => pill?.click());
  expect(host.querySelector(".live-gen")).not.toBeNull();

  // Polling into writing updates the live panel with determinate progress.
  polledOverview = cmoOverview({
    ...approved,
    channels: [connectedChannel],
    botStatus: "RUNNING",
    production: {
      ...planning.production,
      state: "running",
      ready: 4,
      total: 20,
      written: 8,
      pictured: 0,
      needPictures: 10,
    },
  });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  });
  expect(host.querySelector(".live-gen")?.textContent).toContain(
    "Writing your posts",
  );
  expect(
    host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"),
  ).not.toBeNull();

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

// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { View } from "../../lib/views";
import { cmoOverview, cmoStrategyVersion } from "../../test-fixtures/cmo";
import type { CusoArt, CusoClip } from "../cuso";
import { CusoStatus, MOMENT_MS, useCusoMoment } from "./cuso-status";

let container: HTMLDivElement;
let root: Root;
let shown: { art: CusoArt; clip: CusoClip } | null = null;

function Probe(props: { art: CusoArt; busy: boolean }) {
  shown = useCusoMoment(props.art, props.busy);
  return null;
}

function motion(reduced: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: reduced && query.includes("reduce"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  motion(false);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const renderProbe = (art: CusoArt, busy = false) =>
  act(async () => root.render(<Probe art={art} busy={busy} />));

it("keeps Cuso's clip and video element steady across page switches without walking", async () => {
  const now = new Date("2026-11-05T12:00:00Z");
  const overview = cmoOverview({
    ...cmoStrategyVersion(new Date("2026-11-01T09:00:00Z")),
    channels: [
      {
        id: "c1",
        provider: "linkedin",
        handle: "acme",
        displayName: "Acme",
        status: "ACTIVE",
        personalProfile: false,
      },
    ],
    production: {
      ...cmoOverview().production,
      state: "ready",
      ready: 11,
      total: 11,
      written: 11,
    },
  });

  const renderStatus = (view: View) =>
    act(async () =>
      root.render(
        <CusoStatus
          overview={overview}
          view={view}
          now={now}
          onOpen={() => {}}
        />,
      ),
    );

  await renderStatus("today");
  const statusEl = container.querySelector(".cuso-status");
  const initialVideo = container.querySelector("video");
  expect(initialVideo).not.toBeNull();
  expect(statusEl?.getAttribute("data-art")).toBe("correct");
  expect(statusEl?.getAttribute("data-clip")).toBe("correct");
  expect(container.querySelector(".cuso-says")?.textContent).toContain(
    "On schedule",
  );

  for (const [view, expectedLine] of [
    ["chat", "I'm listening"],
    ["calendar", "1 post is scheduled"],
    ["seo", "I check your site every week"],
    ["strategy", "This is how we win"],
    ["brain", "Tell me if I got you wrong"],
    ["competitors", "I check them every week"],
    ["settings", "All set up"],
  ] as const) {
    await renderStatus(view);
    expect(statusEl?.getAttribute("data-art")).toBe("correct");
    expect(statusEl?.getAttribute("data-clip")).toBe("correct");
    expect(container.querySelector("video")).toBe(initialVideo);
    expect(container.querySelector(".cuso-says")?.textContent).toContain(
      expectedLine,
    );
  }
});

it("shows his check mark when his work just finished, then settles", async () => {
  await renderProbe("thinking", true);
  expect(shown).toEqual({ art: "thinking", clip: "think" });
  await renderProbe("friendly", false);
  expect(shown).toEqual({ art: "correct", clip: "correct" });
  await act(async () => vi.advanceTimersByTime(MOMENT_MS.correct));
  expect(shown).toEqual({ art: "friendly", clip: "idle" });
});

it("clears the finished check mark immediately when new work starts", async () => {
  await renderProbe("thinking", true);
  await renderProbe("friendly", false);
  expect(shown).toEqual({ art: "correct", clip: "correct" });
  await renderProbe("researching", true);
  expect(shown).toEqual({ art: "researching", clip: "research" });
});

it("keeps the pose of his state when the owner asks for less motion", async () => {
  motion(true);
  await renderProbe("thinking", true);
  await renderProbe("friendly", false);
  expect(shown).toEqual({ art: "friendly", clip: "idle" });
});

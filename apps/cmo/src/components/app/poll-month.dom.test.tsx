// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { act } from "react";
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
  vi.unstubAllGlobals();
});

function render(
  shown: CmoOverview,
  loadApp: CmoAppActions["loadApp"],
  monthRevision?: string,
) {
  act(() =>
    root.render(
      <CmoApp
        overview={shown}
        monthRevision={monthRevision}
        messages={[]}
        name="Ada"
        email="ada@acme.io"
        initialView="calendar"
        actions={{ ...fixtureActions, loadApp }}
      />,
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

  expect(loadApp).toHaveBeenNthCalledWith(1, "r1");
  expect(loadApp).toHaveBeenNthCalledWith(2, "r1");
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

  expect(loadApp).toHaveBeenNthCalledWith(1, undefined);
  expect(loadApp).toHaveBeenNthCalledWith(2, "r2");
});

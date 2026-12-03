// @vitest-environment happy-dom

import { act, type ComponentType, lazy } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { fixtureActions } from "../../app/design-system/app/fixture-app";
import { cmoOverview } from "../../test-fixtures/cmo";
import { CmoApp } from "./cmo-app";

// `next/dynamic` as it behaves in the browser: a page's chunk loads when the page first renders.
vi.mock("next/dynamic", () => ({
  default: (load: () => Promise<ComponentType>) =>
    lazy(() => load().then((component) => ({ default: component }))),
}));

// Each page's chunk, held or failed on demand: `loaded` names them in the order they were asked for.
const chunks = vi.hoisted(() => ({
  failing: new Set<string>(),
  loaded: [] as string[],
}));
vi.mock("./calendar-page", async (importOriginal) => {
  chunks.loaded.push("calendar");

  if (chunks.failing.has("calendar")) throw new Error("chunk failed");
  return importOriginal();
});
vi.mock("./trends-page", async (importOriginal) => {
  chunks.loaded.push("trends");
  if (chunks.failing.has("trends")) throw new Error("chunk failed");
  return importOriginal();
});
vi.mock("./pages", async (importOriginal) => {
  chunks.loaded.push("pages");
  return importOriginal();
});
vi.mock("./strategy-page", async (importOriginal) => {
  chunks.loaded.push("strategy");
  return importOriginal();
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const navTo = (label: string) =>
  act(() => {
    const link = [...host.querySelectorAll("nav.side a")].find((item) =>
      item.textContent?.trim().startsWith(label),
    ) as HTMLElement | undefined;
    if (!link) throw new Error(`No nav item "${label}"`);
    link.click();
  });
const failed = () => host.querySelector(".chunk-failed");

function renderApp() {
  act(() =>
    root.render(
      <CmoApp
        overview={cmoOverview()}
        messages={[]}
        name="Ada"
        email="ada@example.com"
        actions={fixtureActions}
      />,
    ),
  );
}

it("keeps the app around a page whose chunk failed, and loads it again on Try again", async () => {
  chunks.failing.add("calendar");
  renderApp();

  navTo("Calendar");
  expect(host.querySelector(".page-loading")).not.toBeNull();
  await flush();
  expect(failed()?.textContent).toContain("This page didn't load.");
  expect(host.querySelector("nav.side")).not.toBeNull();
  expect(window.location.pathname).toBe("/calendar");

  chunks.failing.delete("calendar");
  const retry = failed()?.querySelector("button");
  await act(async () => retry?.click());
  await vi.waitFor(async () => {
    await flush();
    expect(host.querySelector(".page-loading")).toBeNull();
  });
  expect(failed()).toBeNull();
  expect(host.querySelector(".page-calendar")?.textContent).not.toBe("");
});

it("loads a failed page afresh when the owner comes back to it", async () => {
  chunks.failing.add("trends");
  act(() =>
    root.render(
      <CmoApp
        overview={cmoOverview()}
        messages={[]}
        name="Ada"
        email="ada@example.com"
        initialView="trends"
        actions={fixtureActions}
      />,
    ),
  );
  await flush();
  expect(failed()).not.toBeNull();

  chunks.failing.delete("trends");
  navTo("Today");
  act(() => {
    window.history.pushState(null, "", "/trends");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await flush();
  expect(failed()).toBeNull();
  expect(chunks.loaded.filter((name) => name === "trends")).toHaveLength(2);
});

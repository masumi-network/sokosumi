// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { preloadView } from "./view-chunks";
import { ViewLink } from "./view-link";

vi.mock("./view-chunks", () => ({ preloadView: vi.fn() }));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <ViewLink view="calendar" open={() => {}}>
        Calendar
      </ViewLink>,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.mocked(preloadView).mockClear();
});

const link = () => host.querySelector("a") as HTMLAnchorElement;

it("warms the page's chunk when the owner points at the link", () => {
  act(() => {
    link().dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  });
  expect(preloadView).toHaveBeenCalledWith("calendar");
});

it("warms the page's chunk on touch and on keyboard focus", () => {
  act(() => {
    link().dispatchEvent(new Event("touchstart", { bubbles: true }));
  });
  act(() => link().focus());
  expect(preloadView).toHaveBeenCalledTimes(2);
  expect(preloadView).toHaveBeenNthCalledWith(2, "calendar");
});

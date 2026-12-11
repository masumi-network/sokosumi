// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Calendar's chunk counts its loads; each test mocks it afresh.
const chunks = vi.hoisted(() => ({ calendar: 0 }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // A fresh module graph per test: Calendar's chunk is not in yet.
  vi.resetModules();
  chunks.calendar = 0;
  vi.doMock("./calendar-page", () => {
    chunks.calendar += 1;
    return { CalendarPage: () => null };
  });
  const { ViewLink } = await import("./view-link");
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
});

const link = () => host.querySelector("a") as HTMLAnchorElement;
const reach = (event: Event) =>
  act(() => {
    link().dispatchEvent(event);
  });

it.each([
  [
    "the pointer arrives",
    () => new PointerEvent("pointerover", { bubbles: true }),
  ],
  [
    "the pointer presses",
    () => new PointerEvent("pointerdown", { bubbles: true }),
  ],
  ["a finger touches", () => new Event("touchstart", { bubbles: true })],
])("warms the page's chunk when %s", async (_, event) => {
  await reach(event());
  await vi.waitFor(() => expect(chunks.calendar).toBe(1));
});

it("warms the page's chunk on keyboard focus", async () => {
  act(() => link().focus());
  await vi.waitFor(() => expect(chunks.calendar).toBe(1));
});

it("warms the Calendar from Today's Whole month before the press", async () => {
  vi.doMock("./pages", () => ({}));
  const { TodayPage } = await import("./today-page");
  const { overview } = await import("../../app/design-system/app/fixtures");
  act(() =>
    root.render(
      <TodayPage
        overview={overview}
        firstName="Ada"
        open={() => {}}
        openEntry={() => {}}
      />,
    ),
  );
  const wholeMonth = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Whole month",
  );
  act(() => {
    wholeMonth?.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
  });
  await vi.waitFor(() => expect(chunks.calendar).toBe(1));
});

it("pins ?project= on href when rendered inside CmoProjectIdContext", async () => {
  const { CmoProjectIdContext, ViewLink } = await import("./view-link");
  act(() =>
    root.render(
      <CmoProjectIdContext.Provider value="project-2">
        <ViewLink view="calendar" open={() => {}}>
          Calendar
        </ViewLink>
      </CmoProjectIdContext.Provider>,
    ),
  );
  expect(link().getAttribute("href")).toBe("/calendar?project=project-2");
});

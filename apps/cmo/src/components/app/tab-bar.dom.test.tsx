// @vitest-environment happy-dom

import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { FixtureApp } from "../../app/design-system/app/fixture-app";
import { preloadViewsInTurn } from "./view-chunks";

// Settings loads on its own chunk; load it before the first
// render, or the test races its import() against act().
vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
beforeAll(async () => {
  await nextDynamicLoaded();
  await preloadViewsInTurn();
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const tabs = () =>
  [...container.querySelectorAll<HTMLElement>(".tabbar .tab")].map(
    (tab) => tab.textContent,
  );

it("keeps the four destinations in the bottom bar and Account in the header", async () => {
  await act(async () => root.render(<FixtureApp view="today" />));
  expect(tabs()).toEqual(["2Today", "Calendar", "Results", "Tools"]);
  expect(container.querySelector(".tabbar .tab.active")?.textContent).toBe(
    "2Today",
  );
});

it("opens Settings from Account, and closes on a pick or Escape", async () => {
  await act(async () => root.render(<FixtureApp view="today" />));
  const more = container.querySelector<HTMLButtonElement>(
    '.phonebar button[aria-label="Account"]',
  );
  await act(async () => more?.click());
  expect(more?.getAttribute("aria-expanded")).toBe("true");
  expect(
    container.querySelector(".tabbar-more")?.contains(document.activeElement),
  ).toBe(true);
  const links = [
    ...container.querySelectorAll<HTMLAnchorElement>(".tabbar-more a"),
  ];
  // The brand's pages open from the top bar's brand menu.
  expect(links.map((link) => link.textContent)).toEqual(["Settings"]);
  expect(container.querySelector(".tabbar-more")?.textContent).toContain(
    "Sign out",
  );

  await act(async () =>
    links.find((l) => l.textContent === "Settings")?.click(),
  );
  expect(container.querySelector(".tabbar-more")).toBeNull();
  // Settings itself is on screen, not Today kept while its chunk loads.
  expect(
    [...container.querySelectorAll(".page-body h3")].map((h) => h.textContent),
  ).toContain("Connected channels");
  // A page under More marks More as where you are.
  expect(more?.classList.contains("active")).toBe(true);

  await act(async () => more?.click());
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  expect(container.querySelector(".tabbar-more")).toBeNull();
});

it("finds a Settings section by its contents and keeps the fixture URL", async () => {
  await act(async () => root.render(<FixtureApp view="today" />));
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(".phonebar .app-search-trigger")
      ?.click(),
  );
  const field = container.querySelector<HTMLInputElement>(
    ".global-search input",
  );
  if (!field) throw new Error("Missing search field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(field, "time zone");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    container
      .querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
      ?.click(),
  );
  expect(window.location.hash).toBe("#cuso");
  expect(container.querySelector(".settings-detail")?.textContent).toContain(
    "What Cuso does when",
  );
});

it("leaves full-page chat closed on navigation and browser history, even with a dock preference", async () => {
  window.localStorage.setItem("cmo-chat-docked", "1");
  try {
    await act(async () => root.render(<FixtureApp view="today" />));
    const chat = () => container.querySelector(".chat-dock[open]");
    const click = async (selector: string) =>
      act(async () => container.querySelector<HTMLElement>(selector)?.click());
    await click(".nav-chat");
    expect(chat()?.classList.contains("full")).toBe(true);
    await click(".nav-main a");
    expect(chat()).toBeNull();
    expect(container.querySelector("[data-chat-docked]")).toBeNull();
    for (const view of ["chat", "today"]) {
      await act(async () => {
        window.history.replaceState(null, "", "/design-system/app/" + view);
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      expect(Boolean(chat())).toBe(view === "chat");
    }
    await click(".chat-bubble");
    expect(chat()?.classList.contains("docked")).toBe(true);
  } finally {
    window.localStorage.removeItem("cmo-chat-docked");
  }
});

it("returns to the routines section after closing full-page chat", async () => {
  await act(async () => root.render(<FixtureApp view="today" />));
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        ".today-autopilot .today-section-head button",
      )
      ?.click(),
  );
  expect(window.location.hash).toBe("#cuso");
  await act(async () =>
    container.querySelector<HTMLAnchorElement>(".nav-chat")?.click(),
  );
  expect(window.location.pathname).toMatch(/\/chat$/);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('.chat-dock [aria-label="Close chat"]')
      ?.click(),
  );
  expect(window.location.pathname).toMatch(/\/settings$/);
  expect(window.location.hash).toBe("#cuso");
  expect(container.querySelector(".settings-detail")?.textContent).toContain(
    "What Cuso does when",
  );
});

it("keeps saved email choices when switching settings before the next refresh", async () => {
  await act(async () => root.render(<FixtureApp view="channels" />));
  const select = (section: string) =>
    act(async () =>
      container
        .querySelector<HTMLAnchorElement>(
          `.settings-split nav a[href$="#${section}"]`,
        )
        ?.click(),
    );
  await select("notifications");
  const toggles = () => [
    ...container.querySelectorAll<HTMLButtonElement>(
      ".settings-detail .setting-toggle button",
    ),
  ];
  const choices = toggles().filter(
    (button) => button.getAttribute("aria-pressed") === "false",
  );
  expect(choices).toHaveLength(2);
  for (const button of choices) await act(async () => button.click());
  await select("account");
  await select("notifications");
  expect(
    toggles()
      .filter((button) => button.getAttribute("aria-pressed") === "true")
      .map((button) => button.textContent),
  ).toEqual(choices.map((button) => button.textContent));
});

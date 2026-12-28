// @vitest-environment happy-dom

import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { cmoJargonIn } from "@sokosumi/utils";
import { MotionGlobalConfig } from "motion/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { FixtureApp } from "../../app/design-system/app/fixture-app";
import { MARKETING_COUNCIL_STRATEGY_PROMPT } from "./cmo-app";
import { preloadViewsInTurn } from "./view-chunks";

// Strategy loads on its own chunk; load it before the first
// render, or the test races its import() against act().
vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
beforeAll(async () => {
  await nextDynamicLoaded();
  await preloadViewsInTurn();
});

MotionGlobalConfig.skipAnimations = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-09T08:00:00Z"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("offers Ask the marketing council on Strategy and Chat starters, prefilling Chat without jargon", async () => {
  expect(cmoJargonIn(MARKETING_COUNCIL_STRATEGY_PROMPT)).toEqual([]);

  await act(async () => root.render(<FixtureApp view="strategy" />));
  const askCouncil = [...container.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === "Ask the marketing council",
  );
  expect(askCouncil).toBeDefined();
  expect(askCouncil?.classList.contains("button-secondary")).toBe(true);

  await act(async () => askCouncil?.click());

  expect(container.querySelector(".chat-dock[open]")).not.toBeNull();
  const textarea = container.querySelector<HTMLTextAreaElement>(
    "form.composer textarea",
  );
  expect(textarea?.value).toBe(MARKETING_COUNCIL_STRATEGY_PROMPT);
  // A draft folds the suggestions away; an empty field brings them back.
  expect(container.querySelector(".suggest")?.hasAttribute("inert")).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set?.call(textarea, "");
    textarea?.dispatchEvent(new Event("input", { bubbles: true }));
  });

  expect(container.querySelector(".suggest")?.hasAttribute("inert")).toBe(
    false,
  );
  const chips = [...container.querySelectorAll(".suggest button.chip")].map(
    (chip) => chip.textContent?.trim(),
  );
  expect(chips).toContain(
    "Ask the marketing council to stress-test our strategy",
  );
});

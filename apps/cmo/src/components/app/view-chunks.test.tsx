import { afterEach, expect, it, vi } from "vitest";
import { preloadViewsInTurn } from "./view-chunks";

// Each page's chunk records when it is asked for; Calendar's waits until the test lets it in.
const chunks = vi.hoisted(() => ({
  gate: null as Promise<void> | null,
  loaded: [] as string[],
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("./calendar-page", async () => {
  chunks.loaded.push("calendar");
  if (chunks.gate) await chunks.gate;
  return { CalendarPage: () => null };
});
vi.mock("./pages", () => {
  chunks.loaded.push("pages");
  return {};
});
vi.mock("./strategy-page", () => {
  chunks.loaded.push("strategy");
  return {};
});
vi.mock("./seo-page", () => {
  chunks.loaded.push("seo");
  return {};
});

afterEach(() => vi.restoreAllMocks());

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

it("warms the pages one at a time, the common ones first", async () => {
  let open = () => {};
  chunks.gate = new Promise((resolve) => {
    open = resolve;
  });

  const warming = preloadViewsInTurn();
  await flush();
  // Calendar's chunk is still on its way: nothing after it has started.
  expect(chunks.loaded).toEqual(["calendar"]);

  open();
  await warming;
  expect(chunks.loaded.slice(0, 4)).toEqual([
    "calendar",
    "pages",
    "strategy",
    "seo",
  ]);
});

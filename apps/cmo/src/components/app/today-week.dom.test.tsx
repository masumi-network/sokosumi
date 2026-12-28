// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WeekStrip } from "./today-week";

type Entry = Parameters<typeof WeekStrip>[0]["entries"][number];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const post = (id: string, title: string): Entry =>
  ({
    id,
    date: "2026-12-22",
    channel: "x",
    format: "post",
    title,
    status: "draft",
  }) as Entry;

it("opens a made post, and shows one still being made without opening it", async () => {
  const openEntry = vi.fn();
  await act(async () =>
    root.render(
      <WeekStrip
        entries={[post("made", "Ready"), post("making", "Make a Market Swap")]}
        today="2026-12-22"
        openEntry={openEntry}
        isMade={(entry) => entry.id === "made"}
      />,
    ),
  );
  const day = container.querySelector(".week-today")!;
  const [made, making] = [
    ...day.querySelectorAll<HTMLButtonElement>(".week-post"),
  ];
  expect(made?.disabled).toBe(false);
  expect(making?.disabled).toBe(true);
  expect(making?.getAttribute("aria-label")).toContain("being made");
  await act(async () => making?.click());
  expect(openEntry).not.toHaveBeenCalled();
  await act(async () => made?.click());
  expect(openEntry).toHaveBeenCalledWith("made");
});

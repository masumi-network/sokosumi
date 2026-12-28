// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PauseButton } from "./cmo-app";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function clickButton(label: string) {
  const btn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (el) => el.textContent?.includes(label),
  );
  expect(btn, `Missing button "${label}"`).toBeDefined();
  await act(async () => btn?.click());
}

describe("PauseButton", () => {
  it("requires inline confirmation, supports Keep, resets across entry key changes, and handles rejections", async () => {
    const pause = vi.fn<() => Promise<void>>(async () => {});

    await act(async () => root.render(<PauseButton key="e1" pause={pause} />));
    await clickButton("Pause this post");
    expect(pause).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Cancel this post?");

    // Keeping cancels confirmation without invoking pause.
    await clickButton("Keep");
    expect(pause).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Pause this post");

    // Switching entries (key change) disarms an open confirmation prompt.
    await clickButton("Pause this post");
    expect(container.textContent).toContain("Cancel this post?");
    await act(async () => root.render(<PauseButton key="e2" pause={pause} />));
    expect(container.textContent).toContain("Pause this post");
    expect(container.textContent).not.toContain("Cancel this post?");

    // A rejected pause surfaces inline retry copy instead of throwing unhandled.
    pause.mockRejectedValueOnce(new Error("Network down"));
    await clickButton("Pause this post");
    await clickButton("Yes, cancel post");
    expect(pause).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Could not cancel this post.");

    // Confirming succeeds cleanly.
    await clickButton("Yes, cancel post");
    expect(pause).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Pause this post");
  });
});

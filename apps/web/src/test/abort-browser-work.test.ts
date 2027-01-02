import { animate, frame } from "motion/react";
import { expect, it, vi } from "vitest";
import { abortBrowserWork } from "./abort-browser-work";

const nextMotionFrame = () =>
  vi.waitFor(
    () =>
      new Promise<void>((resolve, reject) => {
        frame.read(() => resolve());
        setTimeout(() => reject(new Error("motion runs no frames")), 50);
      }),
    { timeout: 200 },
  );

it.each([
  ["a single queued frame", () => frame.read(() => {})],
  ["an animation still running", () => animate(0, 1, { duration: 0.05 })],
])("keeps motion animating after %s", async (_, leaveBehind) => {
  leaveBehind();
  await abortBrowserWork();
  await nextMotionFrame();
});

it("waits for motion's frames when the file left fake timers on", async () => {
  vi.useFakeTimers();
  frame.read(() => {});
  await abortBrowserWork();
  expect(vi.isFakeTimers()).toBe(false);
  await nextMotionFrame();
});

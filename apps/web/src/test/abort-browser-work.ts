import { setImmediate } from "node:timers";
import { vi } from "vitest";

// Loaded with the setup, so motion keeps the window's own
// `requestAnimationFrame` and not one a test replaced.
const { frameData } =
  await vi.importActual<typeof import("motion/react")>("motion/react");

/** Longer than any animation a file leaves behind: motion's resize delay is 250 ms. */
const MOTION_SETTLE_LIMIT_MS = 2000;

/**
 * Cancels the browser work a test file leaves behind, after motion's frame
 * loop has come to rest.
 *
 * Motion outlives the file (`isolate: false`) and only its own frame callback
 * tells it that no frame is queued. `happyDOM.abort()` drops a queued frame, so
 * motion would wait for it forever and no later file in the worker could
 * animate: exit animations never end and their elements stay in the document.
 */
export async function abortBrowserWork() {
  // Motion stamps each frame with `performance.now()`, which a file may fake.
  vi.useRealTimers();
  const start = performance.now();
  let stamp: number;
  do {
    stamp = frameData.timestamp;
    // happy-dom runs a frame as an immediate, so a queued one runs before this.
    await new Promise((resolve) => setImmediate(resolve));
    if (performance.now() - start > MOTION_SETTLE_LIMIT_MS) {
      throw new Error(
        "This file left a motion animation running. End it or unmount it before the file ends.",
      );
    }
  } while (frameData.timestamp !== stamp);
  await window.happyDOM.abort();
}

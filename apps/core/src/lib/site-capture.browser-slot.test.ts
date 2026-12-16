import { describe, expect, it, vi } from "vitest";

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("puppeteer-core", () => ({ launch, default: { launch } }));
vi.mock("@/config/env", () => ({
  getEnv: () => ({ CHROMIUM_EXECUTABLE_PATH: "/chrome" }),
}));

import { withBrowser } from "./site-capture";

function fakeBrowser() {
  let closed!: () => void;
  const gone = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const browser = {
    gone,
    close: vi.fn(async () => closed()),
  };
  return browser;
}

describe("the instance's one browser", () => {
  it("runs one Chromium at a time, skips a waiter whose signal aborts, and closes a running one on abort", async () => {
    const browsers: ReturnType<typeof fakeBrowser>[] = [];
    launch.mockImplementation(async () => {
      const browser = fakeBrowser();
      browsers.push(browser);
      return browser;
    });
    let open = 0;
    let peak = 0;
    const order: string[] = [];
    const use =
      (name: string) =>
      async (browser: unknown): Promise<string> => {
        open += 1;
        peak = Math.max(peak, open);
        order.push(name);
        // Work ends when its browser closes, as Chromium's calls do.
        await (browser as ReturnType<typeof fakeBrowser>).gone;
        open -= 1;
        return name;
      };

    const first = new AbortController();
    const running = withBrowser(use("first"), { signal: first.signal });
    await vi.waitFor(() => expect(order).toEqual(["first"]));

    const queued = new AbortController();
    const skipped = withBrowser(use("skipped"), { signal: queued.signal });
    const third = withBrowser(async (browser) => {
      order.push("third");
      await browser.close();
      return "third";
    });

    queued.abort(new Error("gave up waiting"));
    await expect(skipped).rejects.toThrow("gave up waiting");
    expect(launch).toHaveBeenCalledOnce();

    // A caller's deadline closes the browser it holds and frees the slot.
    first.abort(new Error("deadline"));
    await expect(running).resolves.toBe("first");
    await expect(third).resolves.toBe("third");

    expect(order).toEqual(["first", "third"]);
    expect(peak).toBe(1);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(browsers[0]!.close).toHaveBeenCalled();
  });
});

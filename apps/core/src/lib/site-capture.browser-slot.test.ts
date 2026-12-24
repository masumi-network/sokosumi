import { beforeEach, describe, expect, it, vi } from "vitest";

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("puppeteer-core", () => ({ launch, default: { launch } }));
vi.mock("@/config/env", () => ({
  getEnv: () => ({ CHROMIUM_EXECUTABLE_PATH: "/chrome" }),
}));

import { runBefore, tryTakeHeavySlot } from "./heavy-work";
import { BrowserBusy, readPageText, withBrowser } from "./site-capture";

interface FakeBrowser {
  gone: Promise<void>;
  close: () => Promise<void>;
}

function fakeBrowser(): FakeBrowser {
  let closed!: () => void;
  const gone = new Promise<void>((resolve) => {
    closed = resolve;
  });
  return { gone, close: vi.fn(async () => closed()) };
}

let browsers: FakeBrowser[] = [];
let open = 0;
let peak = 0;

beforeEach(() => {
  browsers = [];
  open = 0;
  peak = 0;
  launch.mockReset();
  launch.mockImplementation(async () => {
    const browser = fakeBrowser();
    browsers.push(browser);
    open += 1;
    peak = Math.max(peak, open);
    void browser.gone.then(() => {
      open -= 1;
    });
    return browser;
  });
});

describe("the instance's one browser", () => {
  it("runs one Chromium at a time and a waiter whose signal ends leaves as BrowserBusy", async () => {
    const order: string[] = [];
    let finishFirst!: () => void;
    const first = withBrowser(async () => {
      order.push("first");
      await new Promise<void>((resolve) => {
        finishFirst = resolve;
      });
      return "first";
    });
    await vi.waitFor(() => expect(order).toEqual(["first"]));

    const queued = new AbortController();
    const skipped = withBrowser(async () => "skipped", {
      signal: queued.signal,
    });
    const third = withBrowser(async () => {
      order.push("third");
      return "third";
    });

    queued.abort(new Error("gave up waiting"));
    await expect(skipped).rejects.toBeInstanceOf(BrowserBusy);
    expect(launch).toHaveBeenCalledOnce();

    finishFirst();
    expect(await Promise.all([first, third])).toEqual(["first", "third"]);
    expect(order).toEqual(["first", "third"]);
    expect(peak).toBe(1);
  });

  it("rejects at once on abort and frees the slot while the work is still in non-browser steps", async () => {
    const controller = new AbortController();
    let uploading!: () => void;
    const inUpload = new Promise<void>((resolve) => {
      uploading = resolve;
    });
    const running = withBrowser(
      async () => {
        uploading();
        // An upload that ignores the closed browser and never ends.
        await new Promise(() => undefined);
      },
      { signal: controller.signal },
    );
    await inUpload;
    const next = withBrowser(async () => "next");

    controller.abort(new Error("deadline"));
    await expect(running).rejects.toThrow("deadline");
    await expect(next).resolves.toBe("next");
    expect(browsers[0]!.close).toHaveBeenCalled();
    expect(peak).toBe(1);
  });

  it("closes a browser still starting at the abort before the next one launches", async () => {
    let started!: () => void;
    launch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          started = () => {
            const browser = fakeBrowser();
            browsers.push(browser);
            open += 1;
            peak = Math.max(peak, open);
            void browser.gone.then(() => {
              open -= 1;
            });
            resolve(browser);
          };
        }),
    );
    const controller = new AbortController();
    const lateWork = vi.fn(async () => "never");
    const starting = withBrowser(lateWork, {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
    const next = withBrowser(async () => "next");

    controller.abort(new Error("deadline"));
    // Chromium never came up: capacity, retried later.
    await expect(starting).rejects.toBeInstanceOf(BrowserBusy);
    // The slot is still held: the first Chromium has not come up to close.
    expect(launch).toHaveBeenCalledOnce();

    started();
    await expect(next).resolves.toBe("next");
    expect(browsers[0]!.close).toHaveBeenCalled();
    expect(peak).toBe(1);
    // The caller left at the abort: its work never starts on the late browser.
    expect(lateWork).not.toHaveBeenCalled();
  });

  it("waits out a heavy step, runs inside one without waiting, and keeps settlement and preparation out while it runs", async () => {
    const step = tryTakeHeavySlot()!;
    expect(step).not.toBeNull();
    const outside = withBrowser(async () => "outside");
    await Promise.resolve();
    expect(launch).not.toHaveBeenCalled();

    // A settlement's cards: Chromium under the settlement's own hold.
    await expect(
      step.run(() => withBrowser(async () => "cards")),
    ).resolves.toBe("cards");
    expect(launch).toHaveBeenCalledOnce();
    // Another settlement or preparation is refused, inside the hold too.
    expect(tryTakeHeavySlot()).toBeNull();
    await expect(step.run(async () => tryTakeHeavySlot())).resolves.toBeNull();

    step.release();
    await expect(outside).resolves.toBe("outside");
    const after = tryTakeHeavySlot();
    expect(after).not.toBeNull();
    after!.release();
  });

  it("keeps the slot until a joined browser aborted mid-start has closed", async () => {
    let started!: () => void;
    launch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          started = () => {
            const browser = fakeBrowser();
            browsers.push(browser);
            resolve(browser);
          };
        }),
    );
    const step = tryTakeHeavySlot()!;
    const controller = new AbortController();
    const nested = step.run(() =>
      withBrowser(async () => "never", { signal: controller.signal }),
    );
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
    controller.abort(new Error("budget"));
    await expect(nested).rejects.toBeInstanceOf(BrowserBusy);

    // The step's release returns at once; the slot waits for the browser.
    step.release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(tryTakeHeavySlot()).toBeNull();

    started();
    await vi.waitFor(() => expect(browsers[0]!.close).toHaveBeenCalled());
    const next = tryTakeHeavySlot();
    expect(next).not.toBeNull();
    next!.release();
  });

  it("keeps the slot for a browser background work opened while the hold was live, and not after", async () => {
    let finish!: () => void;
    const step = tryTakeHeavySlot()!;
    let later!: () => Promise<string>;
    const detached = await step.run(async () => {
      later = () => withBrowser(async () => "after");
      // Started in the background, not awaited by the step.
      return {
        running: withBrowser(
          () =>
            new Promise<string>((resolve) => {
              finish = () => resolve("background");
            }),
        ),
      };
    });
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());

    step.release();
    // Opened by the same context after release: waits for the slot.
    const afterRelease = step.run(() => later());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(launch).toHaveBeenCalledOnce();

    finish();
    await expect(detached.running).resolves.toBe("background");
    await expect(afterRelease).resolves.toBe("after");
    expect(peak).toBe(1);
  });

  it("counts a joined browser still waiting for its turn when the step releases", async () => {
    const step = tryTakeHeavySlot()!;
    let finishFirst!: () => void;
    const { first, second } = await step.run(async () => ({
      first: withBrowser(
        () =>
          new Promise<string>((resolve) => {
            finishFirst = () => resolve("first");
          }),
      ),
      // Waits for the one browser behind the first when the step releases.
      second: withBrowser(async () => "second"),
    }));
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
    step.release();

    finishFirst();
    await expect(first).resolves.toBe("first");
    // The second browser has not finished: the slot stays held for it.
    expect(tryTakeHeavySlot()).toBeNull();
    await expect(second).resolves.toBe("second");
    await vi.waitFor(() => expect(browsers[1]!.close).toHaveBeenCalled());
    const next = tryTakeHeavySlot();
    expect(next).not.toBeNull();
    next!.release();
    expect(peak).toBe(1);
  });

  it("kills a browser whose close hangs instead of waiting for it", async () => {
    vi.useFakeTimers();
    try {
      const kill = vi.fn();
      launch.mockImplementationOnce(async () => ({
        close: () => new Promise(() => undefined),
        process: () => ({ exitCode: null, signalCode: null, kill }),
      }));
      let done = false;
      const running = withBrowser(async () => "done").finally(() => {
        done = true;
      });
      for (let second = 0; second < 10 && !done; second += 1)
        await vi.advanceTimersByTimeAsync(1_000);
      await expect(running).resolves.toBe("done");
      expect(kill).toHaveBeenCalledWith("SIGKILL");
    } finally {
      vi.useRealTimers();
    }
    await expect(withBrowser(async () => "next")).resolves.toBe("next");
  });

  it("stops a browser at the invocation's deadline as BrowserBusy", async () => {
    let workSignal: AbortSignal | undefined;
    const running = runBefore(Date.now() + 20, () =>
      withBrowser((_browser, signal) => {
        workSignal = signal;
        return new Promise(() => undefined);
      }),
    );
    await expect(running).rejects.toBeInstanceOf(BrowserBusy);
    expect(workSignal?.aborted).toBe(true);
    await vi.waitFor(() => expect(browsers[0]!.close).toHaveBeenCalled());
    await expect(withBrowser(async () => "next")).resolves.toBe("next");
  });

  it("treats a Chromium start that timed out as BrowserBusy and frees the slot", async () => {
    launch.mockImplementationOnce(async () => {
      throw Object.assign(new Error("Timed out after 30000 ms"), {
        name: "TimeoutError",
      });
    });
    await expect(withBrowser(async () => "never")).rejects.toBeInstanceOf(
      BrowserBusy,
    );
    await expect(withBrowser(async () => "next")).resolves.toBe("next");
  });
});

describe("a page that cannot be set up", () => {
  it("gives its place back, also when closing fails", async () => {
    const page = {
      setViewport: async () => undefined,
      setRequestInterception: async () => {
        throw new Error("no interception");
      },
      close: vi.fn(async () => {
        throw new Error("no close");
      }),
    };
    const newPage = vi
      .fn()
      .mockRejectedValueOnce(new Error("no page"))
      .mockResolvedValue(page);
    const browser = { newPage } as unknown as Parameters<
      typeof readPageText
    >[0];
    // One more than the places there are.
    for (let read = 0; read < 4; read++) {
      expect(await readPageText(browser, "https://site.test/")).toBeNull();
    }
    expect(newPage).toHaveBeenCalledTimes(4);
    expect(page.close).toHaveBeenCalledTimes(3);
  });
});

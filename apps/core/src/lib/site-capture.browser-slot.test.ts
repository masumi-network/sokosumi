import { beforeEach, describe, expect, it, vi } from "vitest";

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("puppeteer-core", () => ({ launch, default: { launch } }));
vi.mock("@/config/env", () => ({
  getEnv: () => ({ CHROMIUM_EXECUTABLE_PATH: "/chrome" }),
}));

import { tryTakeHeavySlot } from "./heavy-work";
import { BrowserBusy, withBrowser } from "./site-capture";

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
    const starting = withBrowser(async () => "never", {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
    const next = withBrowser(async () => "next");

    controller.abort(new Error("deadline"));
    await expect(starting).rejects.toThrow("deadline");
    // The slot is still held: the first Chromium has not come up to close.
    expect(launch).toHaveBeenCalledOnce();

    started();
    await expect(next).resolves.toBe("next");
    expect(browsers[0]!.close).toHaveBeenCalled();
    expect(peak).toBe(1);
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
    // Another settlement or preparation is refused, not queued.
    expect(tryTakeHeavySlot()).toBeNull();

    step.release();
    await expect(outside).resolves.toBe("outside");
    const after = tryTakeHeavySlot();
    expect(after).not.toBeNull();
    after!.release();
  });

  it("does not lend a finished hold to background work it started", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const first = tryTakeHeavySlot()!;
    const background = first.run(async () => {
      const later = gate.then(() => tryTakeHeavySlot());
      return { later };
    });
    const { later } = await background;
    first.release();
    const second = tryTakeHeavySlot();
    expect(second).not.toBeNull();
    open();
    await expect(later).resolves.toBeNull();
    second!.release();
  });
});

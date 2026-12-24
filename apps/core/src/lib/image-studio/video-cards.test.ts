import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardFontDir } from "@/test/card-font";
import { causeMessage, expectCoreLog } from "@/test/core-log";

const { withBrowser, captionFontsDir, BrowserBusy } = vi.hoisted(() => ({
  withBrowser: vi.fn(),
  captionFontsDir: vi.fn(),
  BrowserBusy: class BrowserBusy extends Error {},
}));
vi.mock("@/lib/site-capture", () => ({ withBrowser, BrowserBusy }));
vi.mock("@/config/env", () => ({ getEnv: () => ({}) }));
vi.mock("@/lib/ffmpeg", () => ({
  CAPTION_FONT_FAMILY: "Montserrat Black",
  captionFontsDir,
}));

beforeEach(() => {
  captionFontsDir.mockImplementation(cardFontDir);
});

import {
  CARD_PAGE_NAME_SHIM,
  cardColours,
  cardMayLoad,
  renderVideoCards,
  videoCardHtml,
} from "./video-cards";

describe("what a card's page may load", () => {
  it("is fonts over HTTPS from Google Fonts and its own data, nothing else", () => {
    expect(cardMayLoad("https://fonts.googleapis.com/css2?family=Inter")).toBe(
      true,
    );
    expect(cardMayLoad("https://fonts.gstatic.com/s/inter/v1/a.woff2")).toBe(
      true,
    );
    expect(cardMayLoad("data:font/ttf;base64,AAAA")).toBe(true);
    expect(cardMayLoad("http://fonts.googleapis.com/css2?family=Inter")).toBe(
      false,
    );
    expect(cardMayLoad("ws://fonts.gstatic.com/x")).toBe(false);
    expect(cardMayLoad("https://example.com/x.woff2")).toBe(false);
    expect(cardMayLoad("http://169.254.169.254/latest")).toBe(false);
    expect(cardMayLoad("not a url")).toBe(false);
  });

  it("shows no number that is not a count", () => {
    const html = videoCardHtml(
      { kind: "point", number: Number.NaN, text: "Beans" },
      { colors: [], font: null },
      "9:16",
    );
    expect(html).not.toContain("NaN");
    expect(html).not.toContain('class="number"');
  });
});

import { VIDEO_LAYOUTS } from "./video-layout";

describe("rendering cards past the deadline", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes the browser and starts no next card", async () => {
    // The deadline is set only once the browser is open and the first card
    // is loading: before that there is no browser to close, and how long the
    // font file takes to read must not decide the test.
    vi.useFakeTimers();
    let firstCardLoading!: () => void;
    const loading = new Promise<void>((resolve) => {
      firstCardLoading = resolve;
    });
    let release!: () => void;
    const firstCardLoaded = new Promise<void>((resolve) => {
      release = resolve;
    });
    const newPage = vi.fn(async () => ({
      setViewport: async () => undefined,
      setRequestInterception: async () => undefined,
      on: () => undefined,
      // The first card's fonts finish loading only after the deadline.
      setContent: () => {
        firstCardLoading();
        return firstCardLoaded;
      },
      evaluate: async () => true,
      screenshot: async () => new Uint8Array([1]),
      close: async () => undefined,
    }));
    const close = vi.fn(async () => undefined);
    let finished: Promise<unknown> | undefined;
    // As withBrowser does: an aborted signal closes the open browser.
    withBrowser.mockImplementation(
      (
        work: (browser: unknown) => Promise<unknown>,
        options: { signal: AbortSignal },
      ) => {
        options.signal.addEventListener("abort", () => void close());
        finished = work({ newPage, close });
        return finished;
      },
    );

    const drawn = renderVideoCards(
      [
        { kind: "title", text: "One" },
        { kind: "title", text: "Two" },
      ],
      { colors: [], font: null },
      "9:16",
      50,
    );
    await loading;
    await vi.advanceTimersByTimeAsync(50);

    await expect(drawn).resolves.toBeNull();
    expect(close).toHaveBeenCalledTimes(1);
    expectCoreLog("warn", "Could not draw a video's cards in time");

    // Let the first card finish: a card started after the deadline would
    // call `newPage` again before this settles.
    release();
    await expect(finished).resolves.toBeNull();
    expect(newPage).toHaveBeenCalledTimes(1);
  });
});

describe("a browser stopped for capacity", () => {
  it("throws BrowserBusy instead of making the video without its cards", async () => {
    withBrowser.mockRejectedValueOnce(new BrowserBusy("deadline"));
    await expect(
      renderVideoCards(
        [{ kind: "title", text: "One" }],
        { colors: [], font: null },
        "9:16",
      ),
    ).rejects.toBeInstanceOf(BrowserBusy);
  });
});

describe("the caption font while cards are drawn", () => {
  it("returns no cards when the font is still loading as the budget ends", async () => {
    vi.useFakeTimers();
    try {
      captionFontsDir.mockReturnValue(new Promise(() => undefined));
      withBrowser.mockClear();
      const drawn = renderVideoCards(
        [{ kind: "title", text: "One" }],
        { colors: [], font: null },
        "9:16",
        50,
      );
      await vi.advanceTimersByTimeAsync(50);

      await expect(drawn).resolves.toBeNull();
      expect(withBrowser).not.toHaveBeenCalled();
      expectCoreLog("warn", "Could not draw a video's cards in time");
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns no cards when the font cannot be loaded", async () => {
    captionFontsDir.mockRejectedValue(new Error("font download failed"));
    withBrowser.mockClear();
    const entries = expectCoreLog("warn", "Could not draw a video's cards");

    const pngs = await renderVideoCards(
      [{ kind: "title", text: "One" }],
      { colors: [], font: null },
      "9:16",
    );

    expect(pngs).toBeNull();
    expect(withBrowser).not.toHaveBeenCalled();
    expect(entries.map((entry) => causeMessage(entry.cause))).toEqual([
      "font download failed",
    ]);
  });
});

describe("fitting a card in a bundled Core", () => {
  // tsx and tsup keep function names by wrapping them in `__name(...)`; the
  // card page has no such helper, so every card failed under `pnpm dev`.
  it("gives the page `__name` before it runs the fit", async () => {
    const evaluated: unknown[] = [];
    const page = {
      setViewport: async () => undefined,
      setRequestInterception: async () => undefined,
      on: () => undefined,
      setContent: async () => undefined,
      evaluate: async (script: unknown) => {
        evaluated.push(script);
        return true;
      },
      screenshot: async () => new Uint8Array([1]),
      close: async () => undefined,
    };
    withBrowser.mockImplementation(
      (work: (browser: unknown) => Promise<unknown>) =>
        work({ newPage: async () => page, close: async () => undefined }),
    );

    const pngs = await renderVideoCards(
      [{ kind: "title", text: "One" }],
      { colors: [], font: null },
      "9:16",
    );

    expect(pngs).toEqual([new Uint8Array([1])]);
    // Without it the brand's font never loads.
    expect(withBrowser).toHaveBeenLastCalledWith(
      expect.any(Function),
      expect.objectContaining({ network: true }),
    );
    const shim = evaluated.indexOf(CARD_PAGE_NAME_SHIM);
    const fit = evaluated.findIndex(
      (script) => typeof script === "function" && script.name === "fitCard",
    );
    expect(shim).toBeGreaterThanOrEqual(0);
    expect(shim).toBeLessThan(fit);
  });
});

const BRAND = { colors: ["#6400FF", "#FFFFFF"], font: "Inter" };

describe("video cards", () => {
  it("declines a card instead of truncating its offer or dropping a condition", async () => {
    withBrowser.mockClear();
    const pngs = await renderVideoCards(
      [
        {
          kind: "offer",
          text: "Our offer",
          detail: "A".repeat(142) + "limited to members",
        },
      ],
      BRAND,
      "9:16",
    );
    expect(pngs).toBeNull();
    expect(withBrowser).not.toHaveBeenCalled();
  });
  it("draws a card in the frame of its shape, inside the part no overlay covers", () => {
    for (const shape of ["9:16", "4:5", "1:1", "16:9"] as const) {
      const { frame, safe } = VIDEO_LAYOUTS[shape];
      const html = videoCardHtml({ kind: "title", text: "Hi" }, BRAND, shape);
      expect(html).toContain(`width:${frame.width}px;height:${frame.height}px`);
      // Two pixels in, so the card's soft edge stays inside the area too.
      expect(html).toContain(`left:${safe.left + 2}px;top:${safe.top + 2}px`);
    }
  });

  it("uses the brand's colour, with ink that reads on it", () => {
    expect(cardColours(BRAND)).toEqual({ fill: "#6400FF", ink: "#FFFFFF" });
    expect(cardColours({ colors: ["#FFE600"], font: null })).toEqual({
      fill: "#FFE600",
      ink: "#101010",
    });
    // A brand without a usable colour gets a near-black card.
    expect(cardColours({ colors: ["purple"], font: null }).fill).toBe(
      "#101010",
    );
  });

  it("keeps at least 4.5:1 text contrast on vivid and mid-tone brand colours", () => {
    for (const [fill, ink] of [
      ["#00FF00", "#101010"],
      ["#777777", "#000000"],
      ["#0000FF", "#FFFFFF"],
    ] as const) {
      expect(cardColours({ colors: [fill], font: null })).toEqual({
        fill,
        ink,
      });
    }
  });

  it("loads the brand's font by name, and only a plain family name", () => {
    expect(
      videoCardHtml({ kind: "title", text: "Hi" }, BRAND, "9:16"),
    ).toContain("fonts.googleapis.com/css2?family=Inter:");
    const odd = videoCardHtml(
      { kind: "title", text: "Hi" },
      { colors: [], font: 'Inter"><script>' },
      "9:16",
    );
    expect(odd).not.toContain("googleapis");
    expect(odd).not.toContain("<script>");
  });

  it("shows each kind's own parts and escapes the words", () => {
    const point = videoCardHtml(
      { kind: "point", number: 2, text: "Ships in <24h> & free" },
      BRAND,
      "4:5",
    );
    expect(point).toContain('<p class="number">2</p>');
    expect(point).toContain("Ships in &lt;24h&gt; &amp; free");
    expect(
      videoCardHtml({ kind: "label", label: "Myth", text: "x" }, BRAND, "1:1"),
    ).toContain('<p class="label">Myth</p>');
    expect(
      videoCardHtml(
        { kind: "offer", text: "20% off", detail: "until Friday" },
        BRAND,
        "16:9",
      ),
    ).toMatch(/class="big">20% off<\/p><p class="text">until Friday/);
    expect(
      videoCardHtml(
        { kind: "date", date: "3 December", text: "Doors open" },
        BRAND,
        "9:16",
      ),
    ).toContain('<p class="big">3 December</p>');
  });

  it("carries only the words it is given: no name or link of ours", () => {
    const html = videoCardHtml(
      { kind: "title", text: "Fresh beans" },
      BRAND,
      "9:16",
    );
    expect(html.toLowerCase()).not.toMatch(/sokosumi|soko bot|cuso/);
  });
});

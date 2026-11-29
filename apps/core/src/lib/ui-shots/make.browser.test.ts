import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Browser, launch } from "puppeteer-core";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CAN_RUN_FFMPEG, HAS_FFPROBE, probeVideo } from "@/test/ffprobe";

/** A Chrome on this machine: GitHub's Ubuntu runners have one. */
const CHROME = [
  process.env.CHROMIUM_EXECUTABLE_PATH,
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((candidate) => candidate && existsSync(candidate));

const { fetched, ssrfSafeFetch, ssrfSafeStreamFetch, site } = vi.hoisted(() => {
  const fetched: string[] = [];
  const site = new Map<string, { type: string; body: string | Buffer }>();
  const answer = async (url: string) => {
    fetched.push(url);
    const file = site.get(url);
    // As the SSRF guard does for an address it will not reach.
    if (!file) throw new Error(`No fixture for ${url}`);
    return new Response(
      typeof file.body === "string" ? file.body : new Uint8Array(file.body),
      {
        status: 200,
        headers: { "content-type": file.type },
      },
    );
  };
  return {
    fetched,
    site,
    ssrfSafeFetch: vi.fn(answer),
    ssrfSafeStreamFetch: vi.fn(answer),
  };
});

vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch,
  ssrfSafeStreamFetch,
}));

vi.mock("@/lib/site-capture", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-capture")>()),
  withBrowser: async <T>(work: (browser: Browser) => Promise<T>) => {
    const browser = await launch({ executablePath: CHROME, headless: true });
    try {
      return await work(browser);
    } finally {
      await browser.close().catch(() => undefined);
    }
  },
}));

import { captureSite } from "./capture";
import { UI_SHOTS_TOO_LONG } from "./errors";
import { makeUiShots } from "./make";

const SHOP = "https://shop.example.com";

beforeAll(async () => {
  const png = await sharp({
    create: { width: 32, height: 32, channels: 3, background: "#3366ff" },
  })
    .png()
    .toBuffer();
  site.set(`${SHOP}/robots.txt`, {
    type: "text/plain",
    body: "User-agent: *\nAllow: /",
  });
  site.set(`${SHOP}/`, {
    type: "text/html",
    body: `<!doctype html><html class="theme-light"><head>
<link rel="stylesheet" href="/app.css">
<script src="https://tracker.example.net/t.js"></script>
</head><body class="home">
<header><h1 id="hero">Ship faster</h1></header>
<img src="/shot.png" onerror="parent.leak=1" alt="The app">
<a href="javascript:alert(1)">Open</a>
<script>document.body.dataset.ran = "yes"</script>
<iframe src="https://ads.example.net/"></iframe>
</body></html>`,
  });
  site.set(`${SHOP}/app.css`, {
    type: "text/css",
    body: `@font-face{font-family:Brand;src:url(/brand.woff2) format("woff2")}
body{font-family:Brand,sans-serif}h1{color:rgb(10,20,30)}`,
  });
  site.set(`${SHOP}/brand.woff2`, {
    type: "font/woff2",
    body: Buffer.from("wOF2-fixture"),
  });
  site.set(`${SHOP}/shot.png`, { type: "image/png", body: png });
});

describe.runIf(Boolean(CHROME))("capturing a page for UI shots", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await launch({ executablePath: CHROME, headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });

  it("loads every request through the guard and keeps no script", async () => {
    fetched.length = 0;
    const context = await browser.createBrowserContext();
    const captured = await captureSite(context, [`${SHOP}/`], "#hero", {
      evalLane: false,
      checkTime: () => undefined,
    });
    await context.close();

    // Chrome fetched nothing itself: each request it made is one the guard
    // answered, the tracker and the ad frame refused like private hosts.
    expect(new Set(fetched)).toEqual(
      new Set([
        `${SHOP}/robots.txt`,
        `${SHOP}/`,
        `${SHOP}/app.css`,
        `${SHOP}/shot.png`,
        `${SHOP}/brand.woff2`,
        `${SHOP}/favicon.ico`,
        "https://tracker.example.net/t.js",
        "https://ads.example.net/",
      ]),
    );
    const [page] = captured.pages;
    expect(page!.html).not.toMatch(/<script|<iframe|onerror|javascript:/i);
    expect(page!.html).toContain("Ship faster");
    expect(page!.html).toContain('src="data:image/png;base64,');
    expect(captured.css).toContain("data:font/woff2;base64,");
    expect(captured.css).not.toContain(`${SHOP}/brand.woff2`);
    expect(captured.htmlClass).toBe("theme-light");
    expect(page!.focus).toEqual({
      x: expect.any(Number),
      y: expect.any(Number),
    });
  }, 60_000);
});

describe.runIf(Boolean(CHROME) && CAN_RUN_FFMPEG)("making UI shots", () => {
  it("films an eval web world page with no request at all", async () => {
    fetched.length = 0;
    ssrfSafeFetch.mockClear();
    ssrfSafeStreamFetch.mockClear();
    const made = await makeUiShots({
      urls: ["https://cal.com/pricing"],
      spec: { shape: "1:1", style: "pan", stills: 2 },
      evalLane: true,
      budgetMs: 200_000,
    });

    expect(ssrfSafeFetch).not.toHaveBeenCalled();
    expect(ssrfSafeStreamFetch).not.toHaveBeenCalled();
    expect([made.width, made.height, made.seconds]).toEqual([1080, 1080, 9]);
    expect(made.stills).toHaveLength(2);
    for (const still of made.stills) {
      const meta = await sharp(still).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual([
        "png",
        1080,
        1080,
      ]);
    }
    expect(Buffer.from(made.video.subarray(4, 8)).toString("ascii")).toBe(
      "ftyp",
    );
    if (HAS_FFPROBE) {
      const dir = await mkdtemp(path.join(tmpdir(), "uishots-probe-"));
      try {
        const file = path.join(dir, "shots.mp4");
        await writeFile(file, made.video);
        expect(await probeVideo(file)).toEqual({
          codec_name: "h264",
          width: 1080,
          height: 1080,
          pix_fmt: "yuv420p",
          nb_read_frames: "270",
        });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }, 240_000);

  it("past its budget fails as too long and leaves no file behind", async () => {
    const before = (await readdir(tmpdir())).filter((name) =>
      name.startsWith("ui-shots-"),
    ).length;
    await expect(
      makeUiShots({
        urls: ["https://cal.com/pricing"],
        spec: { shape: "16:9", style: "arc", stills: 0 },
        evalLane: true,
        budgetMs: 1,
      }),
    ).rejects.toThrow(UI_SHOTS_TOO_LONG);
    // The browser and its work wind down after the refusal.
    await vi.waitFor(async () => {
      const after = (await readdir(tmpdir())).filter((name) =>
        name.startsWith("ui-shots-"),
      ).length;
      expect(after).toBeLessThanOrEqual(before);
    });
  }, 60_000);
});

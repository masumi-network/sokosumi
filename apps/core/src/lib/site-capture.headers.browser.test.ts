import { existsSync } from "node:fs";
import { type Browser, launch } from "puppeteer-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pinHeaders } from "./site-capture";

/** A Chrome on this machine: GitHub's Ubuntu runners have one. */
const CHROME = [
  process.env.CHROMIUM_EXECUTABLE_PATH,
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((candidate) => candidate && existsSync(candidate));

let browser: Browser | undefined;

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface Pinned {
  scrollY: number;
  height: number;
  header: Box & { position: string; visibility: string };
  other: (Box & { visibility: string }) | null;
  /** Whether a visitor sees `#other`: no ancestor hides it. */
  otherSeen: boolean | null;
}

/** Scrolls a phone page down, then pins its headers as a tall capture does. */
async function pin(body: string): Promise<Pinned> {
  const page = await browser!.newPage();
  try {
    await page.setViewport({ width: 390, height: 844 });
    await page.setContent(
      `<!DOCTYPE html><style>html{scroll-behavior:smooth}body{margin:0;font:16px sans-serif}h1{margin:0;font-size:32px}section{height:3000px}</style>${body}`,
      { waitUntil: "load" },
    );
    await page.evaluate("window.scrollTo(0, 1500)");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    // The bundler's `__name` wrapper, as the capture's page has it.
    const height = (await page.evaluate(
      `(globalThis.__name = (fn) => fn, (${pinHeaders.toString()})())`,
    )) as number;
    return {
      height,
      ...((await page.evaluate(`(() => {
        const box = (element) => {
          const { top, left, width, height } = element.getBoundingClientRect();
          return { top, left, width, height };
        };
        const header = document.querySelector("header");
        const style = getComputedStyle(header);
        const other = document.querySelector("#other");
        return {
          scrollY: window.scrollY,
          header: { position: style.position, visibility: style.visibility, ...box(header) },
          other: other && { visibility: getComputedStyle(other).visibility, ...box(other) },
          otherSeen: other && other.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
        };
      })()`)) as Omit<Pinned, "height">),
    };
  } finally {
    await page.close();
  }
}

describe.runIf(Boolean(CHROME))("headers on a tall capture", () => {
  beforeAll(async () => {
    browser = await launch({
      executablePath: CHROME,
      headless: true,
      timeout: 60_000,
    });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  it("pins a fixed header at the page's top, at once even with smooth scrolling", async () => {
    const pinned = await pin(
      `<header style="position:fixed;top:16px;left:0;right:0;height:56px;background:#fff">Logo</header><main style="padding-top:96px"><h1>Stay sharp</h1><section></section></main><div id="other" style="position:fixed;bottom:12px;left:12px;right:12px;height:200px">Cookies</div>`,
    );
    expect(pinned.scrollY).toBe(0);
    expect(pinned.height).toBeGreaterThan(3000);
    expect(pinned.header).toEqual({
      position: "absolute",
      visibility: "visible",
      top: 16,
      left: 0,
      width: 390,
      height: 56,
    });
    expect(pinned.otherSeen).toBe(false);
  });

  it("hides a fixed header that covers the headline even at the top (Odrivyn's offer page)", async () => {
    const pinned = await pin(
      `<header style="position:fixed;top:16px;left:0;right:0;height:56px;background:#fff">Logo</header><main style="padding-top:56px"><h1>Try Odrivyn in one real meeting for $3</h1><section></section></main>`,
    );
    expect(pinned.header.visibility).toBe("hidden");
  });

  it("keeps a full-screen fixed app shell, which is the page itself", async () => {
    const pinned = await pin(
      `<header style="height:56px">Logo</header><div id="other" style="position:fixed;inset:0;overflow:auto"><h1>Your dashboard</h1><section></section></div>`,
    );
    expect(pinned.otherSeen).toBe(true);
  });

  it("puts a sticky header back in the page's flow", async () => {
    const pinned = await pin(
      `<header style="position:sticky;top:0;height:56px;background:#fff">Logo</header><main><h1>Stay sharp</h1><section></section></main>`,
    );
    expect(pinned.header).toEqual({
      position: "relative",
      visibility: "visible",
      top: 0,
      left: 0,
      width: 390,
      height: 56,
    });
  });

  it("hides a covering header with the navigation that sets itself visible", async () => {
    const pinned = await pin(
      `<header style="position:fixed;top:16px;left:0;right:0;height:56px;background:#fff"><nav id="other" style="visibility:visible;height:56px">Menu</nav></header><main style="padding-top:56px"><h1>Try it in one meeting</h1><section></section></main>`,
    );
    expect(pinned.header.visibility).toBe("hidden");
    expect(pinned.otherSeen).toBe(false);
  });

  it("keeps a sticky product picture where the page's flow puts it", async () => {
    const pinned = await pin(
      `<header style="height:56px">Logo</header><main><h1 style="height:344px">Stay sharp</h1><div style="height:2000px"><div id="other" style="position:sticky;top:80px;width:300px;height:240px;background:#06f"></div></div><section></section></main>`,
    );
    expect(pinned.otherSeen).toBe(true);
    expect(pinned.other).toEqual({
      visibility: "visible",
      top: 400,
      left: 0,
      width: 300,
      height: 240,
    });
  });

  it("keeps a child positioned against a sticky header in its place", async () => {
    const pinned = await pin(
      `<div style="height:40px">Offer</div><header style="position:sticky;top:0;margin:0 20px;height:56px;background:#fff"><button id="other" style="position:absolute;top:8px;right:10px;width:80px;height:40px;padding:0;border:0">Menu</button></header><main><h1>Stay sharp</h1><section></section></main>`,
    );
    expect(pinned.header).toEqual({
      position: "relative",
      visibility: "visible",
      top: 40,
      left: 20,
      width: 350,
      height: 56,
    });
    expect(pinned.otherSeen).toBe(true);
    expect(pinned.other).toEqual({
      visibility: "visible",
      top: 48,
      left: 280,
      width: 80,
      height: 40,
    });
  });

  it("hides a fixed header that narrows to its positioned ancestor", async () => {
    const pinned = await pin(
      `<div style="position:relative;width:200px"><header style="position:fixed;top:0;left:0;right:0;height:56px;background:#fff">Logo</header></div><main style="padding-top:96px"><h1>Stay sharp</h1><section></section></main>`,
    );
    expect(pinned.header).toMatchObject({ top: 0, left: 0, width: 200 });
    expect(pinned.header.visibility).toBe("hidden");
  });
});

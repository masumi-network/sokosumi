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

interface Pinned {
  scrollY: number;
  height: number;
  header: { position: string; visibility: string; top: number };
  bar: string | null;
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
        const header = document.querySelector("header");
        const style = getComputedStyle(header);
        const bar = document.querySelector("#bar");
        return {
          scrollY: window.scrollY,
          header: { position: style.position, visibility: style.visibility, top: header.getBoundingClientRect().top },
          bar: bar && getComputedStyle(bar).visibility,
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
      `<header style="position:fixed;top:16px;left:0;right:0;height:56px;background:#fff">Logo</header><main style="padding-top:96px"><h1>Stay sharp</h1><section></section></main><div id="bar" style="position:fixed;bottom:12px;left:12px;right:12px;height:200px">Cookies</div>`,
    );
    expect(pinned.scrollY).toBe(0);
    expect(pinned.height).toBeGreaterThan(3000);
    expect(pinned.header).toEqual({
      position: "absolute",
      visibility: "visible",
      top: 16,
    });
    expect(pinned.bar).toBe("hidden");
  });

  it("hides a fixed header that covers the headline even at the top (Odrivyn's offer page)", async () => {
    const pinned = await pin(
      `<header style="position:fixed;top:16px;left:0;right:0;height:56px;background:#fff">Logo</header><main style="padding-top:56px"><h1>Try Odrivyn in one real meeting for $3</h1><section></section></main>`,
    );
    expect(pinned.header.visibility).toBe("hidden");
  });

  it("puts a sticky header back in the page's flow", async () => {
    const pinned = await pin(
      `<header style="position:sticky;top:0;height:56px;background:#fff">Logo</header><main><h1>Stay sharp</h1><section></section></main>`,
    );
    expect(pinned.header).toEqual({
      position: "static",
      visibility: "visible",
      top: 0,
    });
  });
});

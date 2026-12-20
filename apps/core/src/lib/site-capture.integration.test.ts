import sharp from "sharp";
import { expect, it } from "vitest";
import { isBlank, settleInPage, withBrowser } from "@/lib/site-capture";

it("tells a page that never drew from a plain page with a few words", async () => {
  const flat = await sharp({
    create: { width: 390, height: 844, channels: 3, background: "#f3f4f4" },
  })
    .jpeg()
    .toBuffer();
  expect(await isBlank(flat)).toBe(true);

  const fewWords = await sharp(flat)
    .composite([
      {
        input: Buffer.from(
          `<svg width="390" height="844"><text x="40" y="420" font-size="28" fill="#111">Coming soon</text></svg>`,
        ),
      },
    ])
    .jpeg()
    .toBuffer();
  expect(await isBlank(fewWords)).toBe(false);
});

/** An app that shows grey skeleton bars, then its words once its data arrives. */
const SKELETON_THEN_CONTENT = `<!doctype html><html><body>
<main id="app"><div class="h-8 w-64 rounded animate-pulse bg-gray-200" style="width:256px;height:32px;background:#e5e7eb"></div><div class="skeleton-line" style="width:200px;height:16px;background:#e5e7eb"></div></main>
<script>
  setTimeout(() => {
    document.getElementById("app").innerHTML = "<h1>Mint NFTs on Cardano</h1><p>Real content</p>";
  }, 1500);
</script>
</body></html>`;

/** Real Chromium on opt-in: `SITE_CAPTURE_BROWSER_TEST=1` with a working `CHROMIUM_EXECUTABLE_PATH`. */
const withChromium = it.runIf(process.env.SITE_CAPTURE_BROWSER_TEST === "1");

withChromium(
  "waits for an app's skeleton to be replaced before a screenshot",
  async () => {
    const text = await withBrowser(async (browser) => {
      const page = await browser.newPage();
      try {
        await page.setViewport({ width: 390, height: 844 });
        await page.setContent(SKELETON_THEN_CONTENT, { waitUntil: "load" });
        const started = Date.now();
        await page.evaluate(settleInPage, 8_000, 700, 0);
        const waited = Date.now() - started;
        expect(waited).toBeGreaterThanOrEqual(1_400);
        expect(waited).toBeLessThan(6_000);
        return page.evaluate(() => document.body.innerText);
      } finally {
        await page.close();
      }
    });
    expect(text).toContain("Mint NFTs on Cardano");
  },
  60_000,
);

withChromium(
  "gives up at its limit on a page that never stops loading",
  async () => {
    await withBrowser(async (browser) => {
      const page = await browser.newPage();
      try {
        await page.setContent(
          `<!doctype html><html><body><div class="spinner" style="width:40px;height:40px"></div></body></html>`,
          { waitUntil: "load" },
        );
        const started = Date.now();
        await page.evaluate(settleInPage, 1_500, 700, 0);
        expect(Date.now() - started).toBeLessThan(4_000);
      } finally {
        await page.close();
      }
    });
  },
  60_000,
);

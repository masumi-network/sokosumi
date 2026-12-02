import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user whose site sits behind bot protection: from the SEO start form,
// "Let our crawler in" opens the SokosumiSeoBot page in a new tab, and that page
// shows every value whole (the user agent, the Cloudflare rule) with no sideways
// scroll. Nothing is created; each size signs up its own disposable inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

async function openSeo(page: Page) {
  const you = page.getByRole("link", { name: "You", exact: true });
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  const sidebarSeo = page.getByRole("link", { name: "SEO", exact: true });
  await you.or(showSidebar).or(sidebarSeo).first().waitFor();
  if (await you.isVisible()) {
    await you.click();
    await page.getByTestId("you-seo").click();
  } else {
    if (await showSidebar.isVisible()) await showSidebar.click();
    await sidebarSeo.click();
  }
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("a new user opens the crawler page from the SEO start form", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({
        viewport,
        isMobile: size !== "desktop",
        hasTouch: size !== "desktop",
      });
      const errors: string[] = [];
      // Both the app page and the crawler tab report their errors.
      context.on("page", (p) =>
        p.on("pageerror", (e) => errors.push(e.message)),
      );
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);

      await page.goto(`${BASE_URL}/signup`);
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("E2E");
      await page.getByRole("textbox", { name: "Last name" }).fill("Tester");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      await page.waitForURL(`${BASE_URL}/`);

      await openSeo(page);
      await page
        .getByRole("heading", { name: "Start your first SEO audit" })
        .waitFor();
      const [crawler] = await Promise.all([
        context.waitForEvent("page"),
        page.getByRole("link", { name: "Let our crawler in" }).click(),
      ]);
      await crawler
        .getByRole("heading", { name: "SokosumiSeoBot", level: 1 })
        .waitFor();
      await crawler.screenshot({
        path: `${RESULTS_DIR}seo-crawler-${size}.png`,
        fullPage: true,
      });

      const cut = await crawler.evaluate(() => ({
        page:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
        values: [...document.querySelectorAll("pre, code")]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.textContent),
      }));
      await context.close();
      assert.equal(cut.page, 0, `page overflows by ${cut.page}px`);
      assert.deepEqual(cut.values, [], "values cut off");
      assert.deepEqual(errors, []);
    });
  });
}

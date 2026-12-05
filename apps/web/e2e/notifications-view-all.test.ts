import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { openHome, signUpWithSokoBot } from "./sign-up-with-soko-bot.ts";

// A new user reaches the Notification Center from the header bell: on a
// phone the bell is a link to the page; wider, it opens the panel and
// "View all notifications" opens the page. Arriving there, focus must not
// sit on the bell, whose tooltip then covered the page's Mark all read.
// Each size signs up a new throwaway user; nothing is paid for or connected.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    test("the bell leads to the notifications page", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithSokoBot(page, BASE_URL, {
        bot: "Wren",
        lastName: `notifications ${name}`,
      });
      await openHome(page, name === "phone");

      const banner = page.getByRole("banner");
      const bell = banner.getByRole(name === "phone" ? "link" : "button", {
        name: /notification/i,
      });
      await bell.click();
      if (name !== "phone") {
        const panel = page.getByRole("dialog", { name: "Notifications" });
        await panel
          .getByRole("link", { name: "View all notifications" })
          .click();
        await panel.waitFor({ state: "detached" });
      }
      await page.waitForURL(/\/notifications$/);
      await page
        .getByRole("heading", { level: 1, name: "Notifications" })
        .waitFor();
      await page.getByRole("tablist", { name: "Notification view" }).waitFor();

      // The phone's bell is a plain link with no tooltip; it keeps the focus
      // its tap gave it.
      if (name !== "phone") {
        assert.equal(
          await bell.evaluate((element) => element === document.activeElement),
          false,
        );
      }
      assert.equal(await page.getByRole("tooltip").count(), 0);
      await page.screenshot({
        path: `${RESULTS_DIR}notifications-view-all-${name}.png`,
      });
      await context.close();
      assert.deepEqual(errors, []);
    });
  });
}

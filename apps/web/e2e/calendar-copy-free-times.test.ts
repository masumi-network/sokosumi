import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * Copy free times: a new user opens the Calendar's two-week agenda, presses
 * Copy free times › 1 hour and gets one line per day with free time plus the
 * time zone on the clipboard. Nothing is saved.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("Copy free times puts your free hours on the clipboard", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
        timezoneId: "America/Los_Angeles",
      });
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: BASE_URL,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);

      // Two weeks always hold a free weekday hour, whatever the clock says.
      await page.goto(`${BASE_URL}/calendar?view=agenda`);
      await page.getByRole("button", { name: "Copy free times" }).click();
      await page
        .getByText("Only calendars Sokosumi can see count.", { exact: false })
        .waitFor();
      await page.getByRole("button", { name: "1 hour" }).click();
      await page.getByText("Free times copied").waitFor();

      const text = await page.evaluate(() => navigator.clipboard.readText());
      const lines = text.split("\n");
      assert.equal(lines.at(-1), "Times in America/Los_Angeles");
      assert.ok(lines.length >= 2 && lines.length <= 6, text);
      for (const line of lines.slice(0, -1))
        assert.match(line, /^\w{3}, \w{3} \d{1,2}: \d{1,2}:\d{2}/, line);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      assert.equal(overflow, false, "no sideways scroll");
      await page.screenshot({
        path: `${RESULTS_DIR}calendar-copy-free-times-${name}.png`,
      });
      assert.deepEqual(errors, []);
    });
  });
}

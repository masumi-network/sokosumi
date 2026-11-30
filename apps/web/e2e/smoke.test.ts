import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";

const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];
const PAGES = ["/signin", "/signup"];

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name, ...viewport } of PROJECTS) {
  describe(name, () => {
    for (const path of PAGES) {
      test(`${path} loads without overflow or console errors`, async () => {
        const context = await browser.newContext({ viewport });
        const page = await context.newPage();
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("console", (m) => {
          if (m.type() === "error") errors.push(m.text());
        });

        const response = await page.goto(BASE_URL + path);
        assert.ok(response?.ok(), `${path} status ${response?.status()}`);
        await page
          .locator('[data-testid="auth-field-email"]')
          .waitFor({ state: "visible" });
        await page.waitForLoadState("load");
        // Screen readers jump straight to the form through the main landmark.
        const formInMain = await page
          .getByRole("main")
          .locator('[data-testid="auth-field-email"]')
          .count();

        await page.screenshot({
          path: `${RESULTS_DIR}${name}${path.replace("/", "-")}.png`,
        });
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
        await context.close();
        assert.equal(overflow, 0, `${path} overflows by ${overflow}px`);
        assert.equal(
          formInMain,
          1,
          `${path} has no main landmark around the form`,
        );
        assert.deepEqual(errors, []);
      });
    }
  });
}

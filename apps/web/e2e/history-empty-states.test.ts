import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new Organization's empty credit history, one new user per size: the
 * empty state stands alone (no "No results found" count above it on a
 * phone), and a search marks the old results busy until its answer arrives.
 * Free only: nothing is spent.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const QUERY = "e2e-no-such-transaction";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true, hasTouch: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true, hasTouch: true },
  {
    name: "desktop",
    width: 1440,
    height: 900,
    isMobile: false,
    hasTouch: false,
  },
];

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  browser = await chromium.launch();
});
afterAll(() => browser?.close());

for (const { name, width, height, isMobile, hasTouch } of PROJECTS) {
  describe(`history empty states ${name}`, () => {
    test("an empty ledger shows one empty state, and a search says it is loading", async () => {
      const context = await browser.newContext({
        viewport: { width, height },
        isMobile,
        hasTouch,
      });
      // Released and closed in `finally`, so a failed step never leaves the
      // held request or the browser context open.
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pageErrors: string[] = [];
      try {
        const page = await context.newPage();
        page.on("pageerror", (error) => pageErrors.push(error.message));

        await signUpWithOrganization(page, BASE_URL);
        await page.goto(`${BASE_URL}/history`);
        await page
          .getByRole("heading", { name: "No transactions yet" })
          .waitFor();
        // The zero count stays for screen readers (sr-only, 1px) but must not
        // show above the empty state. Scoped to main: a route kept hidden in
        // <Activity> can hold a second toolbar.
        const countBox = await page
          .getByRole("main")
          .getByText("No results found")
          .boundingBox();
        assert.ok(
          !countBox || countBox.width <= 1,
          "the zero count repeats the empty state",
        );
        await page.screenshot({
          path: `${RESULTS_DIR}${name}-history-none.png`,
        });

        // Hold the search's page load so its in-between state can be read.
        await page.route(
          (url) => url.pathname === "/history" && url.searchParams.has("q"),
          async (route) => {
            await held;
            await route.continue();
          },
        );
        await page.getByRole("searchbox").fill(QUERY);
        const busy = page.locator('main [aria-busy="true"]');
        await busy.waitFor();
        assert.equal(
          await busy.locator('[data-slot="button-loading-bar"]').count(),
          1,
          "no loading bar over the old results",
        );
        await page.screenshot({
          path: `${RESULTS_DIR}${name}-history-busy.png`,
        });
        release();

        await page
          .getByRole("heading", { name: `No results for “${QUERY}”` })
          .waitFor();
        await busy.waitFor({ state: "detached" });
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
        assert.equal(overflow, 0, `/history overflows by ${overflow}px`);
      } finally {
        release();
        await context.close();
      }
      assert.deepEqual(pageErrors, []);
    });
  });
}

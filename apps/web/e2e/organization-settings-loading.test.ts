import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new owner opens Settings from the workspace menu on a slow line: the
 * settings page's loading state shows at once, then the page; on a phone or
 * tablet the sidebar drawer closes instead of covering the page.
 * Each size signs up a new throwaway user; nothing is paid for or sent.
 */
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
    test("Settings shows its loading state, then the page, with the drawer closed", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);

      const showSidebar = page.getByRole("button", { name: "Show sidebar" });
      if (await showSidebar.isVisible()) {
        await showSidebar.click();
      }
      await page
        .getByRole("button", { name: "Ada Test Studio", exact: true })
        .first()
        .click();

      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 2000,
        downloadThroughput: 50_000,
        uploadThroughput: 50_000,
      });
      await page.getByRole("menuitem", { name: "Settings" }).click();

      await page
        .getByRole("status")
        .filter({ hasText: "Loading organization settings" })
        .waitFor();
      await page.screenshot({
        path: `${RESULTS_DIR}organization-settings-loading-${name}.png`,
      });

      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      await page
        .getByRole("heading", { level: 1, name: "Ada Test Studio" })
        .waitFor();
      assert.equal(new URL(page.url()).pathname, "/organization");
      // The drawer is a dialog on phones and tablets; it must be gone.
      assert.equal(
        await page.getByRole("dialog").count(),
        0,
        "sidebar drawer closed",
      );
      await page.screenshot({
        path: `${RESULTS_DIR}organization-settings-loaded-${name}.png`,
      });

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

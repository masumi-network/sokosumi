import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithSokoBot } from "./sign-up-with-soko-bot.ts";

// A new user in a Personal workspace opens Company. They have no
// organization, so the page offers to create one, and that opens the
// organization wizard. The wizard is closed again; nothing is created.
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
    test("Company in a Personal workspace offers an organization", async () => {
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
        bot: "Pip",
        lastName: `company ${name}`,
      });
      if (name === "phone") {
        // A phone's chat room hides the tab bar and the sidebar; the
        // sidebar opens from the Chats list's header.
        await page.getByRole("link", { name: "Back to chats" }).click();
        await page.getByRole("button", { name: "Show sidebar" }).click();
      }
      await page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("button", { name: "Company" })
        .click();
      await page.getByRole("link", { name: "Overview" }).click();
      await page.waitForURL(/\/company$/);

      const main = page.getByRole("main").filter({ visible: true });
      await main
        .getByText("Create an organization workspace to keep", { exact: false })
        .waitFor();
      await page.screenshot({ path: `${RESULTS_DIR}company-${name}.png` });
      const create = main.getByRole("button", {
        name: "Create organization workspace",
      });
      await create.click();
      const wizard = page.getByRole("dialog", { name: "Create organization" });
      await wizard.waitFor();
      await page.keyboard.press("Escape");
      await wizard.waitFor({ state: "hidden" });
      // Radix moves focus on close after a timeout; wait for it.
      await page.waitForFunction(
        (button) => button === document.activeElement,
        await create.elementHandle(),
        { timeout: 5_000 },
      );
      await context.close();
      assert.deepEqual(errors, []);
    });
  });
}

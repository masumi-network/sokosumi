import assert from "node:assert/strict";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new workspace bot's console, Advanced view: it says the bot has not acted
 * on its own yet (not "never" with a done tick), and offers no memory reset
 * while there is nothing to forget.
 */
const BASE_URL = resolveBaseUrl(process.env);

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("a new workspace bot's console has honest empty states", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);
      // Home links the team's Soko Bots; the tablet keeps it behind a toggle.
      const showSidebar = page.getByRole("button", { name: "Show sidebar" });
      if (name === "tablet" && (await showSidebar.isVisible())) {
        await showSidebar.click();
      }
      await page.getByRole("link", { name: "Soko Bots" }).first().click();
      await page.waitForURL(`${BASE_URL}/agents`);

      await page.getByRole("button", { name: "New Soko Bot" }).click();
      await page.getByRole("textbox", { name: "Name" }).fill("Team Helper");
      await page.getByRole("button", { name: "Create" }).click();
      await page.waitForURL(/\/soko-bots\/[^/?]+$/);
      await page.getByRole("switch", { name: "Advanced" }).click();
      await page.getByText("No memory yet.").waitFor();

      const notYet = await page
        .getByText("It hasn't acted on its own yet.")
        .count();
      const never = await page
        .getByText("Last acted on its own never.")
        .count();
      const reset = await page
        .getByRole("button", { name: "Reset", exact: true })
        .count();
      await context.close();

      assert.equal(notYet, 1, "not-yet line for a bot that never acted");
      assert.equal(never, 0, '"Last acted on its own never."');
      assert.equal(reset, 0, "memory Reset offered with nothing to reset");
      assert.deepEqual(errors, []);
    });
  });
}

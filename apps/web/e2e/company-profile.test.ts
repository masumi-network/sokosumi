import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new organization fills its Company profile from a section that is not
 * Legal entity: the sheet asks for the legal name too, and the profile stays
 * inside the screen. A data room's "Edit the profile" opens that profile.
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

    test("a new company profile saves from any section and its room links back", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);
      await page.goto(`${BASE_URL}/company/profile`);
      // Wider screens keep a hidden copy of the route mounted; act on the shown one.
      await page
        .getByText("No legal name yet")
        .filter({ visible: true })
        .waitFor();

      // Addresses first: its sheet must ask for the legal name it needs.
      await page
        .locator("section")
        .filter({
          has: page.getByRole("heading", { name: "Addresses and contact" }),
        })
        .getByRole("button", { name: "Add" })
        .filter({ visible: true })
        .click();
      await page.getByLabel("Legal name").fill("Ada Labs AG");
      await page.getByLabel("Registered office").fill("1 Test Street, Zurich");
      await page.getByRole("button", { name: "Save" }).click();
      await page.getByText("Profile saved").waitFor();
      await page
        .getByRole("heading", { name: "Ada Labs AG" })
        .filter({ visible: true })
        .waitFor();

      // Nothing on the profile reaches past the screen's right edge.
      const overflow = await page.evaluate(() =>
        [...document.querySelectorAll("main *")]
          .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
          .map((el) => el.tagName),
      );
      await page.screenshot({
        path: `${RESULTS_DIR}${name}-company-profile.png`,
      });

      await page.goto(`${BASE_URL}/company/data-rooms`);
      await page
        .getByRole("button", { name: "New data room" })
        .filter({ visible: true })
        .click();
      await page.getByLabel("Room name").fill("Seed round");
      await page.getByRole("button", { name: "Make data room" }).click();
      await page.waitForURL(/\/company\/data-rooms\/[^/?]+/);
      await page
        .getByRole("tab", { name: "Company" })
        .filter({ visible: true })
        .click();
      await page
        .getByRole("link", { name: "Edit the profile" })
        .filter({ visible: true })
        .click();
      await page.waitForURL(`${BASE_URL}/company/profile`);
      await context.close();

      assert.deepEqual(overflow, [], "profile fits the screen");
      assert.deepEqual(errors, []);
    });
  });
}

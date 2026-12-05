import assert from "node:assert/strict";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * Billing's error states for a new Organization owner: an empty coupon asks
 * for a code, a code Core rejects is marked on the field, and Choose plan
 * with the connection gone says so instead of doing nothing. Nothing is
 * bought: the coupon is made up and the plan click never leaves the browser.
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

    test("coupon and offline plan errors are shown", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      await signUpWithOrganization(page, BASE_URL);

      await page.goto(`${BASE_URL}/billing?tab=coupon`);
      const code = page.getByRole("textbox", { name: "Coupon code" });
      const submit = page.getByRole("button", { name: "Continue" });

      await submit.click();
      await page.getByText("Enter a coupon code").waitFor();

      await code.fill("NOT-A-REAL-CODE-E2E");
      await submit.click();
      await page
        .getByText("This coupon code isn't valid or has expired")
        .waitFor();
      assert.equal(await code.getAttribute("aria-invalid"), "true");
      // Focus returns to the field, so the reason under it is read out.
      assert.ok(await code.evaluate((el) => el === document.activeElement));

      await page.getByRole("tab", { name: "Subscription" }).click();
      await context.setOffline(true);
      await page.getByRole("button", { name: "Choose plan" }).first().click();
      await page
        .getByText("Failed to manage organization subscription")
        .waitFor();
      await context.setOffline(false);
      await context.close();
    });
  });
}

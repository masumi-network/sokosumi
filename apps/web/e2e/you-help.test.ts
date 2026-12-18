import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user opens You > Help. Support writes an email, and a browser with no
// mail app does nothing on the tap, so the row shows the address and a copy
// button that keyboard users reach with Tab.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("Help shows and copies the support address", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({
        viewport,
        permissions: ["clipboard-read", "clipboard-write"],
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await page.goto(`${BASE_URL}/signup`);
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("E2E");
      await page.getByRole("textbox", { name: "Last name" }).fill("Help");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      await page.waitForURL(`${BASE_URL}/chat`);

      if (size === "phone") {
        await page
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("link", { name: "You" })
          .click();
      } else {
        // Wider screens have the sidebar; the You page is the phone menu.
        await page.goto(`${BASE_URL}/you`);
      }
      await page
        .getByRole("navigation", { name: "You" })
        .getByRole("link", { name: "Help", exact: true })
        .click();
      await page.waitForURL(`${BASE_URL}/you/help`);

      const support = page.getByTestId("you-help-support");
      await support.waitFor();
      const address = support.getByText("info@sokosumi.com", { exact: true });
      assert.equal(
        await address.evaluate((el) => el.scrollWidth <= el.clientWidth),
        true,
        "the address is cut off",
      );

      // Keyboard path: Tab from the Support row lands on its copy button.
      await support.focus();
      await page.keyboard.press("Tab");
      const copy = page.getByRole("button", { name: "Copy support address" });
      assert.equal(
        await copy.evaluate((el) => el === document.activeElement),
        true,
        "Tab after Support reaches the copy button",
      );
      await page.keyboard.press("Enter");
      await page.getByText("Support address copied").waitFor();
      assert.equal(
        await page.evaluate(() => navigator.clipboard.readText()),
        "info@sokosumi.com",
      );
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      assert.equal(overflow, false, "the page scrolls sideways");
      await page.screenshot({ path: `${RESULTS_DIR}you-help-${size}.png` });

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

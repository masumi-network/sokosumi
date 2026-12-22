import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new owner reloads on the Organization wizard's last step instead of
// pressing Go to workspace. Setup still activates the Organization and offers
// the Soko Bot, instead of an app where every read fails. Nothing is paid for.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const ORGANIZATION = "Ada Reload Bakery";

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name, ...viewport } of PROJECTS) {
  describe(name, () => {
    test("a reload on the Organization's last step still leads to its Soko Bot setup", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await page.goto(`${BASE_URL}/`);
      await page.getByRole("link", { name: "Register" }).click();
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("Ada");
      await page.getByRole("textbox", { name: "Last name" }).fill(name);
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();

      await page.waitForURL((url) => url.pathname === "/setup");
      await page.getByRole("radio", { name: /Organization/ }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      const dialog = page.getByRole("dialog", { name: "Create organization" });
      await dialog.getByRole("textbox", { name: "Name" }).fill(ORGANIZATION);
      await dialog
        .getByRole("textbox", { name: "Website" })
        .fill("example.com");
      await dialog.getByRole("button", { name: "Continue" }).click();
      await dialog.getByRole("heading", { name: "Your logo" }).waitFor();
      await dialog
        .getByRole("button", { name: /^(Skip for now|Continue)$/ })
        .click();
      await dialog.getByRole("button", { name: "Finish setup" }).click();
      await dialog.getByRole("button", { name: "Go to workspace" }).waitFor();

      // The reload instead of Go to workspace.
      await page.reload();

      await page.waitForURL((url) => url.pathname === "/setup/assistant");
      await page
        .getByRole("main")
        .getByRole("heading", { name: "Name your Soko Bot" })
        .waitFor();
      await page.screenshot({
        path: `${RESULTS_DIR}onboarding-org-reload-${name}.png`,
      });

      // Later lands in the Organization: its name is on the switcher, which a
      // session without a workspace left as an empty placeholder.
      await page.getByRole("link", { name: "Later" }).click();
      await page.waitForURL((url) => url.pathname.startsWith("/chat"));
      if (viewport.width < 768) {
        await page.getByRole("button", { name: "Show sidebar" }).click();
      }
      await page
        .getByRole("button", { name: new RegExp(ORGANIZATION) })
        .first()
        .waitFor();
      await context.close();
      assert.deepEqual(errors, []);
    });
  });
}

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user with no social account opens Social posts, makes a Project from
// New post, writes a post for tomorrow and saves it as a draft. One quick
// pick lights up for the chosen time (on a Sunday, Monday is tomorrow and is
// not offered twice), the draft menu offers Discard draft rather than Cancel
// post and opens its confirmation, which is closed without discarding, and
// Performance does not blame filters nobody set.
// Each size signs up a new throwaway user; nothing is paid for or connected.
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
  browser = await chromium.launch();
});
afterAll(() => browser.close());

async function expectStep(page: Page, path: RegExp, heading: string) {
  await page.waitForURL(path);
  await page
    .getByRole("main")
    .getByRole("heading", { name: heading })
    .waitFor();
}

for (const { name, ...viewport } of PROJECTS) {
  describe(name, () => {
    test("a new user drafts a post and opens, then closes, Discard draft", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const shot = (step: string) =>
        page.screenshot({
          path: `${RESULTS_DIR}social-new-user-draft-${name}-${step}.png`,
        });

      await page.goto(`${BASE_URL}/`);
      await page.getByRole("link", { name: "Register" }).click();
      await expectStep(page, /\/signup/, "Create your account");
      const chip = page.getByRole("button", {
        name: `${mailbox.address} Change email`,
      });
      for (let attempt = 0; !(await chip.isVisible()); attempt++) {
        assert.ok(attempt < 3, "the email step never took the address");
        await page
          .getByRole("textbox", { name: "Email" })
          .fill(mailbox.address);
        await page.getByRole("button", { name: "Continue with email" }).click();
        await chip.waitFor({ timeout: 10_000 }).catch(() => {});
      }
      await page.getByRole("textbox", { name: "First name" }).fill("Ada");
      await page.getByRole("textbox", { name: "Last name" }).fill(name);
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await expectStep(page, /\/setup(\?|$)/, "How do you want to work?");
      await page.getByRole("button", { name: "Continue" }).click();
      await expectStep(page, /\/setup\/assistant(\?|$)/, "Name your Soko Bot");
      await page.getByRole("link", { name: "Later" }).click();
      await page.waitForURL(/\/chat(\?|$)/);

      await page.goto(`${BASE_URL}/social`);
      const main = page.getByRole("main");
      await main.getByRole("button", { name: "New post" }).click();
      await page.getByRole("menuitem", { name: /^Manual post/ }).click();
      await page.getByRole("option", { name: "Create project" }).click();
      await page.getByRole("textbox", { name: "Project name" }).fill("Bakery");
      await page.getByRole("button", { name: "Continue" }).click();
      await page
        .getByPlaceholder("Describe the campaign or initiative")
        .fill("Launch posts for a neighbourhood bakery.");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("button", { name: "Create project" }).click();

      const composer = page.getByRole("dialog", { name: "New post" });
      await composer
        .getByRole("textbox", { name: "Text" })
        .fill("Fresh sourdough from 7 AM on opening day.");
      await composer.getByRole("button", { name: /^Tomorrow / }).click();
      const pressed = composer.locator(
        '[aria-describedby][aria-pressed="true"]',
      );
      assert.equal(await pressed.count(), 1, "more than one quick pick lit");
      await shot("1-composer");
      await composer.getByRole("button", { name: "Save draft" }).click();
      await page.waitForURL(/tab=drafts/);

      await main
        .getByRole("button", { name: /^Post actions for this draft/ })
        .click();
      assert.equal(
        await page.getByRole("menuitem", { name: "Cancel post" }).count(),
        0,
      );
      await page.getByRole("menuitem", { name: "Discard draft" }).click();
      const alert = page.getByRole("alertdialog", {
        name: "Discard this draft?",
      });
      await alert.waitFor();
      await shot("2-discard");
      await alert.getByRole("button", { name: "Close" }).click();

      await main.getByRole("tab", { name: "Performance" }).click();
      await main
        .getByText("Connect an account to see its performance.")
        .waitFor();
      assert.equal(await main.getByText(/clear the filters/).count(), 0);
      await shot("3-performance");

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

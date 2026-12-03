import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user tags a contact in a Document: add a contact, start a New
// document in Files, type @ and pick the contact from the menu, then open the
// contact: "Mentioned in" lists the Document once Files has read the save,
// and its link opens it. Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const NAME = "Mira Testperson";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}document-mention-${size}-${step}.png`,
  });
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, isMobile, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("a new user tags a contact in a Document", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      const mailbox = await createMailbox();
      await page.goto(`${BASE_URL}/signup`);
      await page.getByLabel("Email").fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByLabel("First name").fill("E2E");
      await page.getByLabel("Last name").fill("Tester");
      await page
        .getByLabel("Code from the email")
        .fill(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      await page.waitForURL(`${BASE_URL}/`);

      await page.goto(`${BASE_URL}/contacts`);
      await page.getByRole("button", { name: "Add someone" }).waitFor();
      await page
        .getByRole("button", { name: "Add contact" })
        .filter({ visible: true })
        .click();
      const add = page.getByRole("dialog", { name: "Add contact" });
      await add.getByLabel("Name").fill(NAME);
      await add.getByRole("button", { name: "Add contact" }).click();
      const panel = page.getByRole("dialog", { name: NAME });
      await panel
        .getByText(/No Documents mention Mira Testperson yet/)
        .waitFor();
      await page.keyboard.press("Escape");

      await page.goto(`${BASE_URL}/drive?view=workspace`);
      const newDocument = page
        .getByRole("button", { name: "New document" })
        .filter({ visible: true });
      if ((await newDocument.count()) > 0) await newDocument.click();
      else {
        await page
          .getByRole("button", { name: "More actions" })
          .filter({ visible: true })
          .click();
        await page.getByRole("menuitem", { name: "New document" }).click();
      }
      await page.waitForURL(/\/documents\//);
      const documentUrl = page.url();

      const editor = page.getByRole("textbox", {
        name: "Document",
        exact: true,
      });
      await editor.click();
      await page.keyboard.type("Met @Mira");
      const option = page.getByRole("option", { name: /Mira Testperson/ });
      await option.waitFor();
      assert.match((await option.textContent()) ?? "", /Contact/);
      await shot(page, size, "1-menu");
      await page.keyboard.press("Enter");
      await page.keyboard.type("today.");
      await page.getByText("Saved", { exact: true }).waitFor();
      await shot(page, size, "2-tagged");

      // Files reads the save in the background: within a minute in production,
      // where a cron sweeps the index; a preview has no cron, so allow longer.
      await page.goto(`${BASE_URL}/contacts`);
      let link = page.getByRole("link", { name: /Untitled\.md/ });
      for (let attempt = 0; attempt < 30; attempt++) {
        await page.getByRole("button", { name: NAME }).first().click();
        await page
          .getByRole("dialog", { name: NAME })
          .getByRole("heading", { name: "Mentioned in" })
          .waitFor();
        await page.waitForTimeout(1_000);
        if ((await link.count()) > 0) break;
        await page.waitForTimeout(10_000);
        await page.reload();
      }
      link = page.getByRole("link", { name: /Untitled\.md/ });
      await link.waitFor();
      await shot(page, size, "3-mentioned-in");
      await link.click();
      await page.waitForURL(documentUrl);
      await page
        .getByRole("textbox", { name: "Document", exact: true })
        .waitFor();

      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      await context.close();
      assert.equal(overflow, 0, `page overflows by ${overflow}px`);
      assert.deepEqual(errors, []);
    });
  });
}

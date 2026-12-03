import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";

/**
 * Tagging a contact in a Document, for a signed-in disposable user: add a
 * contact, start a New document in Files, type @ and pick the contact, then
 * open the contact: "Mentioned in" lists the Document once Files has read
 * the save, and its link opens it. Signs up nobody: needs a Playwright
 * storage state for an existing test user in E2E_STORAGE_STATE (create it
 * per run, never commit it); without one the spec is skipped. Each run adds
 * one contact and one Document per size, named by the run.
 */
const STORAGE_STATE = process.env.E2E_STORAGE_STATE?.trim();
const BASE_URL = STORAGE_STATE ? resolveBaseUrl(process.env) : "";
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const RUN = Date.now().toString(36);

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
  if (!STORAGE_STATE) return;
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser?.close());

for (const { name: size, isMobile, ...viewport } of PROJECTS) {
  describe(size, { skip: !STORAGE_STATE }, () => {
    test("tags a contact in a Document and finds it on the contact", async () => {
      const contact = `Mira E2e${RUN}${size}`;
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
        storageState: STORAGE_STATE,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await page.goto(`${BASE_URL}/contacts`);
      await page
        .getByRole("button", { name: "Add contact" })
        .filter({ visible: true })
        .click();
      const add = page.getByRole("dialog", { name: "Add contact" });
      await add.getByLabel("Name").fill(contact);
      await add.getByRole("button", { name: "Add contact" }).click();
      const panel = page.getByRole("dialog", { name: contact });
      await panel.getByText(`No Documents mention ${contact} yet`).waitFor();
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
      const documentPath = new URL(page.url()).pathname;

      const editor = page.getByRole("textbox", {
        name: "Document",
        exact: true,
      });
      await editor.click();
      await page.keyboard.type(`Met @${contact}`);
      const option = page.getByRole("option", { name: new RegExp(contact) });
      await option.waitFor();
      assert.match((await option.textContent()) ?? "", /Contact/);
      // The text box points at the active option for screen readers.
      assert.equal(
        await editor.getAttribute("aria-activedescendant"),
        await option.getAttribute("id"),
      );
      await shot(page, size, "1-menu");
      // The save that carries the mention, not the "Saved" already on screen.
      const saved = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" &&
          response.url().includes("/content") &&
          response.ok(),
      );
      await page.keyboard.press("Enter");
      await page.keyboard.type("today.");
      await saved;
      await shot(page, size, "2-tagged");

      // Files reads the save in the background: within a minute in production,
      // where a cron sweeps the index; a preview has no cron, so allow longer.
      const link = page.locator(`a[href="${documentPath}"]`);
      await page.goto(`${BASE_URL}/contacts`);
      for (let attempt = 0; attempt < 30; attempt++) {
        await page.getByRole("button", { name: contact }).first().click();
        await page
          .getByRole("dialog", { name: contact })
          .getByRole("heading", { name: "Mentioned in" })
          .waitFor();
        await page.waitForTimeout(1_000);
        if ((await link.count()) > 0) break;
        await page.waitForTimeout(10_000);
        await page.goto(`${BASE_URL}/contacts`);
      }
      await link.waitFor();
      await shot(page, size, "3-mentioned-in");
      await link.click();
      await page.waitForURL(`${BASE_URL}${documentPath}`);
      await editor.waitFor();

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

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user writes a retro for their Project from its Overview: the Retros
// section starts empty, the dialog saves the three answers as a Document
// filed under the Project and opens it, and back on the Overview the retro
// is listed and opens again. Each size signs up its own disposable inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const PROJECT = "E2E spring launch";

const SIZES = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}project-retro-${size}-${step}.png`,
  });
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, isMobile, ...viewport } of SIZES) {
  describe(size, () => {
    test("a new user writes a Project retro and finds it on the Overview", async () => {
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
      // Setup's "Later" lands on Home (`/` or `/chat`, by version).
      await page.waitForURL((url) => !url.pathname.startsWith("/setup"));

      await page.goto(`${BASE_URL}/projects`);
      await page.getByRole("heading", { name: "No projects yet" }).waitFor();
      const wizard = page.getByRole("dialog", { name: "New project" });
      // A click that lands before the page hydrates opens nothing; try again.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await page
          .getByRole("button", { name: /^(New project|Create project)$/ })
          .filter({ visible: true })
          .first()
          .click();
        const opened = await wizard
          .waitFor({ timeout: 5_000 })
          .then(() => true)
          .catch(() => false);
        if (opened) break;
      }
      await wizard.getByLabel("Project name").fill(PROJECT);
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Create project" }).click();
      await page.waitForURL(/\/projects\/[^/?]+$/);
      const overview = page.url();
      await page.getByRole("heading", { level: 1, name: PROJECT }).waitFor();

      const retros = page.getByTestId("project-retros");
      await retros.getByText("No retro yet.", { exact: false }).waitFor();
      await shot(page, size, "empty");

      await retros.getByRole("button", { name: "Write a retro" }).click();
      const dialog = page.getByRole("dialog", {
        name: `Retro for ${PROJECT}`,
      });
      const save = dialog.getByRole("button", { name: "Save retro" });
      assert.equal(await save.isDisabled(), true, "Save waits for an answer");
      await dialog
        .getByLabel("Went well")
        .fill("Homepage copy landed first try\nTeam answered fast");
      await dialog.getByLabel("Didn't go well").fill("Photos came in late");
      await dialog.getByLabel("Try next").fill("Book the photographer first");
      await shot(page, size, "dialog");
      await save.click();

      await page.waitForURL(/\/documents\/[^/?]+$/);
      await page.getByText("Book the photographer first").waitFor();
      await shot(page, size, "document");

      await page.goto(overview);
      const link = retros.getByRole("link", {
        name: /^Retro \d{4}-\d{2}-\d{2} - E2E spring launch$/,
      });
      await link.waitFor();
      assert.equal(await link.count(), 1);
      await shot(page, size, "listed");
      await link.click();
      await page.waitForURL(/\/documents\/[^/?]+$/);
      await page.getByText("Photos came in late").waitFor();

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      assert.equal(overflow, false, "no sideways page scroll");
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

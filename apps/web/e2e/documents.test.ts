import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user creates a document from Files, renames it and writes in it. The
// breadcrumb shows no storage ID, the title, Share and a reload all show the
// stored name, the toolbar buttons have real names and More offers Outline
// only where the outline panel fits. Free actions only.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const ID = /[0-9a-f]{8}-[0-9a-f]{4}-|\bc[a-z0-9]{24}\b/;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}documents-${size}-${step}.png`,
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
    test("a new document keeps its folder, name and controls right", async () => {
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
      await page.waitForURL(/\/chat/);

      // New document: a button on wide screens, the More actions menu on small ones.
      await page.goto(`${BASE_URL}/drive?view=workspace`);
      const newDocument = page.getByRole("button", { name: "New document" });
      const moreActions = page.getByRole("button", { name: "More actions" });
      await newDocument.or(moreActions).first().waitFor();
      if (await newDocument.isVisible()) await newDocument.click();
      else {
        await moreActions.click();
        await page.getByRole("menuitem", { name: "New document" }).click();
      }
      await page.waitForURL(/\/documents\//);
      const header = page.locator(".documents-page > header");
      await header.getByText("Saved").waitFor();
      assert.doesNotMatch(await header.innerText(), ID, "no storage ID");

      // Rename: storage turns the space into "_", and the page says so.
      const title = page.getByRole("textbox", { name: "Document title" });
      // Enter moves focus to the editor, which commits the title on blur; the
      // editor loads after first paint, so wait for it first.
      const editor = page.getByRole("textbox", {
        name: "Document",
        exact: true,
      });
      await editor.waitFor();
      await title.fill("Launch plan");
      await title.press("Enter");
      await page.waitForFunction(() =>
        document.activeElement?.closest(".cm-editor"),
      );
      await page.waitForFunction(
        () =>
          (
            document.querySelector(
              'input[aria-label="Document title"]',
            ) as HTMLInputElement | null
          )?.value === "Launch_plan",
      );
      await page.keyboard.type("## Goals\nShip the spring campaign.");
      await header.getByText("Saved").waitFor();
      await shot(page, size, "1-written");

      if (!isMobile || viewport.width >= 640) {
        for (const name of ["Bulleted list", "Task list", "Image"])
          await page.getByRole("button", { name, exact: true }).waitFor();
      }

      await page.getByRole("button", { name: "More" }).click();
      const outline = page.getByRole("menuitem", { name: "Outline" });
      assert.equal(await outline.isVisible(), viewport.width >= 1280);
      await page.keyboard.press("Escape");

      await page.getByRole("button", { name: "Share" }).click();
      await page
        .getByRole("dialog", { name: "Share “Launch_plan.md”" })
        .waitFor();
      await shot(page, size, "2-share");
      await page.keyboard.press("Escape");

      await page.reload();
      await page.getByText("Ship the spring campaign.").first().waitFor();
      assert.equal(await title.inputValue(), "Launch_plan");
      assert.doesNotMatch(await header.innerText(), ID, "no storage ID");
      await shot(page, size, "3-reloaded");

      await context.close();
      assert.deepEqual(errors, []);
    });
  });
}

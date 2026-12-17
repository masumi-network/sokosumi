import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp } from "./sign-up.ts";

// A new user puts a Files Table on a Project and finds it on the Project's
// Overview: create a Project, see its empty Tables section, create a Table
// from there, pick the Project from the Table's menu, and follow the way
// back (the header chip from tablet up, the dialog's link on a phone).
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const PROJECT = "Spring launch";
const TABLE = "Launch leads";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}table-project-${size}-${step}.png`,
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
    test("a new user puts a table on a project and finds it on the Overview", async () => {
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
      await openSignUp(page, BASE_URL);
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

      await page.goto(`${BASE_URL}/projects`);
      await page.getByRole("heading", { name: "No projects yet" }).waitFor();
      await page
        .getByRole("button", { name: /^(New project|Create project)$/ })
        .filter({ visible: true })
        .first()
        .click();
      const wizard = page.getByRole("dialog", { name: "New project" });
      await wizard.getByLabel("Project name").fill(PROJECT);
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Create project" }).click();
      await page.waitForURL(/\/projects\/[^/?]+$/);
      const overview = page.url();

      // The empty Tables section says where a table joins from.
      const section = page.getByTestId("project-tables");
      await section.getByText("No tables on this project yet").waitFor();
      await section.getByRole("link", { name: "Open tables" }).click();
      await page.waitForURL(`${BASE_URL}/tables`);
      await page.waitForLoadState("networkidle");

      await page.getByRole("button", { name: "New table" }).click();
      const create = page.getByRole("dialog", { name: "New table" });
      await create.getByLabel("Title").fill(TABLE);
      await create.getByRole("button", { name: "Create table" }).click();
      await page.waitForURL(/\/tables\/[0-9a-f-]{36}/);

      await page.getByRole("button", { name: "Table options" }).click();
      await page.getByRole("menuitem", { name: "Project…" }).click();
      const dialog = page.getByRole("dialog", {
        name: "Put this table on a project",
      });
      await dialog
        .getByRole("status")
        .filter({ hasText: "Not on a project" })
        .waitFor();
      await dialog.getByRole("option", { name: PROJECT }).click();
      await dialog.getByText(`On ${PROJECT}`).waitFor();
      await shot(page, size, "1-picked");
      await dialog.getByRole("button", { name: "Save" }).click();
      await dialog.waitFor({ state: "hidden" });

      if (size === "phone") {
        // The header chip hides below md; the dialog links to the Project.
        await page.getByRole("button", { name: "Table options" }).click();
        await page.getByRole("menuitem", { name: "Project…" }).click();
        await dialog.getByRole("link", { name: `Open ${PROJECT}` }).click();
      } else {
        await page.getByRole("link", { name: PROJECT, exact: true }).click();
      }
      await page.waitForURL(overview);
      const row = section.getByRole("link", { name: new RegExp(TABLE) });
      await row.waitFor();
      await shot(page, size, "2-overview");
      await row.click();
      await page.waitForURL(/\/tables\/[0-9a-f-]{36}/);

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

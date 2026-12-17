import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp } from "./sign-up.ts";

// A new user gives a Files Table's Status column the default "New": the row
// already in the Table stays blank, while a New row and the rows of a CSV
// without a Status column start as "New". Each size signs up its own
// disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const FIRST = ["Name", "Ada Lovelace"].join("\n");
const MORE = ["Name", "Alan Turing", "Grace Hopper"].join("\n");

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}column-default-${size}-${step}.png`,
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
    test("new rows start with a column's default value", async () => {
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
      await page.waitForURL(/\/chat$|\/$/);

      await page.goto(`${BASE_URL}/tables`);
      await page.getByRole("button", { name: "New table" }).click();
      const create = page.getByRole("dialog", { name: "New table" });
      await create.getByLabel("Title").fill("Leads");
      await create.locator('input[type="file"]').setInputFiles({
        name: "leads.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(FIRST),
      });
      await create.getByText("leads.csv").waitFor();
      await create.getByRole("button", { name: "Create table" }).click();
      await page.waitForURL(/\/tables\//);
      await page.getByText("Ada Lovelace", { exact: true }).waitFor();

      await page.getByRole("button", { name: "Add column" }).click();
      const column = page.getByRole("dialog", { name: "Add column" });
      await column.getByLabel("Column name").fill("Status");
      await column.getByLabel("Type").selectOption("single_select");
      await column
        .getByLabel("Options (separated by semicolons)")
        .fill("New; Won; Lost");
      const field = column.getByLabel("Default value");
      await field.selectOption("New");
      await shot(page, size, "1-default");
      await column.getByRole("button", { name: "Save" }).click();
      await column.waitFor({ state: "detached" });
      await page.getByText("Status", { exact: true }).waitFor();
      const isNew = page.getByRole("grid").getByText("New", { exact: true });
      assert.equal(await isNew.count(), 0, "the existing row stays blank");

      await page.getByRole("button", { name: "New row" }).click();
      await page.getByText("2 rows").waitFor();
      await isNew.first().waitFor();

      await page.getByRole("button", { name: "Table options" }).click();
      await page.getByRole("menuitem", { name: "Add rows from CSV" }).click();
      const append = page.getByRole("dialog", { name: "Add rows from CSV" });
      await append.locator('input[type="file"]').setInputFiles({
        name: "more.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(MORE),
      });
      await append.getByText("Fills: Name").waitFor();
      await append.getByRole("button", { name: "Add 2 rows" }).click();
      await page.getByText("Grace Hopper", { exact: true }).waitFor();
      await page.getByText("4 rows").waitFor();
      assert.equal(await isNew.count(), 3, "every new row starts as New");
      await shot(page, size, "2-rows");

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

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user's first Tables, end to end: a blank table takes its first row
// from New row, and a view saved from a column's Filter… keeps the
// filter's value. Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const CSV = [
  "Name,Score",
  "Mia Novak,82",
  "Jonas Berg,64",
  "Sara Ruiz,91",
  "Leo Kim,47",
].join("\n");

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}table-new-row-${size}-${step}.png`,
  });
}

async function newTable(page: Page, title: string, csv?: string) {
  await page.goto(`${BASE_URL}/tables`);
  await page.getByRole("button", { name: "New table" }).click();
  const create = page.getByRole("dialog", { name: "New table" });
  await create.getByLabel("Title").fill(title);
  if (csv) {
    await create.locator('input[type="file"]').setInputFiles({
      name: "leads.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });
    await create.getByRole("region", { name: "Columns" }).waitFor();
  }
  await create.getByRole("button", { name: "Create table" }).click();
  await page.waitForURL(/\/tables\/[^/]+$/);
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
    test("a new user adds a first row and saves a filtered view", async () => {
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
      await page.waitForURL(/\/chat$/);

      // The empty table's message no longer sits over New row.
      await newTable(page, "Event checklist");
      await page.getByText("This table has no rows yet").waitFor();
      await page.getByRole("button", { name: "New row" }).click();
      await page.getByText("1 row", { exact: true }).waitFor();
      await page.locator("#cell-0-0").click();
      await page.keyboard.type("Book venue");
      await page.keyboard.press("Enter");
      await page.getByText("Book venue", { exact: true }).waitFor();
      await shot(page, size, "1-first-row");

      // A view saved from a column's Filter… keeps the filter's value.
      await newTable(page, "Q1 leads", CSV);
      await page.getByText("Sara Ruiz", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Column options: Score" }).click();
      await page.getByRole("menuitem", { name: "Filter…" }).click();
      const filter = page.getByRole("dialog", { name: "Filter Score" });
      await filter.getByLabel("Operator").selectOption("gt");
      await filter.getByLabel("Value").fill("70");
      await filter.getByRole("button", { name: "Apply" }).click();
      await page.getByText("2 rows", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Table options" }).click();
      await page.getByRole("menuitem", { name: "View settings" }).click();
      const view = page.getByRole("dialog", { name: "View settings" });
      await view.getByLabel("View name").fill("Top leads");
      await view.getByRole("button", { name: "Save" }).click();
      await page.waitForURL(/\?view=/);
      await page.getByText("Sara Ruiz", { exact: true }).waitFor();
      assert.equal(
        await page.getByText("Leo Kim", { exact: true }).count(),
        0,
        "the saved view still filters out a score of 47",
      );
      await shot(page, size, "2-saved-view");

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

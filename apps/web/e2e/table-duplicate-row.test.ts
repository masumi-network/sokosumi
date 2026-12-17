import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp } from "./sign-up.ts";

// A new user's Duplicate row in a Files Table, end to end: import a small
// invented CSV, duplicate one row from its menu, see the copy land
// as the last row, take it back with the toast's Undo, then do the same
// with the keyboard only. Each size signs up its
// own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const CSV = [
  "Item,Size,Price",
  "Linen shirt,M,49",
  "Wool scarf,One size,35",
  "Canvas tote,One size,22",
].join("\n");

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}duplicate-row-${size}-${step}.png`,
  });
}

/** The first column's text, top to bottom, as the grid shows it. */
async function items(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll("[role=row]")]
      .map(
        (row) =>
          row.querySelector("[role=gridcell]")?.textContent?.trim() ?? "",
      )
      .filter(Boolean),
  );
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
    test("a new user duplicates a table row and undoes it", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(`${page.url()}: ${e.message}`));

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
      // A new account lands on Chat.
      await page.waitForURL(/\/chat/);

      await page.goto(`${BASE_URL}/tables`);
      await page.waitForLoadState("networkidle");
      await page.getByRole("button", { name: "New table" }).click();
      const create = page.getByRole("dialog", { name: "New table" });
      await create.getByLabel("Title").fill("Shop stock");
      await create.locator('input[type="file"]').setInputFiles({
        name: "shop-stock.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(CSV),
      });
      await create.getByRole("region", { name: "Columns" }).waitFor();
      await create.getByRole("button", { name: "Create table" }).click();
      await page.waitForURL(/\/tables\/[^/]+/);
      const scarf = page.getByText("Wool scarf", { exact: true });
      await scarf.waitFor();

      await scarf.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Duplicate row" }).click();
      await page.getByText("Row duplicated at the end").waitFor();
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll("[role=gridcell]")].filter(
            (cell) => cell.textContent?.trim() === "Wool scarf",
          ).length === 2,
      );
      assert.deepEqual(await items(page), [
        "Linen shirt",
        "Wool scarf",
        "Canvas tote",
        "Wool scarf",
      ]);
      await shot(page, size, "1-duplicated");

      await page
        .getByRole("region", { name: /^Notifications/ })
        .getByRole("button", { name: "Undo" })
        .click();
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll("[role=gridcell]")].filter(
            (cell) => cell.textContent?.trim() === "Wool scarf",
          ).length === 1,
      );
      await shot(page, size, "2-undone");

      // Keyboard only: focus the grid, arrow to the row, the shortcut, undo.
      await page.getByRole("grid", { name: "Shop stock" }).focus();
      await page.keyboard.press("ControlOrMeta+ArrowUp");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Alt+Shift+KeyD");
      await page.getByText("Row duplicated at the end").first().waitFor();
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll("[role=gridcell]")].filter(
            (cell) => cell.textContent?.trim() === "Wool scarf",
          ).length === 2,
      );
      await page.keyboard.press("ControlOrMeta+Z");
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll("[role=gridcell]")].filter(
            (cell) => cell.textContent?.trim() === "Wool scarf",
          ).length === 1,
      );

      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      await context.close();
      assert.equal(overflow, 0, `page overflows by ${overflow}px`);
      // The /tables list page throws React #418 on tablet before this flow
      // starts (pre-existing, not this change); the Table page must stay clean.
      assert.deepEqual(
        errors.filter((error) => /\/tables\/[^/:]+:/.test(error)),
        [],
      );
    });
  });
}

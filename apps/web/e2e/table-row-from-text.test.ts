import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user's New row from text in a Files Table, end to end: import a small
// invented CSV, paste an invented email, correct the draft row and add it.
// Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const CSV = [
  "Name,Company,Email,Role",
  "Sam Reid,Globex,sam@globex.example,Buyer",
].join("\n");
const EMAIL = [
  "Hi there,",
  "I'm Lena Ortiz, head of operations at Northwind Traders.",
  "We met at the expo. Reach me at lena@northwind.example.",
  "Best, Lena",
].join("\n");

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}row-from-text-${size}-${step}.png`,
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
    test("a new user adds a row from a pasted email", async () => {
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

      await page.goto(`${BASE_URL}/tables`);
      // A click before hydration opens nothing.
      await page.waitForLoadState("networkidle");
      await page.getByRole("button", { name: "New table" }).click();
      const create = page.getByRole("dialog", { name: "New table" });
      await create.getByLabel("Title").fill("Expo leads");
      await create.locator('input[type="file"]').setInputFiles({
        name: "expo-leads.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(CSV),
      });
      await create.getByRole("region", { name: "Columns" }).waitFor();
      await create.getByRole("button", { name: "Create table" }).click();
      await page.waitForURL(/\/tables\/[0-9a-f-]{36}/);
      await page.getByText("Sam Reid", { exact: true }).waitFor();

      await page.getByRole("button", { name: "Table options" }).click();
      await page.getByRole("menuitem", { name: "New row from text" }).click();
      const dialog = page.getByRole("dialog", { name: "New row from text" });
      await dialog.getByLabel("Text").fill(EMAIL);
      await dialog.getByRole("button", { name: "Read text" }).click();
      await dialog
        .getByText("Check and correct them", { exact: false })
        .waitFor({
          timeout: 60_000,
        });
      assert.equal(await dialog.getByLabel("Name").inputValue(), "Lena Ortiz");
      assert.equal(
        await dialog.getByLabel("Email").inputValue(),
        "lena@northwind.example",
      );
      // The person corrects the draft before it is saved.
      await dialog.getByLabel("Role").fill("Head of Operations");
      await shot(page, size, "1-draft");

      await dialog.getByRole("button", { name: "Add row" }).click();
      await page.getByText("Row added.", { exact: false }).waitFor();
      await page.getByText("Lena Ortiz", { exact: true }).waitFor();
      await page.getByText("Head of Operations", { exact: true }).waitFor();
      await shot(page, size, "2-added");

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

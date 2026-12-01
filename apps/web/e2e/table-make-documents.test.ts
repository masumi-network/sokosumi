import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user's Make documents in a Files Table, end to end: import a small
// invented CSV, write a template with column placeholders, see a typo refused
// and the first row previewed, make one document per row, then open the new
// folder and one document with its PDF and Word download. Each size signs up
// its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const CSV = [
  "Name,Company,Amount",
  "Lena Ortiz,Harbour Deli,1200",
  "Sam Reid,Blue Kite Studio,850",
  "Priya Shah,Northwind Bakery,430",
].join("\n");

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}make-documents-${size}-${step}.png`,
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
    test("a new user makes one document per table row", async () => {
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

      await page.goto(`${BASE_URL}/drive?view=tables`);
      await page.getByRole("button", { name: "New table" }).click();
      const create = page.getByRole("dialog", { name: "New table" });
      await create.getByLabel("Title").fill("Thank-you letters");
      await create.locator('input[type="file"]').setInputFiles({
        name: "letters.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(CSV),
      });
      await create.getByRole("button", { name: "Create table" }).click();
      await page.waitForURL(/\/drive\/tables\//);
      await page.getByText("Harbour Deli", { exact: true }).waitFor();

      await page.getByRole("button", { name: "Table options" }).click();
      await page.getByRole("menuitem", { name: "Make documents" }).click();
      const dialog = page.getByRole("dialog", { name: "Make documents" });
      const template = dialog.getByLabel("Template");

      await template.fill("Dear {{Nmae}},");
      await dialog
        .getByText("No column is called “Nmae”.", { exact: false })
        .waitFor();
      assert.equal(
        await dialog
          .getByRole("button", { name: "Make 3 documents" })
          .isDisabled(),
        true,
      );

      await template.fill(
        "# Thank you, {{Name}}\n\n{{Company}} ordered for {{Amount}} EUR this year.",
      );
      await dialog
        .getByText("Harbour Deli ordered for 1200 EUR this year.")
        .waitFor();
      await shot(page, size, "1-preview");
      await dialog.getByRole("button", { name: "Make 3 documents" }).click();
      await dialog
        .getByText("Saved 3 documents to", { exact: false })
        .first()
        .waitFor();
      await shot(page, size, "2-saved");

      await dialog.getByRole("link", { name: "Open folder" }).click();
      await page.waitForURL(/\/drive\?.*folder=/);
      await page.getByText("Sam Reid.md").first().click();
      await page
        .getByText("Blue Kite Studio ordered for 850 EUR this year.")
        .waitFor();
      await page
        .getByRole("dialog", { name: "Sam Reid.md" })
        .getByRole("button", { name: "Download", exact: true })
        .click();
      await page.getByRole("menuitem", { name: "Export as PDF" }).waitFor();
      await shot(page, size, "3-document");
      await page.keyboard.press("Escape");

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

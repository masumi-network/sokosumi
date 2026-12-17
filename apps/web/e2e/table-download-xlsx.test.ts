import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import JSZip from "jszip";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp, waitForSetup } from "./sign-up.ts";

// A new user downloads a Table as an Excel file: import an invented CSV with
// a leading-zero ID, Unicode text, a zero, a date and checkboxes, then
// Table options > Export Excel file. The workbook keeps the ID as text, the
// zero and the date as numbers and the checkboxes as TRUE/FALSE. Each size
// signs up its own disposable mail.tm inbox. Free only.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const CSV = [
  "Kunden-Nr.,Größe,Orders,Next visit,Paid",
  "007,Café Zoë,0,2026-12-04,false",
  "0420,Bäckerei Müller,12,2026-12-11,true",
].join("\n");

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}table-xlsx-${size}-${step}.png`,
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
    test("a new user downloads a table as an Excel file", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
        acceptDownloads: true,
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
      await waitForSetup(page, BASE_URL);

      await page.goto(`${BASE_URL}/tables`);
      await page.getByRole("button", { name: "New table" }).click();
      const create = page.getByRole("dialog", { name: "New table" });
      await create.getByLabel("Title").fill("Expo leads");
      await create.locator('input[type="file"]').setInputFiles({
        name: "expo-leads.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(CSV),
      });
      const types = create.getByRole("combobox", { name: "Type" });
      await types.nth(4).waitFor();
      await types.nth(3).selectOption("Date");
      await types.nth(4).selectOption("Checkbox");
      await create.getByRole("button", { name: "Create table" }).click();
      await page.waitForURL(/\/drive\/tables\//);
      await page.getByText("Bäckerei Müller").waitFor();

      await page.getByRole("button", { name: "Table options" }).click();
      await shot(page, size, "1-menu");
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 60_000 }),
        page.getByRole("menuitem", { name: "Export Excel file" }).click(),
      ]);
      assert.equal(download.suggestedFilename(), "Expo leads.xlsx");
      await download.saveAs(`${RESULTS_DIR}table-xlsx-${size}.xlsx`);

      const zip = await JSZip.loadAsync(readFileSync(await download.path()));
      const sheet =
        (await zip.file("xl/worksheets/sheet1.xml")?.async("string")) ?? "";
      const workbook =
        (await zip.file("xl/workbook.xml")?.async("string")) ?? "";
      assert.ok(workbook.includes('name="Expo leads"'), workbook);
      assert.ok(sheet.includes("Größe"), "the Unicode header is lost");
      assert.ok(
        sheet.includes(
          '<c r="A2" t="inlineStr"><is><t xml:space="preserve">007</t>',
        ),
        "the leading-zero ID is not text",
      );
      assert.ok(sheet.includes('<c r="C2"><v>0</v></c>'), "zero is lost");
      // 2026-12-04 is Excel day 46360.
      assert.ok(sheet.includes('<c r="D2" s="2"><v>46360</v></c>'), sheet);
      assert.ok(sheet.includes('<c r="E2" t="b"><v>0</v></c>'), sheet);
      assert.ok(sheet.includes('<c r="E3" t="b"><v>1</v></c>'), sheet);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

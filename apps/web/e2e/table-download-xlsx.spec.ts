import { readFileSync } from "node:fs";

import { expect } from "@playwright/test";
import JSZip from "jszip";

import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user downloads a Table as an Excel file: import an invented CSV
 * with a leading-zero ID, Unicode text, a zero, a date and checkboxes, then
 * Table options > Export Excel file. The workbook keeps the ID as text, the
 * zero and the date as numbers and the checkboxes as TRUE/FALSE.
 */
const CSV = [
  "Kunden-Nr.,Größe,Orders,Next visit,Paid",
  "007,Café Zoë,0,2026-12-04,false",
  "0420,Bäckerei Müller,12,2026-12-11,true",
].join("\n");

test.use({
  ...touchBelowDesktop,
  acceptDownloads: true,
});

test("a user downloads a table as an Excel file", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);

  await page.goto("/tables");
  await rejectNonEssentialCookies(page);

  await page.getByRole("button", { name: "New table" }).click();
  const create = page.getByRole("dialog", { name: "New table" });
  await create.getByLabel("Title").fill("Expo leads");
  await create.locator('input[type="file"]').setInputFiles({
    name: "expo-leads.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(CSV),
  });
  const types = create.getByRole("combobox", { name: "Type" });
  await expect(types.nth(4)).toBeVisible();
  await types.nth(3).selectOption("Date");
  await types.nth(4).selectOption("Checkbox");
  await create.getByRole("button", { name: "Create table" }).click();
  await expect(page).toHaveURL(/\/tables\/[^/?]+$/);
  await expect(
    page.getByRole("grid").getByText("Bäckerei Müller").first(),
  ).toBeVisible();

  await page.getByRole("button", { name: "Table options" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: "Export Excel file" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("Expo leads.xlsx");

  const zip = await JSZip.loadAsync(readFileSync((await download.path())!));
  const sheet =
    (await zip.file("xl/worksheets/sheet1.xml")?.async("string")) ?? "";
  const workbook = (await zip.file("xl/workbook.xml")?.async("string")) ?? "";
  expect(workbook).toContain('name="Expo leads"');
  expect(sheet, "the Unicode header is kept").toContain("Größe");
  expect(sheet, "the leading-zero ID is kept as text").toContain(
    '<c r="A2" t="inlineStr"><is><t xml:space="preserve">007</t>',
  );
  expect(sheet, "zero is kept").toContain('<c r="C2"><v>0</v></c>');
  // 2026-12-04 is Excel day 46360.
  expect(sheet).toContain('<c r="D2" s="2"><v>46360</v></c>');
  expect(sheet).toContain('<c r="E2" t="b"><v>0</v></c>');
  expect(sheet).toContain('<c r="E3" t="b"><v>1</v></c>');

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
    "the page scrolls sideways",
  ).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

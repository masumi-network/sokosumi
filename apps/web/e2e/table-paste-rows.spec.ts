import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user pastes rows copied from a spreadsheet straight onto a Files
 * Table, as in Sheets: New row, Ctrl+V, and the rows land below by column
 * position. A value that doesn't fit its column is left out and counted.
 */
const CSV = ["Name,Company,Seats", "Sam Reid,Globex,4"].join("\n");
/** What Sheets puts on the clipboard: tabs between cells, a newline per row. */
const COPIED = [
  "Lena Ortiz\tNorthwind\t12",
  "Priya Shah\tInitech\tlots",
  "Tom Berg\tUmbrella\t3",
].join("\n");

test.use({
  ...touchBelowDesktop,
  permissions: ["clipboard-read", "clipboard-write"],
});

test("a user pastes spreadsheet rows onto a table", async ({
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
  await expect(create.getByRole("region", { name: "Columns" })).toBeVisible();
  await create.getByRole("button", { name: "Create table" }).click();
  await expect(page).toHaveURL(/\/tables\/[0-9a-f-]{36}/);

  const grid = page.getByRole("grid");
  await expect(
    grid.getByText("Sam Reid", { exact: true }).first(),
  ).toBeVisible();

  // Copied in another app; the page only receives the paste.
  await page.evaluate((text) => navigator.clipboard.writeText(text), COPIED);
  await page.getByRole("button", { name: "New row" }).click();
  // The grid takes focus once the new row is saved; paste only then.
  await expect(grid).toBeFocused();
  await page.keyboard.press("ControlOrMeta+V");

  await expect(
    page.getByText("1 value didn't fit its column", { exact: false }),
  ).toBeVisible();
  for (const name of ["Lena Ortiz", "Priya Shah", "Tom Berg"]) {
    await expect(grid.getByText(name, { exact: true }).first()).toBeVisible();
  }
  await expect(
    grid.getByText("Umbrella", { exact: true }).first(),
  ).toBeVisible();
  // "lots" is not a number: left out, never guessed.
  await expect(grid.getByText("lots", { exact: true })).toHaveCount(0);

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

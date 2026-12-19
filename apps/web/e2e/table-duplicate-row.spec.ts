import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user's Duplicate row in a Files Table, end to end: import a small
// invented CSV, duplicate one row from its menu, see the copy land
// as the last row, take it back with the toast's Undo, then do the same
// with the keyboard only.
const CSV = [
  "Item,Size,Price",
  "Linen shirt,M,49",
  "Wool scarf,One size,35",
  "Canvas tote,One size,22",
].join("\n");

test.use(touchBelowDesktop);

test("a new user duplicates a table row and undoes it", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);

  await page.goto("/tables");
  await rejectNonEssentialCookies(page);

  await page.getByRole("button", { name: "New table" }).click();
  const create = page.getByRole("dialog", { name: "New table" });
  await create.getByLabel("Title").fill("Shop stock");
  await create.locator('input[type="file"]').setInputFiles({
    name: "shop-stock.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(CSV),
  });
  await expect(create.getByRole("region", { name: "Columns" })).toBeVisible();
  await create.getByRole("button", { name: "Create table" }).click();
  await expect(page).toHaveURL(/\/tables\/[^/?]+$/);

  const grid = page.getByRole("grid", { name: "Shop stock" });
  const scarf = grid.getByRole("gridcell", { name: "Wool scarf", exact: true });
  await expect(scarf).toBeVisible();

  await scarf.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate row" }).click();
  await expect(page.getByText("Row duplicated at the end")).toBeVisible();
  await expect(scarf).toHaveCount(2);

  // The first column's text, top to bottom, as the grid shows it.
  await expect(
    grid.getByRole("row").filter({ has: page.getByRole("gridcell") }),
  ).toHaveCount(4);
  const firstColumn = grid
    .getByRole("row")
    .filter({ has: page.getByRole("gridcell") })
    .locator('[role="gridcell"]')
    .first();
  await expect(firstColumn).toHaveText("Linen shirt");
  await expect(
    grid
      .getByRole("row")
      .filter({ has: page.getByRole("gridcell") })
      .nth(1)
      .locator('[role="gridcell"]')
      .first(),
  ).toHaveText("Wool scarf");
  await expect(
    grid
      .getByRole("row")
      .filter({ has: page.getByRole("gridcell") })
      .nth(2)
      .locator('[role="gridcell"]')
      .first(),
  ).toHaveText("Canvas tote");
  await expect(
    grid
      .getByRole("row")
      .filter({ has: page.getByRole("gridcell") })
      .nth(3)
      .locator('[role="gridcell"]')
      .first(),
  ).toHaveText("Wool scarf");

  await page
    .getByRole("region", { name: /^Notifications/ })
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(scarf).toHaveCount(1);

  // Keyboard only: focus the grid, arrow to the row, the shortcut, undo.
  await grid.focus();
  await expect(grid).toBeFocused();
  await page.keyboard.press("ControlOrMeta+ArrowUp");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Alt+Shift+KeyD");
  await expect(
    page.getByText("Row duplicated at the end").first(),
  ).toBeVisible();
  await expect(scarf).toHaveCount(2);
  await page.keyboard.press("ControlOrMeta+Z");
  await expect(scarf).toHaveCount(1);

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

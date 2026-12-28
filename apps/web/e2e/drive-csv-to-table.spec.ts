import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user turns a CSV already in Files into a Table: upload an invented
// CSV, open it, Open as table, check the mapping and preview (a leading-zero
// code stays text), create, and find the rows in the Table.
const CSV = [
  "Shop,Zip,Orders",
  "Corner Bakery,01067,12",
  "Harbour Deli,04109,7",
].join("\n");

test.use(touchBelowDesktop);

test("a new user opens a CSV from Files as a table", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);

  await page.goto("/drive?view=workspace");
  await rejectNonEssentialCookies(page);
  await expect(
    page.getByRole("tab", { name: "Workspace", selected: true }),
  ).toBeVisible();

  await page
    .locator('input[type="file"]:not([webkitdirectory])')
    .first()
    .setInputFiles({
      name: "shops.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(CSV),
    });
  await page.getByRole("link", { name: "shops.csv" }).click();
  const viewer = page.getByTestId("drive-file-viewer");
  await expect(viewer.getByRole("columnheader", { name: "Zip" })).toBeVisible();

  await viewer.getByRole("button", { name: "Open as table" }).click();
  const create = page.getByRole("dialog", { name: "New table" });
  // A column row lists its first values: the Zip code kept its zero.
  await expect(create.getByText(/01067/)).toBeVisible();
  await expect(create.getByLabel("Title")).toHaveValue("shops");
  const columnNames = create.getByRole("textbox", { name: "Column name" });
  await expect(columnNames).toHaveCount(3);
  await expect(columnNames.nth(0)).toHaveValue("Shop");
  await expect(columnNames.nth(1)).toHaveValue("Zip");
  await expect(columnNames.nth(2)).toHaveValue("Orders");

  await create.getByRole("button", { name: "Create table" }).click();
  // Tables moved from /drive/tables/ to /tables/.
  await expect(page).toHaveURL(/\/tables\//);
  const grid = page.getByRole("grid");
  await expect(grid.getByText("Harbour Deli")).toBeVisible();
  await expect(grid.getByText("04109")).toBeVisible();

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user gives a Files Table's Status column the default "New": the
 * row already in the Table stays blank, while a New row and the rows of a CSV
 * without a Status column start as "New".
 */
const FIRST = ["Name", "Ada Lovelace"].join("\n");
const MORE = ["Name", "Alan Turing", "Grace Hopper"].join("\n");

test.use(touchBelowDesktop);

test("new rows start with a column's default value", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);

  await page.goto("/tables");
  await rejectNonEssentialCookies(page);

  await page.getByRole("button", { name: "New table" }).click();
  const create = page.getByRole("dialog", { name: "New table" });
  await create.getByLabel("Title").fill("Leads");
  await create.locator('input[type="file"]').setInputFiles({
    name: "leads.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(FIRST),
  });
  await expect(create.getByText("leads.csv")).toBeVisible();
  await create.getByRole("button", { name: "Create table" }).click();
  await expect(page).toHaveURL(/\/tables\/[^/?]+$/);

  const grid = page.getByRole("grid");
  await expect(grid.getByText("Ada Lovelace", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Add column" }).click();
  const column = page.getByRole("dialog", { name: "Add column" });
  await column.getByLabel("Column name").fill("Status");
  await column.getByLabel("Type").selectOption("single_select");
  await column
    .getByLabel("Options (separated by semicolons)")
    .fill("New; Won; Lost");
  await column.getByLabel("Default value").selectOption("New");
  await column.getByRole("button", { name: "Save" }).click();
  await expect(column).toBeHidden();
  await expect(page.getByText("Status", { exact: true })).toBeVisible();

  const isNew = grid.getByText("New", { exact: true });
  await expect(isNew, "the existing row stays blank").toHaveCount(0);

  await page.getByRole("button", { name: "New row" }).click();
  await expect(page.getByText("2 rows")).toBeVisible();
  await expect(isNew.first()).toBeVisible();

  await page.getByRole("button", { name: "Table options" }).click();
  await page.getByRole("menuitem", { name: "Add rows from CSV" }).click();
  const append = page.getByRole("dialog", { name: "Add rows from CSV" });
  await append.locator('input[type="file"]').setInputFiles({
    name: "more.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(MORE),
  });
  await expect(append.getByText("Fills: Name")).toBeVisible();
  await append.getByRole("button", { name: "Add 2 rows" }).click();
  await expect(grid.getByText("Grace Hopper", { exact: true })).toBeVisible();
  await expect(page.getByText("4 rows")).toBeVisible();
  await expect(isNew, "every new row starts as New").toHaveCount(3);

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test("new rows count up from a column's first number", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);

  await page.goto("/tables");
  await rejectNonEssentialCookies(page);

  await page.getByRole("button", { name: "New table" }).click();
  const create = page.getByRole("dialog", { name: "New table" });
  await create.getByLabel("Title").fill("Invoices");
  await create.locator('input[type="file"]').setInputFiles({
    name: "invoices.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(FIRST),
  });
  await expect(create.getByText("invoices.csv")).toBeVisible();
  await create.getByRole("button", { name: "Create table" }).click();
  await expect(page).toHaveURL(/\/tables\/[^/?]+$/);

  await page.getByRole("button", { name: "Add column" }).click();
  const column = page.getByRole("dialog", { name: "Add column" });
  await column.getByLabel("Column name").fill("Invoice");
  await column.getByLabel("Count up for each new row").click();
  await column.getByLabel("First number").fill("INV-0001");
  await expect(column.getByText(/Then INV-0002, INV-0003/)).toBeVisible();
  await column.getByRole("button", { name: "Save" }).click();
  await expect(column).toBeHidden();

  const grid = page.getByRole("grid");
  for (const number of ["INV-0001", "INV-0002"]) {
    await page.getByRole("button", { name: "New row" }).click();
    await expect(grid.getByText(number, { exact: true })).toBeVisible();
  }

  // A copy gets its own number, not the one of the row it copies.
  await grid
    .getByRole("gridcell", { name: "INV-0002", exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate row" }).click();
  await expect(grid.getByText("INV-0003", { exact: true })).toBeVisible();
  await expect(grid.getByText("INV-0002", { exact: true })).toHaveCount(1);

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

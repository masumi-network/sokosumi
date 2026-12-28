import { expect } from "@playwright/test";

import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user's Find and replace in a Files Table, end to end: import a
 * small invented CSV, replace one company name written three ways, see only
 * the whole-cell matches change, then undo the batch from History, and verify
 * Greek case folding finds ΟΣ with οσ and writes nothing when replacing with
 * itself.
 */
const CSV = [
  "Company,Contact",
  "Acme Inc,Lena Ortiz",
  "ACME INC,Sam Reid",
  "acme inc,Priya Shah",
  "Acme Inc Ltd,Tom Berg",
  "Globex,Mia Chen",
  "ΟΣ,Ana Lima",
].join("\n");

test.use(touchBelowDesktop);

test("a user replaces a value across a table and undoes it", async ({
  signedInPage: page,
}) => {
  test.setTimeout(90_000);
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
  await expect(
    create
      .getByRole("region", { name: "Columns" })
      .getByRole("textbox", { name: "Column name" })
      .first(),
  ).toHaveValue("Company");
  await create.getByRole("button", { name: "Create table" }).click();
  await expect(page).toHaveURL(/\/tables\/[^/?]+$/);
  await expect(page.getByText("ACME INC", { exact: true })).toBeVisible();

  const menu = page.getByRole("button", { name: "Table options" });
  await menu.click();
  await page.getByRole("menuitem", { name: "Find and replace" }).click();
  const dialog = page.getByRole("dialog", { name: "Find and replace" });
  await dialog.getByLabel("Find").fill("acme inc");
  await dialog.getByLabel("Replace with").fill("Acme");
  await dialog.getByRole("button", { name: "Find matches" }).click();
  await expect(dialog.getByText("3 cells will change.")).toBeVisible();
  await dialog.getByRole("button", { name: "Replace 3 cells" }).click();
  await expect(page.getByText("Replaced 3 cells.")).toBeVisible();

  await expect(menu).toBeFocused();
  await expect
    .poll(async () =>
      page.evaluate(() =>
        [...document.querySelectorAll("td, [role=gridcell]")].some(
          (cell) => cell.textContent?.trim().toLowerCase() === "acme inc",
        ),
      ),
    )
    .toBe(false);
  await expect(page.getByText("Acme", { exact: true })).toHaveCount(3);
  await expect(page.getByText("Acme Inc Ltd", { exact: true })).toBeVisible();

  // The success toast's action opens History.
  await page
    .getByRole("region", { name: /^Notifications/ })
    .getByRole("button", { name: "History and sources" })
    .click();
  const history = page.getByRole("dialog", { name: "History and sources" });
  await history.getByRole("button", { name: "Undo batch" }).first().click();
  await page.keyboard.press("Escape");
  await expect(page.getByText("ACME INC", { exact: true })).toBeVisible();

  // Core's `contains` and the dialog agree on case letter by letter: οσ
  // finds ΟΣ. Replacing it with itself writes nothing.
  await menu.click();
  await page.getByRole("menuitem", { name: "Find and replace" }).click();
  await dialog.getByLabel("Find").fill("οσ");
  await dialog.getByLabel("Replace with").fill("ΟΣ");
  await dialog.getByRole("button", { name: "Find matches" }).click();
  await expect(
    dialog.getByText("Every matching cell already holds the new value.", {
      exact: false,
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
    "the page overflows horizontally",
  ).toBe(0);
  expect(errors).toEqual([]);
});

import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
  withoutAblyAuthErrors,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user adds a second, overlapping CSV export to a Files Table: a
 * file whose headers fill nothing is refused, the same file chosen again after
 * fixing it is read, headers match by name, an unknown header is left out, and
 * the row already in the Table is not added again.
 */
const WEEK_1 = ["Company,Contact", "Acme,Lena Ortiz", "Globex,Sam Reid"].join(
  "\n",
);
const WEEK_2 = [
  "contact,Company,Source",
  "Sam Reid,Globex,Expo",
  "Priya Shah,Initech,Web",
  "Tom Berg,Umbrella,Expo",
].join("\n");
/** The same export before its headers were renamed to the Table's. */
const WEEK_2_UNFIXED = WEEK_2.replace("contact,Company", "Person,Firm");

function csv(name: string, content: string) {
  return { name, mimeType: "text/csv", buffer: Buffer.from(content) };
}

test.use({
  ...touchBelowDesktop,
  owner: { organization: true },
});

test("a user adds only the new rows of a CSV to a table", async ({
  signedInPage: page,
}) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);

  await page.goto("/tables");
  await rejectNonEssentialCookies(page);
  await page.getByRole("button", { name: "New table" }).click();
  const create = page.getByRole("dialog", { name: "New table" });
  await create.getByLabel("Title").fill("Expo leads");
  await create
    .locator('input[type="file"]')
    .setInputFiles(csv("week-1.csv", WEEK_1));
  await expect(
    create
      .getByRole("region", { name: "Columns" })
      .getByRole("textbox", { name: "Column name" })
      .first(),
  ).toHaveValue("Company");
  await create.getByRole("button", { name: "Create table" }).click();
  await expect(page).toHaveURL(/\/tables\/[^/?]+$/);
  await expect(page.getByText("Globex", { exact: true })).toBeVisible();

  const menu = page.getByRole("button", { name: "Table options" });
  await menu.click();
  await page.getByRole("menuitem", { name: "Add rows from CSV" }).click();
  const dialog = page.getByRole("dialog", { name: "Add rows from CSV" });
  const picker = dialog.locator('input[type="file"]');
  // First the export with unfixed headers: nothing to fill, Add disabled.
  await picker.setInputFiles(csv("week-2.csv", WEEK_2_UNFIXED));
  await expect(
    dialog.getByText("No CSV column has the name of a text column"),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Add rows" })).toBeDisabled();
  // The picker is cleared, so the same file name is read again once fixed.
  await expect(picker).toHaveValue("");
  await picker.setInputFiles(csv("week-2.csv", WEEK_2));
  await expect(dialog.getByText("Fills: Contact, Company")).toBeVisible();
  await expect(
    dialog.getByText("Left out, no text column with this name: Source"),
  ).toBeVisible();
  await expect(
    dialog.getByRole("checkbox", {
      name: "Leave out 1 row that is already in this table",
    }),
  ).toBeChecked();
  await dialog.getByRole("button", { name: "Add 2 rows" }).click();
  await expect(page.getByText("Added 2 rows.")).toBeVisible();
  await expect(menu).toBeFocused();

  // Two new rows, the repeated one only once (two matches fail toBeVisible):
  // first in the open grid, then read back from Core.
  const expectRows = async () => {
    for (const company of ["Initech", "Umbrella", "Globex", "Acme"]) {
      await expect(page.getByText(company, { exact: true })).toBeVisible();
    }
  };
  await expectRows();
  await page.reload();
  await expectRows();
  await expectNoSidewaysScroll(page);
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});

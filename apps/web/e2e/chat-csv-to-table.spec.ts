import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user turns a CSV shared in chat into a Table: create a channel, post
// an invented CSV, Open as table on the message, check the mapping and
// preview (a leading-zero code stays text), create, and find the rows in the
// Table.
const CSV = [
  "Shop,Zip,Orders",
  "Corner Bakery,01067,12",
  "Harbour Deli,04109,7",
].join("\n");

test.use({ owner: { organization: true }, ...touchBelowDesktop });

test("a new user opens a CSV from chat as a table", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);

  await page.goto("/chat/catch-up");
  await rejectNonEssentialCookies(page);
  await page.getByRole("button", { name: "Create a channel" }).click();
  // Typed, not filled: the name drives the link and an availability check.
  await page
    .getByRole("textbox", { name: "Name" })
    .pressSequentially("Shop List", { delay: 30 });
  await page
    .getByRole("dialog", { name: "Create a channel" })
    .getByRole("button", { name: "Next", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Add people to Shop List" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/chat\/rooms\//);

  const attach = page.getByRole("button", { name: "Attach file" });
  const moreOptions = page.getByRole("button", {
    name: "More composer options",
  });
  await attach.or(moreOptions).first().waitFor();
  if (await moreOptions.isVisible()) await moreOptions.click();
  else await attach.click();
  const chooser = page.waitForEvent("filechooser");
  await page
    .getByRole("menuitem", { name: "Upload from device" })
    .or(page.getByRole("button", { name: "Upload from device" }))
    .click();
  await (await chooser).setFiles({
    name: "shops.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(CSV),
  });
  // Send stays disabled until the upload lands as a chip.
  await expect(
    page.getByRole("button", { name: "Remove shops.csv" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Send message" }).click();
  const open = page.getByRole("button", { name: "Open as table" });
  await expect(open).toBeVisible();

  await open.click();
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

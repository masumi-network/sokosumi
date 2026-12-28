import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user saves an SEO Audit, tracks two keywords by hand and copies
 * them into a Files table. Saving pages and keywords is free; no check runs.
 */
const KEYWORDS = ["handmade ceramic mugs", "stoneware coffee cup"];

test.use(touchBelowDesktop);

test("a user copies tracked keywords into a Files table", async ({
  signedInPage: page,
}) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);

  await page.goto("/seo");
  await rejectNonEssentialCookies(page);

  await page
    .getByRole("textbox", { name: "First page URL" })
    .fill("https://example.com/");
  await page.getByRole("textbox", { name: "Audit name" }).fill("Demo shop");
  await page.getByRole("button", { name: "Create audit" }).click();
  await page.getByRole("tab", { name: "Keywords" }).click();

  for (const keyword of KEYWORDS) {
    await page.getByRole("button", { name: "Add a keyword" }).click();
    const dialog = page.getByRole("dialog", { name: "Track a keyword" });
    await dialog.getByRole("textbox", { name: "Keyword" }).fill(keyword);
    // The market is picked by name since #7365.
    await dialog.getByRole("combobox", { name: "Search country" }).click();
    await page
      .getByRole("option", { name: "United States", exact: true })
      .click();
    await dialog.getByRole("combobox", { name: "Search language" }).click();
    await page.getByRole("option", { name: "English", exact: true }).click();
    await dialog.getByRole("button", { name: "Track a keyword" }).click();
    await expect(dialog).toBeHidden();
  }

  const exportMenu = page.getByRole("button", {
    name: "Export: Keywords",
  });
  // The copy holds the keyword lists only: Competitors hides it.
  await page.getByRole("tab", { name: "Competitors" }).click();
  await expect(exportMenu).toBeHidden();
  await page.getByRole("tab", { name: "Keywords" }).click();
  await exportMenu.click();
  await page.getByRole("menuitem", { name: "Copy to a table" }).click();
  await expect(page.getByText("2 rows copied to a new table.")).toBeVisible();

  await page.getByRole("button", { name: "Open table" }).click();
  await expect(page).toHaveURL(/\/tables\//);
  await expect(
    page.getByRole("heading", { level: 1, name: /^Keywords · Demo shop · / }),
  ).toBeVisible();
  for (const keyword of KEYWORDS) {
    await expect(
      page.getByRole("gridcell").filter({ hasText: keyword }),
    ).toBeVisible();
  }

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

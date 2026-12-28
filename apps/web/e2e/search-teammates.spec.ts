import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Find a teammate in Search: an owner and a seeded teammate share an
 * Organization. The owner opens Search, types part of the teammate's name,
 * sees them under Teammates (name and address, never a placeholder
 * `….invalid` one) and picks them: their Direct message opens.
 */
test.use({
  ...touchBelowDesktop,
  owner: { name: "Ada Tester", teammate: "Jonas Weber", organization: true },
});

async function openSearch(page: Page, size: string) {
  if (size === "phone") {
    await page.getByTestId("header-mobile-search-trigger").tap();
  } else {
    const searchButton = page.getByRole("button", {
      name: "Search",
      exact: true,
    });
    const showSidebar = page.getByRole("button", { name: "Show sidebar" });
    await expect(searchButton.or(showSidebar)).toBeVisible();
    if (!(await searchButton.isVisible())) {
      await showSidebar.click();
      await expect(searchButton).toBeVisible();
    }
    await searchButton.click();
  }
  const dialog = page.getByRole("dialog", { name: "Search" });
  await expect(dialog.getByRole("combobox")).toBeVisible();
  return dialog;
}

test("a teammate found in Search opens their Direct message", async ({
  signedInPage: page,
  seeded,
}, testInfo) => {
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/tasks");
  await rejectNonEssentialCookies(page);
  const dialog = await openSearch(page, size);
  await page.keyboard.type("jon");

  await expect(dialog.getByText("Teammates", { exact: true })).toBeVisible();
  const option = dialog.getByRole("option", { name: /Jonas Weber/ });
  await expect(option).toContainText(seeded.teammate!.email);
  await expect(option).not.toContainText(".invalid");

  if (size === "phone") await option.tap();
  else await option.click();
  await page.waitForURL(/\/chat\/rooms\/[^/]+$/);
  await expect(page.getByText("Jonas Weber").first()).toBeVisible();

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

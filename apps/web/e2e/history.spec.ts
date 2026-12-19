import { expect } from "@playwright/test";

import {
  collectPageErrors,
  seedTransaction,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Credit history for a signed-in disposable user with at least one ledger row
 * (a new account's signup credits count).
 */
test.use(touchBelowDesktop);
test.use({ owner: { organization: true } });

test("a search with no match offers to clear it", async ({
  signedInPage: page,
  seeded,
}) => {
  await seedTransaction({
    email: seeded.owner.email,
    organizationId: seeded.organizationId,
  });
  const errors = collectPageErrors(page);

  await page.goto("/history?q=e2e-no-such-transaction");
  await rejectNonEssentialCookies(page);
  await expect(
    page.getByRole("heading", {
      name: "No results for “e2e-no-such-transaction”",
    }),
  ).toBeVisible();
  await expect(page.getByText("No transactions yet")).toHaveCount(0);

  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/[?&]q=/);
  await expect(page.getByRole("main").getByRole("list").first()).toBeVisible();

  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow, `/history overflows by ${overflow}px`).toBe(0);
  expect(errors).toEqual([]);
});

test("the source filter names every source", async ({
  signedInPage: page,
  seeded,
}) => {
  await seedTransaction({
    email: seeded.owner.email,
    organizationId: seeded.organizationId,
  });
  const errors = collectPageErrors(page);

  await page.goto("/history");
  await rejectNonEssentialCookies(page);
  const filtersButton = page.getByRole("button", { name: "Filters" });
  await expect(filtersButton).toBeVisible();
  await filtersButton.click();
  await page.getByText("Source", { exact: true }).click();
  await expect(page.getByText("SEO chat", { exact: true })).toBeVisible();
  await expect(
    page.getByText("App.TransactionHistory", { exact: false }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("active filters show as chips that remove only themselves", async ({
  signedInPage: page,
  seeded,
}) => {
  await seedTransaction({
    email: seeded.owner.email,
    organizationId: seeded.organizationId,
  });
  const errors = collectPageErrors(page);

  await page.goto("/history?q=e2e-no-such-transaction&type=seoChat");
  await rejectNonEssentialCookies(page);
  const chips = page.getByRole("list", { name: "Active filters" });
  await expect(chips).toBeVisible();
  await expect(chips.getByRole("listitem")).toHaveText([
    "Search: e2e-no-such-transaction",
    "Source: SEO chat",
  ]);
  await expect(
    page.getByRole("button", { name: "Filters, 1 active" }),
  ).toHaveCount(1);

  await page
    .getByRole("button", {
      name: "Remove filter Search: e2e-no-such-transaction",
    })
    .click();
  await expect(page).not.toHaveURL(/[?&]q=/);
  expect(new URL(page.url()).searchParams.get("type")).toBe("seoChat");
  // Wait for the settled chips: reading them right after the URL changes
  // raced the re-render once on a cold preview.
  await expect(
    chips.getByRole("listitem").filter({ hasText: "Search:" }),
  ).toHaveCount(0);
  await expect(
    chips.getByRole("listitem").filter({ hasText: "Source: SEO chat" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear all" })).toHaveCount(0);
  await expect(chips.getByRole("listitem")).toHaveText(["Source: SEO chat"]);
  expect(errors).toEqual([]);
});

import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user's first SEO audit, end to end: reach SEO through the app's
 * own navigation (the Menu page on a phone, the sidebar elsewhere), start an
 * audit from a bare domain, add a second page the same way, and track a keyword
 * with the market picked by name. Saving pages and keywords is free; no check
 * runs.
 */
test.use(touchBelowDesktop);

async function openSeo(page: Page) {
  const you = page.getByRole("link", { name: "Menu", exact: true });
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  const sidebarSeo = page.getByRole("link", { name: "SEO", exact: true });
  const mainNav = page.getByRole("navigation", { name: "Main navigation" });
  const marketing = mainNav
    .getByRole("button", { name: "Marketing", exact: true })
    .or(mainNav.getByRole("link", { name: "Marketing", exact: true }));
  await you.or(showSidebar).or(sidebarSeo).or(marketing).first().waitFor();
  if (await you.isVisible()) {
    await you.click();
    await page.getByTestId("you-seo").click();
  } else {
    if (await showSidebar.isVisible()) await showSidebar.click();
    if (!(await sidebarSeo.isVisible())) await marketing.click();
    await sidebarSeo.click();
  }
}

test("a user starts an SEO audit from a bare domain", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(90_000);
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/");
  await rejectNonEssentialCookies(page);

  await openSeo(page);
  await expect(
    page.getByRole("heading", { name: "Start your first SEO audit" }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "First page URL" })
    .fill("example.com");
  await page.getByRole("button", { name: "Create audit" }).click();
  await expect(page).toHaveURL(/\/seo\?auditId=/);
  await expect(
    page.getByRole("heading", { name: "Set up this audit" }),
  ).toBeVisible();

  // Phones go back to You, where SEO was opened.
  if (size === "phone") {
    await expect(
      page.getByRole("link", { name: "Back to Menu", exact: true }),
    ).toHaveAttribute("href", "/you");
  }

  // The finished page step is collapsed: its title opens the pages.
  await page.getByRole("button", { name: "1 page in this audit" }).click();
  await page.getByRole("button", { name: "Add a page" }).click();
  const addPage = page.getByRole("dialog", { name: "Add a page" });
  await addPage
    .getByRole("textbox", { name: "Page URL" })
    .fill("example.com/about");
  await addPage.getByRole("button", { name: "Add a page" }).click();
  await expect(
    page.getByRole("button", { name: "2 pages in this audit" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "https://example.com/about" }),
  ).toBeVisible();

  await page.getByRole("tab", { name: "Keywords" }).click();
  await page.getByRole("button", { name: "Add a keyword" }).click();
  const track = page.getByRole("dialog", { name: "Track a keyword" });
  await track.getByRole("textbox", { name: "Keyword" }).fill("example domain");
  // The market is picked by name; the codes behind it are saved.
  await track.getByRole("combobox", { name: "Search country" }).click();
  await page.getByRole("option", { name: "Germany", exact: true }).click();
  await track.getByRole("combobox", { name: "Search language" }).click();
  await page.getByRole("option", { name: "German", exact: true }).click();
  await track.getByRole("button", { name: "Track a keyword" }).click();
  await expect(page.getByText("Germany · German")).toBeVisible();
  // A keyword without a target page says so once.
  const row = page.getByRole("row").filter({ hasText: "example domain" });
  await expect(row.getByText("No page chosen")).toHaveCount(1);

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
  withoutAblyAuthErrors,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A new Organization's Competitors, reached from the sidebar or, on a phone,
 * from the Menu page: the page asks for a project and creates one in place, then
 * a competitor added by hand shows under Watching with the weekly check off and
 * its price. A remove offers Undo, which brings it back; removing it for good
 * brings back the start with keyboard focus on Add by hand. Nothing is paid.
 */
test.use({
  ...touchBelowDesktop,
  owner: { organization: true },
});

async function openCompetitors(page: Page, size: string) {
  // Phones have no sidebar: the Menu page is their menu.
  if (size === "phone") {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Menu" })
      .click();
  }
  // The tablet layout keeps the sidebar behind a toggle.
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  if (size === "tablet" && (await showSidebar.isVisible())) {
    await showSidebar.click();
  }
  // Wider screens list it under Marketing: a link on desktop, a button on tablet.
  if (size !== "phone") {
    const marketing = { name: "Marketing", exact: true };
    await page
      .getByRole("link", marketing)
      .or(page.getByRole("button", marketing))
      .first()
      .click();
  }
  await page.getByRole("link", { name: "Competitors" }).first().click();
  await expect(page).toHaveURL(/\/competitors$/);
}

test("a user watches a competitor added by hand, at no cost", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(90_000);
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/");
  await rejectNonEssentialCookies(page);
  await expect(page).toHaveURL(/\/chat$/);
  await openCompetitors(page, size);

  await expect(
    page.getByRole("heading", { name: "No projects yet" }),
  ).toBeVisible();
  await page
    .getByRole("main")
    .getByRole("button", { name: "New project" })
    .click();
  await page
    .getByRole("textbox", { name: "Project name" })
    .fill("Coffee Launch");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("textbox", { name: "Briefing" }).fill("Beans.");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Create project" }).click();

  const start = page.getByRole("heading", {
    name: "See what your competitors changed this week",
  });
  // The finished wizard may stay open until the project is opened.
  const open = page.getByRole("button", { name: "Open project" });
  await expect(start.or(open).first()).toBeVisible();
  if (await open.isVisible()) await open.click();
  await expect(start).toBeVisible();
  // Opened from You, the page goes back to You, project picked or not.
  if (size === "phone") {
    await expect(
      page.getByRole("link", { name: "Back to Menu" }),
    ).toBeVisible();
  }
  await page.getByRole("button", { name: "Add by hand" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Acme Roasters");
  await page
    .getByRole("textbox", { name: "Website" })
    .fill("acme-roasters.example");
  await page.getByRole("button", { name: "Add", exact: true }).click();

  const watching = page.getByRole("region", { name: "Watching" });
  await expect(watching.getByText("1 of 5")).toBeVisible();
  const off = page.getByRole("heading", { name: "The weekly check is off" });
  await expect(off).toBeVisible();
  await expect(
    page.getByText("It costs 3 credits a week for 1 competitor."),
  ).toBeVisible();

  await page.getByRole("button", { name: "Edit Acme Roasters" }).click();
  await page.getByRole("textbox", { name: "Instagram" }).fill("acme");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(watching.getByText("@acme")).toBeVisible();

  // With the check off and nothing found, Watching leads the example.
  if (size !== "desktop") {
    const example = page.getByRole("region", {
      name: "What the weekly check shows",
    });
    const watchingTop = (await watching.boundingBox())!.y;
    expect(watchingTop).toBeLessThan((await example.boundingBox())!.y);
  }

  const remove = page.getByRole("button", { name: "Remove Acme Roasters" });
  await remove.click();
  await expect(page.getByText("Acme Roasters removed")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(watching.getByText("@acme")).toBeVisible();
  // Undo saved it: still there, still unpaid, after a reload.
  await page.reload();
  await expect(watching.getByText("@acme")).toBeVisible();
  await expect(off).toBeVisible();
  await expectNoSidewaysScroll(page);

  // From the keyboard, focus lands on the start's Add when none is left.
  await remove.focus();
  await page.keyboard.press("Enter");
  await expect(start).toBeVisible();
  await expect(page.getByRole("button", { name: "Add by hand" })).toBeFocused();
  // And the remove is saved too.
  await page.reload();
  await expect(start).toBeVisible();
  await expect(page.getByText("Acme Roasters", { exact: true })).toHaveCount(0);
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});

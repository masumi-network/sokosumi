import { expect, type Page } from "@playwright/test";

import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A brand-new organization's Soko Bots: the team section says nobody else is
 * here and links to the invites; a new shared bot's switched-off schedules
 * read "Off"; an archived shared bot folds under a closed "Archived" row
 * and offers a translated Reactivate.
 */
test.use({
  ...touchBelowDesktop,
  owner: { organization: true },
});

async function openSokoBots(page: Page, size: string) {
  if (size === "phone") {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Chats" })
      .click();
  }
  // The tablet layout keeps the sidebar behind a toggle; wait for either the
  // toggle or the link to settle before branching.
  const sokoBotsLink = page
    .getByRole("link", { name: "Soko Bots", exact: true })
    .first();
  if (size === "tablet") {
    const showSidebar = page.getByRole("button", { name: "Show sidebar" });
    await sokoBotsLink.or(showSidebar).first().waitFor();
    if (await showSidebar.isVisible()) {
      await showSidebar.click();
    }
  }
  // The Soko Bots row opens the team's page at /agents.
  await sokoBotsLink.click();
  await expect(page).toHaveURL(/\/agents$/);
}

test("new organization sees helpful empty states on Soko Bots", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(90_000);
  const size = testInfo.project.name;
  const width = page.viewportSize()!.width;
  const errors = collectPageErrors(page);

  await page.goto("/");
  await rejectNonEssentialCookies(page);
  await openSokoBots(page, size);

  const invite = page.getByRole("link", { name: "Invite people" });
  await expect(invite).toBeVisible();
  await expect(invite).toHaveAttribute("href", "/company/team#invite-links");

  await page.getByRole("button", { name: "New Soko Bot" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Studio Desk");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/soko-bots\/[^/]+$/);
  await expect(page.getByRole("heading", { name: "Schedules" })).toBeVisible();
  await expect(page.getByText("Next disabled")).toHaveCount(0);
  const schedules = page.locator("section", {
    has: page.getByRole("heading", { name: "Schedules" }),
  });
  await expect(
    schedules.getByText("Off", { exact: true }).first(),
  ).toBeVisible();

  await page.getByRole("switch", { name: "Advanced" }).click();
  await page.getByRole("button", { name: "Archive" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Archive" })
    .click();
  await expect(page).toHaveURL(/\/agents$/);

  const sokoBots = page.getByRole("region", { name: "Soko Bots" });
  // The archived bot waits behind a closed disclosure.
  const archivedRow = sokoBots.getByRole("button", { name: /^Archived 1$/ });
  await expect(archivedRow).toBeVisible();
  await expect(archivedRow).toHaveAttribute("aria-expanded", "false");
  const restore = sokoBots.getByRole("button", { name: "Restore Studio Desk" });
  await expect(restore).toBeHidden();
  await archivedRow.click();
  await expect(archivedRow).toHaveAttribute("aria-expanded", "true");
  await expect(restore).toBeVisible();
  await expect(page.getByText("App.SokoBots")).toHaveCount(0);

  // The Restore action stays inside the viewport at every width.
  const box = await restore.boundingBox();
  expect(
    box && box.x >= 0 && box.x + box.width <= width,
    "Restore Studio Desk is outside the viewport",
  ).toBe(true);

  await restore.click();
  await expect(
    sokoBots.getByRole("link", { name: "Studio Desk", exact: true }),
  ).toBeVisible();
  await expect(archivedRow).toHaveCount(0);

  expect(errors).toEqual([]);
});

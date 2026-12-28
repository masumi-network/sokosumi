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
 * A Personal table stays in Personal: the same page after switching to the
 * Organization says at once that it cannot open the table, shows none of it,
 * and leads back to Files. On the way, archiving is confirmed by its own name.
 */
const ORGANIZATION = "Test Studio";
const TITLE = "E2E prices";

test.use({
  ...touchBelowDesktop,
  // Core answers 404 for a table outside the active workspace, also to a
  // grid poll (`/query`) still in flight at the switch.
  notFound: /\/v1\/drive\/tables\/[0-9a-f-]+(\/query)?$/,
});

function isPhone(page: Page) {
  return page.viewportSize()!.width < 768;
}

/** The workspace switcher this width shows: the rail icon, the sidebar row or, on a phone, the top bar's on a tab. */
async function workspaceTrigger(page: Page) {
  if (isPhone(page) && !page.url().endsWith("/you")) await page.goto("/you");
  const show = page.getByRole("button", { name: "Show sidebar" });
  const rail = page.getByRole("button", { name: "Switch organisation" });
  if (!(await rail.isVisible()) && (await show.isVisible())) await show.click();
  return page
    .getByTestId("workspace-switcher-chrome")
    .filter({ visible: true })
    .getByRole("button")
    .first();
}

/** On a tablet the sidebar opened for the switcher lies over the content. */
async function closeSidebar(page: Page) {
  const hide = page.getByRole("button", { name: "Hide sidebar" });
  if (page.viewportSize()!.width < 1024 && (await hide.isVisible())) {
    await hide.click();
  }
}

/** The switcher's menu lists "Invite members" only in an Organization. */
async function expectWorkspace(page: Page, kind: "Personal" | "Organization") {
  const menu = page.getByRole("menu");
  await expect(async () => {
    await (await workspaceTrigger(page)).click({ timeout: 2_000 });
    await expect(menu).toBeVisible({ timeout: 2_000 });
    try {
      await expect(
        menu.getByRole("menuitem", { name: "Invite members" }),
      ).toHaveCount(kind === "Organization" ? 1 : 0, { timeout: 1_000 });
    } finally {
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    }
  }).toPass({ timeout: 20_000 });
  await closeSidebar(page);
}

test("a table from another workspace says so at once and leads back to Files", async ({
  signedInPage: page,
}) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);

  await page.goto("/tables");
  await rejectNonEssentialCookies(page);
  await expectWorkspace(page, "Personal");
  if (isPhone(page)) await page.goto("/tables");
  const create = page.getByRole("dialog", { name: "New table" });
  // A click before the reloaded page hydrates opens nothing.
  await expect(async () => {
    await page
      .getByRole("button", { name: "New table" })
      .click({ timeout: 2_000 });
    await expect(create).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await create.getByRole("textbox", { name: "Title" }).fill(TITLE);
  await create.getByRole("button", { name: "Create table" }).click();
  await expect(page).toHaveURL(/\/tables\/[^/?]+$/);
  const table = page.getByRole("heading", { name: TITLE });
  await expect(table).toBeVisible();

  // Archiving is confirmed with its own name, not "Save".
  await page.getByRole("button", { name: "Table options" }).click();
  await page.getByRole("menuitem", { name: "Archive table" }).click();
  const archive = page.getByRole("dialog", { name: "Archive table" });
  await expect(
    archive.getByRole("button", { name: "Archive table" }),
  ).toBeVisible();
  await expect(archive.getByRole("button", { name: "Save" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(archive).toBeHidden();

  const tableUrl = page.url();
  await (await workspaceTrigger(page)).click();
  await page
    .getByRole("menuitem", { name: new RegExp(`^${ORGANIZATION}\\b`) })
    .click();
  await expect(page.getByRole("menu")).toBeHidden();
  await expectWorkspace(page, "Organization");
  // A phone switches on Menu, so it comes back to the table by its address.
  if (isPhone(page)) await page.goto(tableUrl);
  // Reported without a minute of "Loading…".
  await expect(
    page.getByRole("heading", { name: "Can't open this table" }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(table).toHaveCount(0);
  // The same page, not a redirect away from the table.
  await expect(page).toHaveURL(tableUrl);
  // Asking again cannot bring it back, so there is no Retry.
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  const back = page
    .getByRole("main")
    .getByRole("link", { name: "Back to Files" });
  const box = await back.boundingBox();
  expect(
    box!.height,
    "Back to Files is a full tap target",
  ).toBeGreaterThanOrEqual(24);
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await expectNoSidewaysScroll(page);

  await back.click();
  await expect(page).toHaveURL(/\/tables/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Tables" }),
  ).toBeVisible();
  await expect(page.getByText(TITLE, { exact: true })).toHaveCount(0);
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});

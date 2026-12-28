import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user puts a Files Table on a Project and finds it on the
 * Project's Overview: create a Project, see its empty Tables section, create a
 * Table from there, pick the Project from the Table's menu, and follow the way
 * back (the header chip from tablet up, the dialog's link on a phone).
 */
const PROJECT = "Spring launch";
const TABLE = "Launch leads";

test.use(touchBelowDesktop);

test("a user puts a table on a project and finds it on the Overview", async ({
  signedInPage: page,
}, testInfo) => {
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/projects");
  await rejectNonEssentialCookies(page);
  await expect(
    page.getByRole("heading", { name: "No projects yet" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /^(New project|Create project)$/ })
    .filter({ visible: true })
    .first()
    .click();
  const wizard = page.getByRole("dialog", { name: "New project" });
  await wizard.getByLabel("Project name").fill(PROJECT);
  await wizard.getByRole("button", { name: "Continue" }).click();
  await wizard.getByRole("button", { name: "Continue" }).click();
  await wizard.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/projects\/[^/?]+$/);
  const overview = page.url();

  // The empty Tables section says where a table joins from.
  const section = page.getByTestId("project-tables");
  await expect(
    section.getByText("No tables on this project yet"),
  ).toBeVisible();
  await section.getByRole("link", { name: "Open tables" }).click();
  await expect(page).toHaveURL(/\/tables$/);

  await page.getByRole("button", { name: "New table" }).click();
  const create = page.getByRole("dialog", { name: "New table" });
  await create.getByLabel("Title").fill(TABLE);
  await create.getByRole("button", { name: "Create table" }).click();
  await expect(page).toHaveURL(/\/tables\/[0-9a-f-]{36}/);

  await page.getByRole("button", { name: "Table options" }).click();
  await page.getByRole("menuitem", { name: "Project…" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Put this table on a project",
  });
  await expect(
    dialog.getByRole("status").filter({ hasText: "Not on a project" }),
  ).toBeVisible();
  await dialog.getByRole("option", { name: PROJECT }).click();
  await expect(dialog.getByText(`On ${PROJECT}`)).toBeVisible();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  if (size === "phone") {
    // The header chip hides below md; the dialog links to the Project.
    await page.getByRole("button", { name: "Table options" }).click();
    await page.getByRole("menuitem", { name: "Project…" }).click();
    await dialog.getByRole("link", { name: `Open ${PROJECT}` }).click();
  } else {
    await page.getByRole("link", { name: PROJECT, exact: true }).click();
  }
  await expect(page).toHaveURL(overview);
  const row = section.getByRole("link", { name: new RegExp(TABLE) });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page).toHaveURL(/\/tables\/[0-9a-f-]{36}/);

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

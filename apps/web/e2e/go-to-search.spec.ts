import { expect, type Locator, type Page } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user jumps to a Project and a channel from search: create a
 * Project and a channel in an Organization, go to Tasks, open search and type
 * part of each name. The Projects group opens the Project page; the Channels
 * group opens the channel.
 */
const PROJECT = "Harbor Relaunch";
const CHANNEL = "Harbor Crew";

test.use(touchBelowDesktop);
test.use({ owner: { organization: true } });

async function openSearch(page: Page, size: string, query: string) {
  if (size === "phone") {
    await page.getByTestId("header-mobile-search-trigger").tap();
  } else {
    const globalSearch = page
      .getByRole("button", { name: "Search", exact: true })
      .and(page.locator("[aria-keyshortcuts]"));
    const showSidebar = page.getByRole("button", { name: "Show sidebar" });
    await globalSearch.or(showSidebar).first().waitFor();
    if (await showSidebar.isVisible()) await showSidebar.click();
    await globalSearch.click();
  }
  const dialog = page.getByRole("dialog", { name: "Search" });
  const input = dialog.getByRole("combobox");
  await expect(input).toBeVisible();
  if (size === "phone") await page.keyboard.type(query);
  else await input.fill(query);
  return dialog;
}

async function press(locator: Locator, size: string) {
  if (size === "phone") await locator.tap();
  else await locator.click();
}

test("a user opens a Project and a channel from search", async ({
  signedInPage: page,
}, testInfo) => {
  // Known app bug: global search calls GET /v1/contacts, which returns HTTP 500
  // (unqualified unaccent() in apps/core/src/services/contact-name-search.ts:78
  // and contact-search.service.ts:92-93) after a query moves search_path off public.
  test.fail(
    true,
    "Known bug: GET /v1/contacts returns HTTP 500 (unqualified unaccent() after search_path moves off public)",
  );
  test.setTimeout(90_000);
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/projects");
  await rejectNonEssentialCookies(page);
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
  const projectUrl = page.url();

  await page.goto(size === "phone" ? "/chat/rooms" : "/chat");
  if (size === "tablet") {
    await page.getByRole("button", { name: "Show sidebar" }).click();
  }
  await expect(
    page.getByText("No direct messages yet.").filter({ visible: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Create channel" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(CHANNEL);
  await page
    .getByRole("dialog", { name: "Create a channel" })
    .getByRole("button", { name: "Next", exact: true })
    .click();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/chat\/rooms\//);
  const channelUrl = page.url();

  // Search from another page, by part of the shared word.
  await page.goto("/tasks");
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
  const search = await openSearch(page, size, "harb");
  const project = search
    .getByRole("group", { name: "Projects" })
    .getByRole("option", { name: PROJECT });
  const channel = search
    .getByRole("group", { name: "Channels" })
    .getByRole("option", { name: CHANNEL });
  await expect(project).toBeVisible();
  await expect(channel).toBeVisible();
  await expect(
    search.getByText("No results found"),
    "search says No results found next to matches",
  ).toHaveCount(0);
  await expectNoSidewaysScroll(page);

  await press(project, size);
  await expect(page).toHaveURL(projectUrl);
  await expect(
    page.getByRole("heading", { level: 1, name: PROJECT }),
  ).toBeVisible();

  const again = await openSearch(page, size, "crew");
  await press(
    again
      .getByRole("group", { name: "Channels" })
      .getByRole("option", { name: CHANNEL }),
    size,
  );
  await expect(page).toHaveURL(channelUrl);
  await expectNoSidewaysScroll(page);

  expect(errors).toEqual([]);
});

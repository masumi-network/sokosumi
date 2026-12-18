import { expect, type Locator, type Page } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  seedCoworker,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user in an Organization finds a Schedule and a Coworker from
 * search: create an unassigned Schedule (its runs make unassigned Tasks, so
 * nothing spends credits), go to Tasks, open search and type part of its name.
 * The Schedules group opens the Schedule. Then search a Coworker: its row
 * opens New task with that Coworker already chosen; the draft is not sent.
 */
const SCHEDULE = "Weekly competitor report";

test.use({
  ...touchBelowDesktop,
  owner: { organization: true },
});

async function openSearch(page: Page, size: string, query: string) {
  if (size === "phone") {
    await page
      .getByTestId("header-mobile-search-trigger")
      .filter({ visible: true })
      .tap();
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

test("a user opens a Schedule and starts a Task with a Coworker from search", async ({
  signedInPage: page,
}, testInfo) => {
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);
  await seedCoworker();

  await page.goto("/schedules");
  await rejectNonEssentialCookies(page);
  await page
    .getByRole("button", { name: "New schedule" })
    .filter({ visible: true })
    .click();
  const form = page.getByRole("dialog", { name: "New schedule" });
  await form.getByRole("textbox", { name: "Name" }).fill(SCHEDULE);
  await form.getByRole("button", { name: "Create schedule" }).click();
  await expect(page.getByText("Schedule created")).toBeVisible();

  // Search from another page, by one word of the name.
  await page.goto("/tasks");
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
  const search = await openSearch(page, size, "competitor");
  const schedule = search
    .getByRole("group", { name: "Schedules" })
    .getByRole("option", { name: SCHEDULE });
  await expect(schedule).toBeVisible();
  await expect(
    search.getByText("No results found"),
    "search says No results found next to a match",
  ).toBeHidden();
  await expectNoSidewaysScroll(page);

  await press(schedule, size);
  await expect(page).toHaveURL(/\/schedules\/[^/?]+$/);
  await expect(
    page.getByRole("heading", { level: 1, name: SCHEDULE }),
  ).toBeVisible();

  const again = await openSearch(page, size, "seo");
  const coworker = again
    .getByRole("group", { name: "Coworkers" })
    .getByRole("option", { name: / New task$/ });
  await expect(coworker).toBeVisible();
  // The row's accessible name is "<Coworker> New task", its visible text
  // without the decorative avatar letter.
  const name = (await coworker.ariaSnapshot()).match(
    /option "(.+) New task"/,
  )?.[1];
  expect(name, "the Coworker row names its Coworker").toBeTruthy();
  await expectNoSidewaysScroll(page);

  await press(coworker, size);
  const draft = page.getByRole("dialog", { name: "New task" });
  await expect(draft).toBeVisible();
  await expect(
    draft.getByRole("combobox", { name: `Assignee: ${name}` }),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);

  expect(errors).toEqual([]);
});

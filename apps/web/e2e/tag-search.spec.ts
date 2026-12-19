import { expect, type Locator, type Page } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user finds work by its workspace tag in search: tag a Draft Task
// "Design", open search, type "#design" and see the tag and its Task (no "No
// results found"), pick the tag to filter the board, then type "desi" and open
// the Task from the tag's list.
//
// Tablet and desktop open search with the visible sidebar Search button.
// The phone taps its header Search, types and taps results, so it covers
// phone touch entry.
const TASK_NAME = "Spring campaign logo";
const TASK_DETAILS = "Draw the launch logo for the spring campaign";

test.use({
  ...touchBelowDesktop,
  owner: { name: "E2E Tester" },
});

async function openSearch(page: Page, size: string, query: string) {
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
  const input = dialog.getByRole("combobox");
  if (size === "phone") {
    // Opening by tap must focus the input so the on-screen keyboard shows.
    await expect(
      input,
      "search input is not focused after opening",
    ).toBeFocused();
    await page.keyboard.type(query);
  } else {
    await input.fill(query);
  }
  return dialog;
}

// Phone results are tapped, the rest clicked.
async function press(locator: Locator, size: string) {
  if (size === "phone") await locator.tap();
  else await locator.click();
}

test("a new user finds a tag and its Tasks in search", async ({
  signedInPage: page,
}, testInfo) => {
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  // The local stack has no Redis, so suggestTaskTags throws unavailable (HTTP 503).
  await page.route("**/api/tasks/tag-suggestions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tags: [] }),
    }),
  );

  await page.goto("/tasks");
  await rejectNonEssentialCookies(page);
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();

  // Phone: the floating Create task button. Tablet: open the sidebar first.
  if (size === "phone") {
    await page.getByRole("button", { name: "Create task" }).click();
  } else {
    const newTaskButton = page.getByRole("button", { name: "New task" });
    const showSidebar = page.getByRole("button", { name: "Show sidebar" });
    await expect(newTaskButton.or(showSidebar)).toBeVisible();
    if (!(await newTaskButton.isVisible())) {
      await showSidebar.click();
      await expect(newTaskButton).toBeVisible();
    }
    await newTaskButton.click();
  }
  const newTask = page.getByRole("dialog", { name: "New task" });
  await newTask.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type("E2E Tester");
  await page.keyboard.press("Enter");
  await expect(
    newTask.getByRole("combobox", { name: "Assignee: E2E Tester" }),
  ).toBeVisible();
  await newTask.getByRole("textbox", { name: "Task name" }).fill(TASK_NAME);
  await newTask.getByRole("textbox", { name: "Details" }).fill(TASK_DETAILS);
  await newTask
    .getByRole("region", { name: "Tags" })
    .getByRole("button", { name: "Tags" })
    .click();
  await page
    .getByRole("textbox", { name: "Find or create a tag" })
    .fill("Design");
  await page
    .getByRole("button", { name: "Create “Design”", exact: true })
    .click();
  await expect(
    newTask.getByRole("button", { name: "Remove Design" }),
  ).toBeVisible();
  await page.getByRole("dialog", { name: "Tags" }).press("Escape");
  await expect(page.getByRole("dialog", { name: "Tags" })).toBeHidden();
  await newTask.getByRole("button", { name: "Create task" }).click();
  await newTask.getByRole("button", { name: "Bring me to the task" }).click();
  const heading = page.getByRole("heading", { level: 1, name: TASK_NAME });
  await expect(heading).toBeVisible();
  const taskUrl = page.url();
  const taskOption = { name: new RegExp(`^${RegExp.escape(TASK_NAME)}`) };

  // "#design" matches no Task title, so only the tag group answers it.
  let search = await openSearch(page, size, "#design");
  const tag = search.getByRole("option", { name: "#Design" });
  await expect(tag).toBeVisible();
  let tagged = search.getByRole("group", { name: "Tasks tagged Design" });
  await expect(tagged.getByRole("option", taskOption)).toBeVisible();
  await expect(
    search.getByText("No results found"),
    "search says No results found next to a matching tag",
  ).toBeHidden();
  await expectNoSidewaysScroll(page);

  await press(tag, size);
  await expect(page).toHaveURL(/\/tasks\?tag=/);
  await expect(page.getByText("Tags: Design")).toBeVisible();
  await expect(page.getByRole("link", { name: TASK_NAME })).toBeVisible();

  search = await openSearch(page, size, "desi");
  tagged = search.getByRole("group", { name: "Tasks tagged Design" });
  await press(tagged.getByRole("option", taskOption), size);
  await expect(page).toHaveURL(taskUrl);
  await expect(heading).toBeVisible();
  await expect(page.getByText(TASK_DETAILS)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Properties" })).toBeVisible();
  // Picking a result hands focus to the new page, not back to Search
  // (whose focus tooltip would cover it).
  await expect(
    page.getByRole("tooltip"),
    "a tooltip shows over the Task opened from search",
  ).toBeHidden();
  await expectNoSidewaysScroll(page);

  expect(errors).toEqual([]);
});

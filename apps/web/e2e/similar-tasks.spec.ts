import { expect, type Page } from "@playwright/test";
import { emptyBoardNewTask } from "./first-task.ts";
import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user creates a Draft Task, starts a second one about the same thing,
// and New task lists the first under "Open tasks with similar titles". The
// match opens in a new tab, so the draft brief stays.
//
// In the legacy test, Sokosumi named a Task from its brief with its own model,
// so the name was not known up front. The local stack has no naming service,
// so the first Task gets an explicit name here and the second brief repeats
// that name, as a teammate pasting the same request would.
const FIRST_NAME = "Write the launch newsletter";
const FIRST_BRIEF = "Write the launch newsletter for our new pricing plans";

test.use(touchBelowDesktop);

// The first Task comes from the empty board, the next from the sidebar header
// (on a tablet the sidebar opens first). A phone uses its round button for both.
async function openNewTask(
  page: Page,
  brief: string,
  size: string,
  taskName?: string,
) {
  if (taskName || size === "phone") {
    await emptyBoardNewTask(page).click();
  } else {
    if (size === "tablet") {
      await page.getByRole("button", { name: "Show sidebar" }).click();
    }
    await page.getByRole("button", { name: "New task" }).click();
  }
  const newTask = page.getByRole("dialog", { name: "New task" });
  await newTask.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type("Playwright");
  await page.keyboard.press("Enter");
  await expect(
    newTask.getByRole("combobox", { name: "Assignee: Playwright" }),
  ).toBeVisible();
  if (taskName) {
    await newTask.getByRole("textbox", { name: "Task name" }).fill(taskName);
  }
  await newTask.getByRole("textbox", { name: "Details" }).fill(brief);
  return newTask;
}

test("New task lists an open Task with a similar title", async ({
  signedInPage: page,
  context,
}, testInfo) => {
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  // The local stack has no Redis, so suggestTaskTags returns HTTP 503.
  await page.route("**/api/tasks/tag-suggestions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tags: [] }),
    }),
  );

  await page.goto("/tasks");
  await rejectNonEssentialCookies(page);
  await expect(
    page.getByRole("heading", { name: "No tasks yet" }),
  ).toBeVisible();
  let newTask = await openNewTask(page, FIRST_BRIEF, size, FIRST_NAME);
  // Nothing to match yet.
  await expect(
    newTask.getByRole("region", { name: /similar titles/ }),
  ).toBeHidden();
  await newTask.getByRole("button", { name: "Create task" }).click();
  await newTask.getByRole("button", { name: "Bring me to the task" }).click();
  await expect(page).toHaveURL(/\/tasks\/[^/?]+$/);
  await expect(
    page.getByRole("heading", { level: 1, name: FIRST_NAME }),
  ).toBeVisible();
  const taskName = FIRST_NAME;
  const taskUrl = page.url();

  await page.goto("/tasks");
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
  newTask = await openNewTask(page, `${taskName} for the team`, size);
  const similar = newTask.getByRole("region", {
    name: "Open tasks with similar titles",
  });
  const match = similar.getByRole("link", {
    name: new RegExp(`^${RegExp.escape(taskName)}`),
  });
  await expect(match).toBeVisible();
  await expect(match).toHaveAttribute("target", "_blank");
  await expect(
    newTask.getByRole("status").getByText("1 open task with a similar title"),
  ).toBeAttached();
  await expectNoSidewaysScroll(page);

  const [opened] = await Promise.all([
    context.waitForEvent("page"),
    match.click(),
  ]);
  await expect(opened).toHaveURL(taskUrl);
  await expect(
    opened.getByRole("heading", { level: 1, name: taskName }),
  ).toBeVisible();
  // The brief being written stays in the first tab.
  await expect(newTask.getByRole("textbox", { name: "Details" })).toBeVisible();

  expect(errors).toEqual([]);
});

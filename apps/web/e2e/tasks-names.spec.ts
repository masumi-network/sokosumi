import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user's Task uses the board's words everywhere: the status picker
 * finds Completed by the Done column, and the user's initials read the same on
 * the task page, the board card and the Filters coworker list.
 */
const TASK = "Draft the spring newsletter intro";

test.use(touchBelowDesktop);
test.use({ owner: { name: "E2E Names" } });

test("the status picker finds Done, and initials read EN on three surfaces", async ({
  signedInPage: page,
}) => {
  test.setTimeout(60_000);
  const errors = collectPageErrors(page);

  await page.goto("/tasks");
  await rejectNonEssentialCookies(page);

  // Create a Task for yourself. A tablet keeps New task in the closed sidebar.
  const newTask = page
    .getByRole("button", { name: "New task" })
    .filter({ visible: true });
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  await newTask.or(showSidebar).first().waitFor();
  if (!(await newTask.isVisible())) await showSidebar.click();
  await newTask.click();
  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByRole("textbox", { name: "Task name" }).fill(TASK);
  await dialog.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type("E2E Names");
  await page.getByRole("option", { name: /E2E Names/ }).click();
  await expect(
    dialog.getByRole("combobox", { name: "Assignee: E2E Names" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Create task" }).click();
  await dialog.getByRole("button", { name: "Bring me to the task" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: TASK }),
  ).toBeVisible();

  // The task page shows both initials, EN.
  const assignee = page
    .getByRole("combobox", { name: /^Assignee:/ })
    .filter({ visible: true });
  await expect(assignee).toHaveText(/^EN/);

  // The status picker finds a status by its board column.
  await page.getByRole("combobox", { name: /^Status:/ }).click();
  await page.getByPlaceholder("Change status…").fill("Done");
  await expect(page.getByRole("option", { name: /^Draft/ })).toHaveCount(0);
  await page.getByRole("option", { name: /^Completed/ }).click();
  await expect(page.getByText("Task status updated")).toBeVisible();

  // The board card and the Filters coworker list show EN too.
  await page.goto("/tasks");
  const done = page.getByRole("region", { name: "Done" });
  await expect(done.getByRole("link", { name: TASK })).toBeVisible();
  await expect(done.getByRole("img", { name: "E2E Names" })).toHaveText("EN");
  await page.getByRole("button", { name: "Filters" }).click();
  await page
    .getByRole("button", { name: /^Coworker/ })
    .or(page.getByRole("menuitem", { name: /^Coworker/ }))
    .click();
  await expect(page.getByRole("option", { name: /E2E Names/ })).toHaveText(
    /EN/,
  );

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

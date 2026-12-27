import { expect } from "@playwright/test";

import {
  collectPageErrors,
  coreUrl,
  signIn,
  test,
  touchBelowDesktop,
  watchConsole,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Tasks never leave a new user at a dead end: a board search with no match
 * names the search, a comment that fails to send says so, and an archived
 * link to a Task restored since opens the live Task.
 */
test.use(touchBelowDesktop);
test.use({ owner: { name: "Ada Tester", organization: true } });

test("search, comment and archived-link dead ends explain themselves", async ({
  page,
  context,
  baseURL,
  seeded,
}) => {
  coreUrl(baseURL);
  await signIn(page, baseURL!, seeded.owner, seeded.organizationId);
  const consoleErrors = watchConsole(page, baseURL!);
  const errors = collectPageErrors(page);

  // The local stack has no Redis, so suggestTaskTags throws unavailable (HTTP 503).
  await page.route("**/api/tasks/tag-suggestions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tags: [] }),
    }),
  );

  await page.goto("/tasks?create=true");
  await rejectNonEssentialCookies(page);
  const newTask = page.getByRole("dialog", { name: "New task" });
  await newTask
    .getByRole("textbox", { name: "Task name" })
    .fill("Spring newsletter subject lines");
  await newTask
    .getByRole("textbox", { name: "Details" })
    .fill("Draft three subject lines for the spring newsletter.");
  await newTask.getByRole("button", { name: "Create task" }).click();
  const goToTask = newTask.getByRole("button", {
    name: "Bring me to the task",
  });
  await goToTask.click();
  await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
  const taskUrl = page.url();
  const taskId = taskUrl.split("/").at(-1);
  const title = await page.getByRole("heading", { level: 1 }).innerText();

  await page.goto("/tasks");
  await page
    .getByRole("searchbox", { name: "Search tasks" })
    .fill("zebra podcast");
  await expect(
    page.getByRole("heading", { name: "No tasks match your search" }),
  ).toBeVisible();
  const emptySearch = page
    .getByRole("heading", { name: "No tasks match your search" })
    .locator("..");
  await expect(
    emptySearch.getByText("Nothing matches “zebra podcast”"),
  ).toBeVisible();
  // The search field has its own "Clear search" icon; use the empty state's.
  await emptySearch
    .locator("..")
    .getByRole("button", { name: "Clear search" })
    .click();
  const search = page.getByRole("searchbox", { name: "Search tasks" });
  await expect(page).not.toHaveURL(/q=/);
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();

  // Open it in the app and let it settle: a page still loading its code when
  // the network drops shows the error page instead.
  await page.getByRole("link", { name: title }).click();
  await expect(page).toHaveURL(taskUrl);
  await page.waitForLoadState("networkidle");

  const errorsBeforeOffline = consoleErrors.length;
  await context.setOffline(true);
  await page.getByRole("textbox", { name: "Write a comment..." }).click();
  await page.keyboard.type("Use the bakery case.");
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByText("Failed to post comment")).toBeVisible();
  await context.setOffline(false);
  // Drop only the expected offline failures recorded during setOffline(true).
  const offlineErrors = consoleErrors.splice(errorsBeforeOffline);
  consoleErrors.push(
    ...offlineErrors.filter(
      (entry) =>
        !entry.includes("ERR_INTERNET_DISCONNECTED") &&
        !entry.includes("Failed to fetch"),
    ),
  );

  const archived = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      response.url().endsWith(`/v1/tasks/${taskId}`),
  );
  await page.getByRole("button", { name: "Archive" }).click();
  await expect(page).toHaveURL(/\/tasks(\?|$)/);
  // Archive leaves at once and archives in the background: wait for its
  // request: leaving the page first aborts it.
  expect((await archived).ok()).toBe(true);
  await page.goto("/tasks/archived");
  await page.getByRole("link", { name: title }).click();
  // Wait for navigation so Restore targets the task page, not the list row.
  await expect(page).toHaveURL(`/tasks/archived/${taskId}`);
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page).toHaveURL(taskUrl);

  // The archived link outlives the restore: it opens the live Task.
  await page.goto(`/tasks/archived/${taskId}`);
  await expect(page).toHaveURL(taskUrl);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);

  expect(errors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

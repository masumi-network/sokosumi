import { expect } from "@playwright/test";

import { checkPageErrors, openDocument, test } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

const title =
  "Plan the November newsletter for the spring menu launch with a chef note";

test("create, rename, archive, restore and complete a task", async ({
  signedInPage: page,
}) => {
  test.setTimeout(60_000);
  await openDocument(page, "/tasks");
  await rejectNonEssentialCookies(page);
  await expect(
    page.getByRole("button", { name: "View options" }),
  ).toBeVisible();
  await page.keyboard.press("Alt+N");
  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type("Playwright");
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByRole("combobox", { name: "Assignee: Playwright" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("combobox", { name: "Status: Draft" }),
  ).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "Task name" })
    .fill("Plan the November newsletter");
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(
    dialog.getByText(/Nothing starts until you set it to Ready/),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Bring me to the task" }).click();
  await expect(page).toHaveTitle(/Plan the November newsletter/);
  const participants = page.getByRole("button", { name: /^Participants:/ });
  await expect(participants).toBeVisible();
  expect((await participants.boundingBox())?.height).toBeGreaterThanOrEqual(24);
  const edit = page.getByRole("dialog", { name: "Edit task" });
  const field = edit.getByRole("textbox", { name: "Task name" });
  const openEdit = async () => {
    await page
      .getByRole("button", { name: "Actions", exact: true })
      .press("Enter");
    await page.getByRole("menuitem", { name: "Edit" }).press("Enter");
  };
  await openEdit();
  await field.fill(title);
  expect(
    await field.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await edit.getByRole("button", { name: "Save" }).click();
  const heading = page.getByRole("heading", { level: 1, name: title });
  await expect(heading).toBeVisible();
  await expect(page.getByRole("combobox", { name: /^Assignee:/ })).toHaveCount(
    1,
  );
  await openEdit();
  await expect(field).toHaveValue(title);
  await field.fill("Discard this");
  const cancel = edit.getByRole("button", { name: "Cancel" });
  await cancel.click();
  await openEdit();
  await expect(field).toHaveValue(title);
  await cancel.click();
  await page.getByRole("link", { name: /^Back( to tasks)?$/ }).click();
  const task = page.getByRole("link", { name: title });
  await expect(task).toBeVisible();
  await expect(page.locator("article").getByText("No tags yet")).toHaveCount(0);
  await task.press("Enter");
  await expect(heading).toBeFocused();
  await page
    .getByRole("button", { name: "Archive", exact: true })
    .press("Enter");
  await page.getByRole("button", { name: "View options" }).press("Enter");
  await page.getByRole("link", { name: "Archived", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Archived tasks" }),
  ).toBeVisible();
  await expect(task).toBeVisible();
  await expect(task).not.toHaveCSS("white-space", "nowrap");
  const search = page.getByRole("searchbox", { name: "Search archived tasks" });
  const searchFor = async (query: string, message: string) => {
    await search.fill(query);
    await search.press("Enter");
    await expect(
      page.getByRole("status").filter({ hasText: message }),
    ).toBeAttached();
    await expect(search).toBeFocused();
  };
  await searchFor(title, `1 archived task matches “${title}”.`);
  await expect(task).toBeVisible();
  await searchFor(
    "zz-no-such-task",
    "No archived tasks match “zz-no-such-task”.",
  );
  await expect(task).toBeHidden();
  await search.clear();
  await search.press("Enter");
  await task.click();
  await page.getByRole("link", { name: "Archived tasks" }).click();
  await page.getByRole("button", { name: `Restore ${title}` }).click();
  await expect(page.getByText("is back on the board")).toBeVisible();
  await openDocument(page, "/tasks?status=DRAFT&sort=priority");
  await expect(
    page
      .getByRole("list", { name: "Active filters" })
      .getByText("Status: Draft"),
  ).toBeVisible();
  await task.click();
  await page.getByRole("combobox", { name: /^Status:/ }).click();
  await page.getByPlaceholder("Change status…").fill("Done");
  await expect(page.getByRole("option", { name: /^Draft/ })).toHaveCount(0);
  await page.getByRole("option", { name: /^Completed/ }).click();
  await expect(
    page.getByRole("combobox", { name: "Status: Completed" }),
  ).toBeVisible();
  await expect(page.getByText("Task status updated")).toBeVisible();
  await openDocument(page, "/tasks");
  const edge = page.getByRole("navigation", { name: "Columns past the edge" });
  await edge.getByRole("button", { name: /^Done\W*1 task$/ }).click();
  const done = page.getByRole("region", { name: "Done" });
  await expect(done).toBeFocused();
  await expect(done.getByRole("link", { name: title })).toBeInViewport();
  await expect(edge).toBeHidden();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBe(0);
  await checkPageErrors(page);
});

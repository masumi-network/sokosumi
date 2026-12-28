import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  coreUrl,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
  withoutAblyAuthErrors,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user drafts a Task for themself, completes it with a result through
// Core (their own API key, no credits: a person cannot set credits), then
// presses Save as document under the result. The row then links to the new
// Document; saving again after a reload opens that same Document instead of
// adding a copy; the Document holds the result under a line that links back to
// the Task. The key stays in memory, is never logged, and no screenshot is
// taken while it shows.
const TASK_NAME = "Plan our spring launch week";
const RESULT = `# Launch week plan

Here is a plan for the **spring launch week**.

- Reach 500 sign-ups by Friday
- Book 10 customer calls from the waitlist
`;

async function createApiKey(page: Page) {
  await page.goto("/developer/api-keys");
  await rejectNonEssentialCookies(page);
  // The list has loaded (and the page hydrated) once its empty state shows.
  await expect(
    page.getByText("Create your first API key to get started."),
  ).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Create new API key" });
  await page.getByRole("button", { name: "Create", exact: true }).click();
  if (!(await dialog.isVisible()))
    await page.getByRole("button", { name: "Create", exact: true }).click();
  await dialog.getByRole("textbox", { name: "Name" }).fill("E2E result doc");
  await dialog.getByRole("button", { name: "Create API key" }).click();
  const created = page.getByRole("dialog", { name: "New API key created" });
  const key = await created
    .getByRole("button")
    .filter({ hasNotText: /^(Done|Close)$/ })
    .first()
    .innerText();
  await created.getByRole("button", { name: "Done" }).click();
  return key.trim();
}

/** A Draft assigned to the user, so nothing runs and no credits are spent. */
async function draftOwnTask(page: Page, firstName: string) {
  // Its sidebar button is hidden at tablet width; the shortcut is not.
  await page.keyboard.press("Alt+N");
  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type(firstName);
  await page.keyboard.press("Enter");
  await dialog
    .getByRole("combobox", { name: "Status: Draft" })
    .waitFor({ state: "attached" });
  await dialog.getByRole("textbox", { name: "Task name" }).fill(TASK_NAME);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await dialog.getByRole("button", { name: "Bring me to the task" }).click();
  await expect(page).toHaveURL(/\/tasks\/[^/?]+$/);
  return new URL(page.url()).pathname.split("/").pop() as string;
}

async function saveAsDocument(page: Page) {
  const save = page
    .getByRole("button", { name: "Save as document" })
    .filter({ visible: true });
  // The server draws the button before a reloaded page can answer a click.
  await page.waitForLoadState("networkidle");
  await save.scrollIntoViewIfNeeded();
  await save.click();
  const open = page
    .getByRole("main")
    .getByRole("link", { name: "Open document" })
    .filter({ visible: true });
  await expect(open).toBeVisible();
  return open;
}

// The second Save as document intentionally hits 409 on POST /v1/drive/files
// to resolve the existing Document instead of creating a duplicate copy.
test.use({
  owner: { name: "Saver" },
  conflict: /\/v1\/drive\/files$/,
  ...touchBelowDesktop,
});

test("Save as document keeps the result as one editable Document in Files", async ({
  signedInPage: page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const errors = collectPageErrors(page);

  const key = await createApiKey(page);
  const taskId = await draftOwnTask(page, "Saver");

  // Native fetch, no redirects: the key goes only to the paired Core.
  const core = coreUrl(baseURL);
  const done = await fetch(new URL(`/v1/tasks/${taskId}/events`, core), {
    method: "POST",
    redirect: "manual",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ status: "COMPLETED", comment: RESULT }),
  });
  expect(done.ok, `completing the Task failed: ${done.status}`).toBe(true);
  expect((await done.json()).data.transactionId, "charged").toBeNull();

  await page.reload();
  const open = await saveAsDocument(page);
  await expect(page.getByText(`Saved “${TASK_NAME}” to Files.`)).toBeVisible();
  await expect(open).toHaveAttribute("href", /^\/documents\/[^/]+$/);
  const href = await open.getAttribute("href");

  // After a reload the action is back; saving again finds the same file.
  await page.reload();
  const again = await saveAsDocument(page);
  await expect(
    page.getByText(`“${TASK_NAME}” is already in Files.`),
  ).toBeVisible();
  await expect(again, "second copy").toHaveAttribute("href", href!);

  await again.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  const back = page.getByRole("link", { name: TASK_NAME }).first();
  await expect(page.getByText("Saved from the task").first()).toBeVisible();
  await expect(page.getByText("Book 10 customer calls").first()).toBeVisible();
  if (await back.isVisible()) {
    await expect(back).toHaveAttribute("href", new RegExp(`/tasks/${taskId}$`));
  }

  await expectNoSidewaysScroll(page);
  expect(withoutAblyAuthErrors(errors), "page errors").toEqual([]);
});

import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  coreUrl,
  test,
  touchBelowDesktop,
  withoutAblyAuthErrors,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user drafts a Task for themself, completes it with a result through
// Core (their own API key, no credits: a person cannot set credits), then
// presses Copy under the result. The clipboard holds the rendered HTML, with
// its heading, link, list and table, and the Markdown as plain text. The key
// stays in memory, is never logged, and no screenshot is taken while it shows.
const TASK_NAME = "Spring launch email plan";
const RESULT = `## Spring launch email plan

Send on **Tuesday 10 March**. Full brief in the [launch notes](https://example.com/spring-launch).

1. Teaser to the whole list
2. Launch email with the offer

| Email | Send date |
| --- | --- |
| Teaser | 3 March |
| Launch | 10 March |
`;

test.use(touchBelowDesktop);
test.use({ owner: { name: "Copier E2E" } });

async function createApiKey(page: Page) {
  await page.goto("/developer/api-keys");
  await rejectNonEssentialCookies(page);
  const create = page.getByRole("button", { name: "Create", exact: true });
  await expect(create).toBeVisible();
  await create.click();
  const dialog = page.getByRole("dialog", { name: "Create new API key" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("E2E result copy");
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
  await expect(
    dialog.getByRole("combobox", { name: "Status: Draft" }),
  ).toBeAttached();
  await dialog.getByRole("textbox", { name: "Task name" }).fill(TASK_NAME);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await dialog.getByRole("button", { name: "Bring me to the task" }).click();
  await expect(page).toHaveURL(/\/tasks\/[^/?]+$/);
  return new URL(page.url()).pathname.split("/").pop() as string;
}

test("Copy puts the result on the clipboard with its formatting", async ({
  signedInPage: page,
  context,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: baseURL!,
  });
  // Avoid external Google favicon redirect -> 404 for the synthetic example.com link.
  await page.route(
    /https:\/\/(www\.google\.com\/s2\/favicons|t\d+\.gstatic\.com\/faviconV2)/,
    (route) => route.fulfill({ status: 204, body: "" }),
  );
  const errors = collectPageErrors(page);

  const key = await createApiKey(page);
  const taskId = await draftOwnTask(page, "Copier");

  // Native fetch, no redirects: the key goes only to the paired Core.
  const core = coreUrl(baseURL);
  const done = await fetch(new URL(`/v1/tasks/${taskId}/events`, core).href, {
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
  const copy = page
    .getByRole("button", { name: "Copy", exact: true })
    .filter({ visible: true });
  await copy.scrollIntoViewIfNeeded();
  const copied = page.getByText("Result copied with formatting");
  // A click before hydration is lost: click until the app says it copied.
  await expect(async () => {
    if (!(await copied.isVisible())) await copy.click({ timeout: 1000 });
    await expect(copied).toBeVisible({ timeout: 1000 });
  }).toPass();

  const clipboard = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const text = async (type: string) => (await item.getType(type)).text();
    return {
      html: await text("text/html"),
      plain: await text("text/plain"),
    };
  });
  expect(clipboard.html).toMatch(/<h2>Spring launch email plan<\/h2>/);
  expect(clipboard.html).toMatch(/<strong>Tuesday 10 March<\/strong>/);
  expect(clipboard.html).toMatch(
    /<a href="https:\/\/example\.com\/spring-launch">launch notes<\/a>/,
  );
  expect(clipboard.html).toMatch(/<ol>[\s\S]*<li>Teaser to the whole list/);
  expect(clipboard.html).toMatch(/<table>[\s\S]*<td>3 March<\/td>/);
  expect(clipboard.plain).toBe(RESULT);

  // Download is an icon button too: its menu still offers PDF and Word.
  await page
    .getByRole("button", { name: "Download", exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Export as PDF" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Export as Word document" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  expect(withoutAblyAuthErrors(errors), "page errors").toEqual([]);
});

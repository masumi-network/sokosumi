import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import JSZip from "jszip";

import {
  collectPageErrors,
  coreUrl,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user downloads a finished Task result as Word, named after the Task.
// A new user has no free way to get a result from someone else, so they finish
// their own Task with a written result through their own API key, as a Coworker
// would through the API. The key stays in memory: it is never logged and no
// screenshot is taken while it shows.
const RESULT = [
  "# Spring newsletter launch plan",
  "",
  "## Channels",
  "",
  "- Newsletter to current subscribers",
  "- LinkedIn company page",
  "",
  "## Steps",
  "",
  "1. Draft the issue",
  "2. Review with the team",
  "",
  "| Channel | Budget |",
  "| --- | --- |",
  "| LinkedIn ads | 500 |",
].join("\n");

// Phone: the floating Create task button. Tablet: open the sidebar first.
async function createOwnTask(page: Page) {
  await page.goto("/tasks");
  await rejectNonEssentialCookies(page);
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
  const fab = page.getByRole("button", { name: "Create task" });
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  const newTaskButton = page.getByRole("button", { name: "New task" });
  await fab.or(showSidebar).or(newTaskButton).first().waitFor();
  if (await fab.isVisible()) await fab.click();
  else {
    if (await showSidebar.isVisible()) await showSidebar.click();
    await newTaskButton.click();
  }
  const newTask = page.getByRole("dialog", { name: "New task" });
  await newTask.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type("Playwright");
  await page.keyboard.press("Enter");
  await newTask
    .getByRole("combobox", { name: "Status: Draft" })
    .waitFor({ state: "attached" });
  await newTask
    .getByRole("textbox", { name: "Task name" })
    .fill("Spring newsletter launch plan");
  await newTask
    .getByRole("textbox", { name: "Details" })
    .fill("Launch plan for the spring newsletter: channels, steps and budget");
  await newTask.getByRole("button", { name: "Create task" }).click();
  await newTask.getByRole("button", { name: "Bring me to the task" }).click();
  await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
  const name = await page.getByRole("heading", { level: 1 }).innerText();
  return { id: page.url().split("/").pop() as string, name };
}

async function createApiKey(page: Page) {
  await page.goto("/developer/api-keys");
  await expect(
    page.getByText("Create your first API key to get started."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create new API key" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("E2E result");
  await dialog.getByRole("button", { name: "Create API key" }).click();
  const created = page.getByRole("dialog", { name: "New API key created" });
  // The key is the dialog's one button that is neither Done nor Close.
  const key = await created
    .getByRole("button")
    .filter({ hasNotText: /^(Done|Close)$/ })
    .first()
    .innerText();
  await created.getByRole("button", { name: "Done" }).click();
  return key.trim();
}

async function download(page: Page, item: string) {
  await page.getByRole("button", { name: "Download" }).click();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: item }).click(),
  ]);
  return file;
}

test.use(touchBelowDesktop);

test("a finished Task result downloads as Word", async ({
  signedInPage: page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const errors = collectPageErrors(page);

  const task = await createOwnTask(page);
  const key = await createApiKey(page);
  // Native fetch, not page.request: Playwright's DEBUG=pw:api prints request headers.
  // No redirects, so the key goes only to the paired Core; failures report status only.
  const core = coreUrl(baseURL);
  const finished = await fetch(new URL(`/v1/tasks/${task.id}/events`, core), {
    method: "POST",
    redirect: "manual",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ status: "COMPLETED", comment: RESULT }),
  });
  expect(finished.status, "finishing the Task failed").toBe(201);

  // The board's Done column, then the Task.
  await page.goto("/tasks");
  await page.getByRole("link", { name: task.name }).click();
  // The result repeats the Task's name as its own heading, further down.
  await expect(
    page
      .getByRole("heading", { name: "Spring newsletter launch plan" })
      .first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Download" }).scrollIntoViewIfNeeded();
  await expectNoSidewaysScroll(page);

  const word = await download(page, "Export as Word document");
  expect(word.suggestedFilename()).toBe(`${task.name}.docx`);
  const xml = await (await JSZip.loadAsync(readFileSync(await word.path())))
    .file("word/document.xml")
    ?.async("string");
  expect(xml?.includes("<w:tbl>"), "the Word file has no table").toBe(true);
  expect(xml?.includes('w:val="clear"'), "the header has no clear fill").toBe(
    true,
  );
  expect(xml?.includes('w:val="solid"'), "the header is painted solid").toBe(
    false,
  );

  expect(errors).toEqual([]);
});

test.fixme("a finished Task result downloads as PDF", () => {
  // Fixme: the nightly Playwright container does not install Puppeteer's Chrome for /api/export/pdf.
});

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl, resolvePreviewCoreUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp } from "./sign-up.ts";

// A new user drafts a Task for themself, completes it with a result through
// Core (their own API key, no credits: a person cannot set credits), then
// presses Save as document under the result. The row then links to the new
// Document; saving again after a reload opens that same Document instead of
// adding a copy; the Document holds the result under a line that links back to
// the Task. The key stays in memory, is never logged, and no screenshot is
// taken while it shows.
const BASE_URL = resolveBaseUrl(process.env);
// Anywhere but a PR preview the spec skips with the reason.
const CORE = (() => {
  try {
    return { url: resolvePreviewCoreUrl(BASE_URL), skip: false as const };
  } catch (error) {
    return { url: "", skip: (error as Error).message };
  }
})();
if (CORE.skip) process.stderr.write(`${CORE.skip}\n`);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const TASK_NAME = "Plan our spring launch week";
const RESULT = `# Launch week plan

Here is a plan for the **spring launch week**.

- Reach 500 sign-ups by Friday
- Book 10 customer calls from the waitlist
`;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser?.close());

async function createApiKey(page: Page) {
  await page.goto(`${BASE_URL}/developer/api-keys`);
  // The list has loaded (and the page hydrated) once its empty state shows.
  await page.getByText("Create your first API key to get started.").waitFor();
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
  await page.waitForURL(/\/tasks\/[^/?]+$/);
  return new URL(page.url()).pathname.split("/").pop() as string;
}

async function saveAsDocument(page: Page) {
  const save = page
    .getByRole("button", { name: "Save as document" })
    .filter({ visible: true });
  await save.scrollIntoViewIfNeeded();
  await save.click();
  const open = page
    .locator("main")
    .getByRole("link", { name: "Open document" })
    .filter({ visible: true });
  await open.waitFor();
  return open;
}

for (const { name: size, isMobile, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("Save as document keeps the result as one editable Document in Files", {
      skip: Boolean(CORE.skip),
    }, async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await openSignUp(page, BASE_URL);
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("Saver");
      await page.getByRole("textbox", { name: "Last name" }).fill("E2E");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      // Sign-up lands on Home at /chat.
      await page.waitForURL(`${BASE_URL}/chat`);

      const key = await createApiKey(page);
      const taskId = await draftOwnTask(page, "Saver");

      // Native fetch, no redirects: the key goes only to the paired Core.
      const done = await fetch(`${CORE.url}/v1/tasks/${taskId}/events`, {
        method: "POST",
        redirect: "manual",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ status: "COMPLETED", comment: RESULT }),
      });
      assert.ok(done.ok, `completing the Task failed: ${done.status}`);
      assert.equal((await done.json()).data.transactionId, null, "charged");

      await page.reload();
      const open = await saveAsDocument(page);
      await page.getByText(`Saved “${TASK_NAME}” to Files.`).waitFor();
      const href = await open.getAttribute("href");
      assert.match(href ?? "", /^\/documents\/[^/]+$/);
      await page.screenshot({
        path: `${RESULTS_DIR}task-result-document-${size}-1-saved.png`,
      });

      // After a reload the action is back; saving again finds the same file.
      await page.reload();
      const again = await saveAsDocument(page);
      await page.getByText(`“${TASK_NAME}” is already in Files.`).waitFor();
      assert.equal(await again.getAttribute("href"), href, "second copy");

      await again.click();
      await page.waitForURL(`${BASE_URL}${href}`);
      const back = page.getByRole("link", { name: TASK_NAME }).first();
      await page.getByText("Saved from the task").first().waitFor();
      await page.getByText("Book 10 customer calls").first().waitFor();
      if (await back.isVisible())
        assert.match(
          (await back.getAttribute("href")) ?? "",
          new RegExp(`/tasks/${taskId}$`),
        );
      await page.screenshot({
        path: `${RESULTS_DIR}task-result-document-${size}-2-document.png`,
      });

      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      await context.close();
      assert.equal(overflow, 0, `page overflows by ${overflow}px`);
      assert.deepEqual(errors, [], "page errors");
    });
  });
}

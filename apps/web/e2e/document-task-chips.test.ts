import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user writes a plan in a new Document and links a Draft Task in it:
// the link shows the Task's live status, and the chip opens the Task. A link
// to a Task nobody can open stays a plain link. Each size signs up its own
// disposable mail.tm inbox; everything it does is free.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const TASK_NAME = "Write the launch announcement";
const NO_SUCH_TASK = "01a226b2-0000-7000-8000-000000000001";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, isMobile, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("a Task link in a Document shows the Task's live status", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      const mailbox = await createMailbox();
      await page.goto(`${BASE_URL}/signup`);
      await page.getByLabel("Email").fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByLabel("First name").fill("E2E");
      await page.getByLabel("Last name").fill("Tester");
      await page
        .getByLabel("Code from the email")
        .fill(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      await page.waitForURL(/\/chat/);

      // A Draft for no one: nothing runs and nothing is charged.
      const showSidebar = page.getByRole("button", { name: "Show sidebar" });
      await page.goto(`${BASE_URL}/tasks`);
      await page.getByRole("heading", { name: "Backlog" }).waitFor();
      const fab = page.getByRole("button", { name: "Create task" });
      if (await fab.isVisible()) await fab.click();
      else {
        if (await showSidebar.isVisible()) await showSidebar.click();
        await page.getByRole("button", { name: "New task" }).click();
      }
      const newTask = page.getByRole("dialog", { name: "New task" });
      await newTask.getByRole("textbox", { name: "Task name" }).fill(TASK_NAME);
      await newTask.getByRole("combobox", { name: /^Status/ }).click();
      await page.keyboard.type("Draft");
      await page.keyboard.press("Enter");
      await newTask.getByRole("combobox", { name: "Status: Draft" }).waitFor();
      await newTask.getByRole("button", { name: "Create task" }).click();
      await newTask
        .getByRole("button", { name: "Bring me to the task" })
        .click({ timeout: 120_000 });
      await page.getByRole("heading", { level: 1, name: TASK_NAME }).waitFor();
      // What a person copies from the address bar.
      const taskUrl = page.url().split("?")[0];

      await page.goto(`${BASE_URL}/drive?view=workspace`);
      const newDocument = page.getByRole("button", { name: "New document" });
      await page
        .getByRole("tab", { name: "Workspace", selected: true })
        .waitFor();
      // Narrow screens fold it into the More actions menu.
      if (await newDocument.isVisible()) await newDocument.click();
      else {
        await page.getByTestId("files-mobile-actions").click();
        await page.getByRole("menuitem", { name: "New document" }).click();
      }
      await page.waitForURL(/\/documents\//);
      const editor = page.getByRole("textbox", {
        name: "Document",
        exact: true,
      });
      await editor.click();
      await page.keyboard.type(
        // Enter after a list line starts the next "- " itself.
        `Launch plan\n\n- [announcement](${taskUrl})\n[old idea](${BASE_URL}/tasks/${NO_SUCH_TASK})`,
      );
      // Leave the line so the links render.
      await page.getByRole("textbox", { name: "Document title" }).click();

      const chip = page.getByRole("link", { name: `${TASK_NAME}: Draft` });
      await chip.waitFor();
      await noSidewaysScroll(page);
      await page.screenshot({
        path: `${RESULTS_DIR}document-task-chips-${size}.png`,
      });
      const chips = await page.locator(".cm-task-chip").count();

      await chip.click();
      await page.getByRole("heading", { level: 1, name: TASK_NAME }).waitFor();
      await context.close();

      assert.equal(chips, 1, "no chip for a Task the reader cannot open");
      assert.deepEqual(errors, []);
    });
  });
}

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user's Tasks say what happened in plain words: the board is called
// Tasks like the navigation, a Task without details does not print its name
// twice, and a Ready Task restored from the archive says it came back as a
// draft.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];
const TASK = "Draft a welcome post for the newsletter";

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("board title, description and restore toast read plainly", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const shot = (step: string) =>
        page.screenshot({
          path: `${RESULTS_DIR}tasks-copy-${size}-${step}.png`,
        });

      await page.goto(`${BASE_URL}/signup`);
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("E2E");
      await page.getByRole("textbox", { name: "Last name" }).fill("Copy");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      await page.waitForURL(`${BASE_URL}/`);

      // The board uses the navigation's name.
      await page.goto(`${BASE_URL}/tasks`);
      await page.getByRole("heading", { level: 1, name: "Tasks" }).waitFor();
      await page.waitForFunction(() => document.title === "Sokosumi - Tasks");

      // A Ready Task for yourself, with no details.
      const newTask = page
        .getByRole("button", { name: "New task" })
        .filter({ visible: true });
      const showSidebar = page.getByRole("button", { name: "Show sidebar" });
      await newTask.or(showSidebar).first().waitFor();
      if ((await newTask.count()) === 0) await showSidebar.click();
      await newTask.first().click();
      const dialog = page.getByRole("dialog", { name: "New task" });
      await dialog.getByRole("textbox", { name: "Task name" }).fill(TASK);
      await dialog.getByRole("combobox", { name: /^Assignee:/ }).click();
      await page.keyboard.type("E2E Copy");
      await page.getByRole("option", { name: /E2E Copy/ }).click();
      await dialog
        .getByRole("combobox", { name: "Assignee: E2E Copy" })
        .waitFor();
      await dialog.getByRole("combobox", { name: /^Status:/ }).click();
      await page.getByRole("option", { name: /^Ready/ }).click();
      await dialog.getByRole("combobox", { name: "Status: Ready" }).waitFor();
      await dialog.getByRole("button", { name: "Create task" }).click();
      await dialog
        .getByRole("button", { name: "Bring me to the task" })
        .click();
      await page.getByRole("heading", { level: 1, name: TASK }).waitFor();

      // The name is not repeated as the description.
      const description = page
        .getByRole("heading", { level: 2, name: "Description" })
        .locator("..");
      await description.getByText("—").waitFor();
      assert.equal(await description.getByText(TASK).count(), 0);
      await shot("1-task-page");

      // Archive, then restore from the archived list.
      await page.getByRole("button", { name: "Archive" }).click();
      await page.waitForURL(/\/tasks(\?|$)/);
      const restore = page.getByRole("button", { name: `Restore ${TASK}` });
      // Archive finishes in the background; reload until the row is listed.
      for (let attempt = 0; attempt < 5; attempt++) {
        await page.goto(`${BASE_URL}/tasks/archived`);
        await page
          .getByRole("heading", { level: 1, name: "Archived tasks" })
          .waitFor();
        // isVisible() does not wait; waitFor() does, for up to 10 s a load.
        const listed = await restore.waitFor({ timeout: 10_000 }).then(
          () => true,
          () => false,
        );
        if (listed) break;
      }
      await restore.click();
      await page.getByText(`${TASK} is back on the board as a draft`).waitFor();
      await shot("2-restored-as-draft");

      await context.close();
      assert.deepEqual(errors, []);
    });
  });
}

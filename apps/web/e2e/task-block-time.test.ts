import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user blocks time for a Draft Task from its Actions menu: the Calendar
// opens New event with the Task's name and link, the name is not read as a
// quick-add sentence ("report" would make it a Schedule), and the saved
// event's details open the Task again. Each size signs up its own disposable
// mail.tm inbox; everything it does is free.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const TASK_NAME = "Write the Q1 launch report";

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
    test("Block time puts a Task on the Calendar and the event opens the Task", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
        // Not the server's zone: the Calendar renders again in the browser's.
        timezoneId: "America/Los_Angeles",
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

      // A Draft: nothing runs and nothing is charged.
      await page.goto(`${BASE_URL}/tasks`);
      await page.getByRole("heading", { name: "Backlog" }).waitFor();
      const fab = page.getByRole("button", { name: "Create task" });
      if (await fab.isVisible()) await fab.click();
      else {
        const showSidebar = page.getByRole("button", { name: "Show sidebar" });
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
      const taskUrl = new URL(page.url()).pathname;

      await page.getByRole("button", { name: "Actions" }).click();
      await page.getByRole("menuitem", { name: "Block time" }).click();
      await page.waitForURL(/\/calendar/);

      const title = page.getByTestId("calendar-event-title");
      await title.waitFor({ timeout: 60_000 });
      assert.equal(await title.inputValue(), TASK_NAME);
      await page
        .getByTestId("calendar-event-destination")
        .getByText("Event in your Sokosumi calendar")
        .waitFor();
      const notes = await page
        .getByRole("textbox", { name: "Notes" })
        .inputValue();
      assert.ok(notes.endsWith(taskUrl), `notes "${notes}" link the Task`);
      await noSidewaysScroll(page);
      await page.screenshot({
        path: `${RESULTS_DIR}task-block-time-form-${size}.png`,
      });

      await page.getByRole("button", { name: "Create" }).click();
      await page
        .getByTestId("calendar-event-title")
        .waitFor({ state: "hidden" });
      // Done with the form: a reload does not open it again.
      assert.ok(!new URL(page.url()).searchParams.has("block"));
      await page
        // A phone lists Agenda rows; wider screens draw blocks on the grid.
        .getByTestId(
          size === "phone" ? "calendar-agenda-row" : "calendar-entry",
        )
        .filter({ hasText: TASK_NAME })
        .first()
        .click();
      const detail = page.getByTestId("calendar-detail");
      await detail.getByRole("link", { name: "Open task" }).click();
      await page.getByRole("heading", { level: 1, name: TASK_NAME }).waitFor();
      await noSidewaysScroll(page);
      await context.close();

      assert.deepEqual(errors, []);
    });
  });
}

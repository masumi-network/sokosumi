import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new owner records their own holiday on Company > Holidays. The New task
 * assignee picker then says they are away, and the Task page warns that the
 * leave covers the due date. Free only: the Task stays a Draft for a member.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

/** `YYYY-MM-DD`, `days` from today in UTC. */
function day(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}task-assignee-leave-${size}-${step}.png`,
  });
}

async function assertNoOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page is ${overflow}px wider than the screen`);
}

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("leave shows in the assignee picker and over the due date", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);

      // A day either side of today covers "today" in any time zone.
      await page.goto(`${BASE_URL}/company/holidays`);
      await page.getByRole("button", { name: "Record days away" }).click();
      const record = page.getByRole("dialog", { name: "Record days away" });
      await record.getByLabel("From").fill(day(-1));
      await record.getByLabel("To").fill(day(4));
      await record.getByRole("button", { name: "Add" }).click();
      await record.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Remove" }).waitFor();

      await page.keyboard.press("Alt+n");
      const newTask = page.getByRole("dialog", { name: "New task" });
      await newTask
        .getByRole("textbox", { name: "Task name" })
        .fill("Write the December newsletter");
      await newTask.getByRole("combobox", { name: /^Assignee:/ }).click();
      const me = page.getByRole("option", { name: /Ada Tester/ });
      await me.waitFor();
      assert.match(await me.innerText(), /Away until/);
      await assertNoOverflow(page);
      await shot(page, name, "picker");
      await me.click();

      await newTask.getByRole("button", { name: "Set a due date" }).click();
      const due = page.getByRole("dialog", { name: "Due date" });
      await due.getByLabel("Due date").fill(day(2));
      await due.getByRole("button", { name: "Save" }).click();
      await newTask.getByRole("button", { name: "Create task" }).click();
      await newTask
        .getByRole("button", { name: "Bring me to the task" })
        .click();

      await page.getByText(/^Away .+, including the due date$/).waitFor();
      await assertNoOverflow(page);
      await shot(page, name, "task");

      // Move the due date past the leave; the note goes back to "until".
      await page.getByRole("button", { name: /^Move due date to / }).click();
      await page.getByText(/^Due date moved to /).waitFor();
      await page.getByText(/^Away until /).waitFor();
      await shot(page, name, "task-moved");

      // No hydration error: the server and browser write the range alike.
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

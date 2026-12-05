import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * Follow up a meeting: a new owner puts a meeting from three days ago on
 * their own Sokosumi calendar (a guest address is stored, never invited),
 * opens it and picks Follow up. New task opens named after the meeting with
 * its time, guest and notes in the brief. It opens as a Draft (Private in an
 * Organization), so nothing runs and nothing is charged.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const MEETING = "Pricing call";
const GUEST = "ana@example.com";
const NOTES = "Agreed to send the new price sheet.";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("Follow up on a past meeting opens a prefilled New task", async () => {
      const page = await (
        await browser.newContext({
          viewport,
          isMobile,
          hasTouch: isMobile,
          timezoneId: "UTC",
        })
      ).newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);

      const day = new Date(Date.now() - 3 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      await page.goto(`${BASE_URL}/calendar?view=week&date=${day}`);
      await page.getByRole("button", { name: "New event" }).click();
      const form = page.getByTestId("calendar-event-form");
      await form.getByRole("textbox", { name: "Title" }).fill(MEETING);
      await form.locator('input[type="date"]').fill(day);
      await form.locator('input[type="time"]').first().fill("10:00");
      const guest = form.getByRole("textbox", {
        name: "Add an e-mail address",
      });
      await guest.fill(GUEST);
      await guest.press("Enter");
      await form.getByText(GUEST).waitFor();
      await form.getByRole("button", { name: "Add notes" }).click();
      await form.getByRole("textbox", { name: "Notes" }).fill(NOTES);
      await form.getByRole("button", { name: "Create" }).click();
      await form.waitFor({ state: "detached" });

      await page
        .getByTestId("calendar-entry")
        .filter({ hasText: MEETING })
        .first()
        .click();
      const detail = page.getByTestId("calendar-detail");
      await detail.getByRole("button", { name: "Follow up" }).click();

      const newTask = page.getByRole("dialog", { name: "New task" });
      const taskName = newTask.getByRole("textbox", { name: "Task name" });
      assert.equal(await taskName.inputValue(), `Follow up: ${MEETING}`);
      const brief = await newTask.innerText();
      assert.match(brief, /Follow-up from the meeting “Pricing call” on /);
      assert.match(brief, new RegExp(`Guests: ${GUEST}`));
      assert.match(brief, new RegExp(NOTES));

      // The brief holds owner-only notes: it opens Private and a Draft.
      await newTask.getByRole("combobox", { name: "Status: Draft" }).waitFor();
      await newTask.getByRole("button", { name: "Create task" }).click();
      await newTask
        .getByRole("button", { name: "Bring me to the task" })
        .click({ timeout: 120_000 });
      await page
        .getByRole("heading", { level: 1, name: `Follow up: ${MEETING}` })
        .waitFor();
      // Saved Private: the owner-only guests and notes stay with the owner.
      await page
        .getByRole("complementary")
        .getByText("Private", { exact: true })
        .first()
        .waitFor();

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      assert.equal(overflow, false, "no sideways scroll");
      await page.screenshot({
        path: `${RESULTS_DIR}calendar-follow-up-task-${name}.png`,
      });
      assert.deepEqual(errors, []);
    });
  });
}

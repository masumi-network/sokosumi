import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

// A new user runs a Schedule through its whole life: create a weekly,
// unassigned Schedule that ends after 3 runs, Run now (its Task is unassigned,
// so nothing spends credits) and see the Task listed as Run now while
// "Scheduled runs so far" stays 0, pause and resume, add Thursday, then End:
// the Ends row says "Ended" and the Ended tab lists it. Each size signs up its
// own disposable mail.tm inbox. Free only.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const SCHEDULE = "Weekly competitor check";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}schedules-lifecycle-${size}-${step}.png`,
  });
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
}

/** The value next to a label in the detail page's Properties. */
function property(page: Page, label: string) {
  return page
    .getByRole("complementary")
    .locator("dt", { hasText: new RegExp(`^${label}$`) })
    .locator("xpath=following-sibling::dd[1]");
}

async function moreAction(page: Page, item: string) {
  await page
    .getByRole("main")
    .getByRole("button", { name: "More actions" })
    .click();
  await page.getByRole("menuitem", { name: item }).click();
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
    test("a new user creates, runs, pauses, edits and ends a Schedule", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
        timezoneId: "America/Los_Angeles",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);

      await page.goto(`${BASE_URL}/schedules`);
      await page
        .getByRole("button", { name: "New schedule" })
        .filter({ visible: true })
        .first()
        .click();
      const form = page.getByRole("dialog", { name: "New schedule" });
      await form.getByRole("textbox", { name: "Name" }).fill(SCHEDULE);
      await form.getByRole("radio", { name: "Weekly" }).click();
      await form.getByRole("button", { name: /^Ends / }).click();
      await page
        .getByRole("menuitemradio", { name: "After a number of runs" })
        .click();
      await form.getByRole("spinbutton", { name: "Ends" }).fill("3");
      await shot(page, size, "1-new-schedule");
      await form.getByRole("button", { name: "Create schedule" }).click();

      await page.waitForURL(/\/schedules\/[^/?]+$/);
      await page.getByRole("heading", { level: 1, name: SCHEDULE }).waitFor();
      assert.equal(await property(page, "Ends").innerText(), "After 3 runs");
      await noSidewaysScroll(page);
      await shot(page, size, "2-created");

      // Run now makes a Task at once; it does not count toward "after 3".
      await page
        .getByRole("main")
        .getByRole("button", { name: "Run now" })
        .click();
      await page.getByText("Task created").waitFor();
      const task = page.getByRole("link", { name: new RegExp(SCHEDULE) });
      await task.filter({ hasText: "Run now" }).waitFor();
      assert.equal(
        await property(page, "Scheduled runs so far").innerText(),
        "0",
      );
      await noSidewaysScroll(page);
      await shot(page, size, "3-run-now");

      await page
        .getByRole("main")
        .getByRole("button", { name: "Pause" })
        .click();
      await property(page, "State").getByText("Paused").waitFor();
      await page
        .getByRole("main")
        .getByRole("button", { name: "Resume" })
        .click();
      await property(page, "State").getByText("Active").waitFor();

      await moreAction(page, "Edit");
      const edit = page.getByRole("dialog", { name: "Edit schedule" });
      await edit.getByRole("button", { name: "Thursday" }).click();
      await edit.getByRole("button", { name: "Save changes" }).click();
      await property(page, "Repeats")
        .getByText("Weekly (Monday, Thursday, 9:00 AM)")
        .waitFor();

      await moreAction(page, "End");
      await page
        .getByRole("alertdialog", { name: "End this schedule?" })
        .getByRole("button", { name: "End schedule" })
        .click();
      await property(page, "State").getByText("Ended").waitFor();
      // The planned end no longer applies once the Schedule is ended.
      assert.equal(await property(page, "Ends").innerText(), "Ended");
      await noSidewaysScroll(page);
      await shot(page, size, "4-ended");

      // Back to the list and through the state tabs, as a user switches them.
      await page
        .getByRole("main")
        .getByRole("link", { name: "Schedules" })
        .click();
      await page.waitForURL(/\/schedules$/);
      await page.getByRole("tab", { name: "Ended" }).click();
      await page.waitForURL(/scheduleState=ENDED/);
      await page
        .getByRole("tabpanel", { name: "Ended" })
        .getByRole("link", { name: SCHEDULE })
        .waitFor();
      await shot(page, size, "5-ended-tab");
      await page.getByRole("tab", { name: "All" }).click();
      await page.waitForURL(/\/schedules$/);
      const all = page.getByRole("tabpanel", { name: "All" });
      await all.getByRole("link", { name: SCHEDULE }).waitFor();
      // The list is no longer busy once the All rows have landed.
      assert.equal(await all.getAttribute("aria-busy"), null);

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

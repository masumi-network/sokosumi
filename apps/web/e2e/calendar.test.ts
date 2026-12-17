import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp, waitForSetup } from "./sign-up.ts";

// A new user's first look at the Calendar: reach it through the app's own
// navigation (the You page on a phone, the Work sidebar elsewhere), see it
// open on today with no filter counted and an empty state that says so, then
// schedule a Task and find it in the agenda. Each size signs up its own
// disposable mail.tm inbox. Runs in Los Angeles, where the UTC day is
// tomorrow every evening.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const TASK = "Draft the December newsletter intro";

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

async function openCalendar(page: Page, size: string) {
  const tabs = page.getByRole("navigation", { name: "Main navigation" });
  if (size === "phone") {
    await tabs.getByRole("link", { name: "You", exact: true }).click();
    await page.waitForURL(`${BASE_URL}/you`);
    await page
      .getByRole("navigation", { name: "You" })
      .getByRole("link", { name: "Calendar", exact: true })
      .click();
  } else {
    await tabs.getByRole("button", { name: "Work", exact: true }).click();
    await page.getByRole("link", { name: "Calendar", exact: true }).click();
  }
  await page.waitForURL(/\/calendar/);
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("a new user's Calendar opens on today, then shows a scheduled Task", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({
        viewport,
        isMobile: size !== "desktop",
        hasTouch: size !== "desktop",
        timezoneId: "America/Los_Angeles",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const shot = (step: string) =>
        page.screenshot({ path: `${RESULTS_DIR}calendar-${size}-${step}.png` });

      await openSignUp(page, BASE_URL);
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("E2E");
      await page.getByRole("textbox", { name: "Last name" }).fill("Tester");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      await waitForSetup(page, BASE_URL);

      await openCalendar(page, size);
      // An empty calendar says so, and no filter is counted on a first visit.
      await page
        .getByText(/^Nothing (scheduled this (week|month)|coming up)$/)
        .waitFor();
      await page
        .getByRole("button", { name: "Show & filter", exact: true })
        .first()
        .waitFor();
      // The grid opens on today's period, in the browser's zone.
      const today = page.getByRole("button", { name: "Today", exact: true });
      if (await today.isVisible())
        assert.equal(await today.isDisabled(), true, "opened away from today");
      await shot("1-empty");

      await page
        .getByRole("button", { name: "Schedule a task" })
        .and(page.locator(":visible"))
        .click();
      const dialog = page.getByRole("dialog", { name: "New task" });
      await dialog.getByRole("textbox", { name: "Task name" }).fill(TASK);
      // A Calendar Task needs a home; the first choice is "No project".
      await dialog.getByRole("combobox", { name: "Project" }).click();
      await page.keyboard.press("Enter");
      await dialog.getByRole("button", { name: "Schedule task" }).click();
      await dialog.getByRole("heading", { name: "Task created" }).waitFor();
      await dialog.getByRole("button", { name: "Close" }).click();

      await page.getByRole("radio", { name: "Agenda" }).click();
      await page.getByRole("button", { name: new RegExp(TASK) }).waitFor();
      await shot("2-agenda");

      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      await context.close();
      assert.equal(overflow, 0, `page overflows by ${overflow}px`);
      assert.deepEqual(errors, []);
    });
  });
}

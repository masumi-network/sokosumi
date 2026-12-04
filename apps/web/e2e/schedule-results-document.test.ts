import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

// A new user saves a Schedule's results as one Document: create an unassigned
// weekly Schedule, Run now twice, write a result on each run's Task and mark
// it Completed by hand, then Save results as a Document on the Schedule. The
// Document opens with both results, newest first. Free only: unassigned Tasks
// spend no credits.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const SCHEDULE = "Weekly competitor check";
const RESULTS = [
  "Acme added a free plan.",
  "Globex cut its Pro price to 29 EUR.",
];

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}schedule-results-document-${size}-${step}.png`,
  });
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
}

/** Run now, open the new Task, write its result and mark it Completed, then go back to the Schedule. */
async function finishRun(page: Page, result: string) {
  await page.getByRole("main").getByRole("button", { name: "Run now" }).click();
  await page.getByRole("button", { name: "Open task" }).click();
  await page.waitForURL(/\/tasks\/[^/?]+$/);
  await page.getByRole("textbox", { name: "Write a comment..." }).fill(result);
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByRole("main").getByText(result).waitFor();
  await page.getByRole("combobox", { name: "Status: Ready" }).click();
  await page.getByRole("option", { name: /^Completed/ }).click();
  await page.getByRole("combobox", { name: "Status: Completed" }).waitFor();
  await page.getByRole("link", { name: SCHEDULE }).click();
  await page.waitForURL(/\/schedules\/[^/?]+$/);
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
    test("a new user saves a Schedule's results as one Document", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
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
      await form.getByRole("button", { name: "Create schedule" }).click();
      await page.waitForURL(/\/schedules\/[^/?]+$/);
      await page.getByRole("heading", { level: 1, name: SCHEDULE }).waitFor();

      for (const result of RESULTS) await finishRun(page, result);

      const save = page.getByRole("button", {
        name: "Save results as a Document",
      });
      await save.scrollIntoViewIfNeeded();
      await noSidewaysScroll(page);
      await shot(page, size, "1-schedule");
      await save.click();

      await page.waitForURL(/\/documents\/[^/?]+$/);
      const doc = page.getByRole("textbox", { name: "Document" });
      const newest = doc.getByText(RESULTS[1]);
      const older = doc.getByText(RESULTS[0]);
      await newest.waitFor();
      await older.waitFor();
      const [newestTop, olderTop] = await Promise.all([
        newest.evaluate((node) => node.getBoundingClientRect().top),
        older.evaluate((node) => node.getBoundingClientRect().top),
      ]);
      assert.ok(newestTop < olderTop, "newest result comes first");
      await noSidewaysScroll(page);
      await shot(page, size, "2-document");

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

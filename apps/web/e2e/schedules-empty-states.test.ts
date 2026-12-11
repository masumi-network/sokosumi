import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

// A new user meets the Schedules empty states: the first visit offers
// New schedule inside the empty list, a paused Schedule says to resume it,
// and a link to a schedule that doesn't exist lands on "This schedule isn't
// here" with a way back to the list. Each size signs up its own mail.tm
// inbox, because only a fresh workspace has no schedules. Free only.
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
    path: `${RESULTS_DIR}schedules-empty-states-${size}-${step}.png`,
  });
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
    test("a new user goes from an empty list to a missing Schedule and back", async () => {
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
      const empty = page.getByRole("tabpanel", { name: "All" });
      await empty.getByRole("heading", { name: "No schedules yet" }).waitFor();
      await shot(page, size, "1-empty");
      await empty.getByRole("button", { name: "New schedule" }).click();

      const form = page.getByRole("dialog", { name: "New schedule" });
      await form.getByRole("textbox", { name: "Name" }).fill(SCHEDULE);
      await form.getByRole("button", { name: "Create schedule" }).click();
      await page.waitForURL(/\/schedules\/[^/?]+$/);
      await page.getByRole("heading", { level: 1, name: SCHEDULE }).waitFor();

      const main = page.getByRole("main");
      await main.getByRole("button", { name: "Pause" }).click();
      await main.getByText(/^Paused\. Resume the schedule/).waitFor();
      await shot(page, size, "2-paused");

      // A deleted schedule and a wrong link both get Core's 404.
      await page.goto(`${BASE_URL}/schedules/${randomUUID()}`);
      await page
        .getByRole("heading", { name: "This schedule isn’t here" })
        .waitFor();
      await shot(page, size, "3-gone");
      await page
        .getByRole("main")
        .getByRole("link", { name: "Back to schedules" })
        .click();
      await page.waitForURL(/\/schedules$/);
      await page
        .getByRole("tabpanel", { name: "All" })
        .getByRole("link", { name: SCHEDULE })
        .waitFor();

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

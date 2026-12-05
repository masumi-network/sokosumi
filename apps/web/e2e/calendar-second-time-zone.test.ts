import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user in Los Angeles adds New York as a second time zone from the
// Calendar's Show menu: Day view draws New York's hours beside their own,
// three hours ahead, and the choice survives a reload. Nothing is saved
// server-side; the choice lives in the calendar prefs cookie.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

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
    await tabs.getByRole("button", { name: "Calendar", exact: true }).click();
    await page
      .getByRole("link", { name: "Calendar", exact: true })
      .filter({ visible: true })
      .first()
      .click();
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
    test("a second time zone shows beside the hours and stays after a reload", async () => {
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
        page.screenshot({
          path: `${RESULTS_DIR}calendar-second-zone-${size}-${step}.png`,
        });

      await page.goto(`${BASE_URL}/signup`);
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
      await page.waitForURL(/\/(chat)?$/);

      await openCalendar(page, size);
      await page.getByRole("radio", { name: "Day", exact: true }).click();
      const hours = page.getByTestId("calendar-second-zone-hours");
      assert.equal(await hours.count(), 0, "second zone shown before choosing");

      await page.getByRole("button", { name: "Show", exact: true }).click();
      await page
        .getByRole("button", { name: "Second time zone None", exact: true })
        .click();
      await page.getByPlaceholder("Search time zones").fill("New York");
      await page.getByRole("option", { name: /America\/New York/ }).waitFor();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");

      await hours.waitFor();
      // Los Angeles to New York is three hours ahead all year.
      const head = page.getByTestId("calendar-second-zone-head");
      assert.match((await head.textContent()) ?? "", /\+3h/);
      await shot("1-chosen");

      await page.reload();
      // On a phone the grid mounts twice while the page loads; wait for one.
      await hours.first().waitFor();
      await page.waitForFunction(
        () =>
          document.querySelectorAll(
            '[data-testid="calendar-second-zone-hours"]',
          ).length === 1,
      );
      await shot("2-reloaded");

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

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user's first look at the Calendar: reach it through the app's own
// navigation (the You page on a phone, the Calendar rail elsewhere), see an
// empty calendar called empty (nothing was filtered yet, and a phone is told
// to tap +, not press a key), then add an event from a sentence and find it.
// On the phone the Agenda keeps each time on one line. Each size signs up its
// own disposable mail.tm inbox. Runs in Los Angeles.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const EVENT = "Planning call with Jonas";

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

async function openCalendar(page: Page, size: string) {
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  if (size === "phone") {
    await nav.getByRole("link", { name: "You", exact: true }).click();
    await page.waitForURL(`${BASE_URL}/you`);
    await page
      .getByRole("navigation", { name: "You" })
      .getByRole("link", { name: "Calendar", exact: true })
      .click();
  } else {
    await nav.getByRole("button", { name: "Calendar", exact: true }).click();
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
    test("a new user's empty Calendar says so, then shows an event added from a sentence", async () => {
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
      await page.waitForURL(/\/chat/);

      await openCalendar(page, size);
      // Nothing was filtered yet: the calendar is empty, not "filtered".
      const empty = page.getByText(/^Nothing planned\./);
      await empty.waitFor();
      assert.equal(
        await page.getByText("Nothing here with these filters.").count(),
        0,
      );
      if (size === "phone")
        assert.match((await empty.textContent()) ?? "", /Tap \+/);
      await shot("1-empty");

      await page
        .getByRole("button", { name: "New event" })
        .and(page.locator(":visible"))
        .click();
      const title = page.getByRole("textbox", { name: "Title" });
      await title.fill(`${EVENT} tomorrow at 10am`);
      await page
        .getByRole("button", { name: "Create", exact: true })
        .and(page.locator(":enabled"))
        .waitFor();
      await title.press("Enter");
      const entry = page.getByRole("button", { name: new RegExp(EVENT) });
      await entry.first().waitFor();
      await shot("2-event");

      // The sentence was parsed: the title alone, tomorrow 10–11 AM.
      await entry.first().click();
      // Tomorrow's calendar day in Los Angeles, safe across a DST change.
      const today = new Date().toLocaleDateString("en-CA", {
        timeZone: "America/Los_Angeles",
      });
      const next = new Date(`${today}T12:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      const tomorrow = new Intl.DateTimeFormat("en-US", {
        weekday: "long",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }).format(next);
      const details = page.getByRole("complementary", {
        name: "Entry details",
      });
      await details
        .getByRole("heading", { name: EVENT, exact: true })
        .waitFor();
      await details
        .getByText(`${tomorrow} · 10:00 AM – 11:00 AM`, { exact: true })
        .waitFor();
      await shot("3-details");
      await page.keyboard.press("Escape");

      if (size === "phone") {
        // The phone opens on the Agenda: its time fits one line.
        const time = page
          .getByTestId("calendar-agenda-row")
          .first()
          .locator("span")
          .first();
        const box = await time.boundingBox();
        assert.ok(box && box.height < 24, `time wraps (${box?.height}px)`);
      }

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

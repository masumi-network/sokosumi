import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// Many events from a pasted list: a new user opens New event on the
// Calendar, switches to "Add several from a list", types three lines (one
// without a date), sees what each line becomes, adds the two dated ones and
// finds them on the Calendar. Each size signs up its own disposable inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const LIST = [
  "tomorrow 10:00 Plan review",
  "tomorrow Team offsite",
  "Board meeting",
].join("\n");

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
      .and(page.locator(":visible"))
      .first()
      .click();
  }
  await page.waitForURL(/\/calendar/);
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("adds the dated lines of a pasted list as own events", async () => {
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
          path: `${RESULTS_DIR}calendar-list-${size}-${step}.png`,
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
      // Setup ends on Home, which forwards to /chat.
      await page.waitForURL(
        (url) => url.pathname === "/" || url.pathname === "/chat",
      );

      await openCalendar(page, size);
      // A phone settles on Agenda after the first load; open the form after that.
      await page.waitForLoadState("networkidle");
      await page
        .getByRole("button", { name: "New event" })
        .and(page.locator(":visible"))
        .click();
      await page
        .getByRole("button", { name: "Add several from a list" })
        .click();
      await page
        .getByRole("textbox", { name: "Events, one per line" })
        .fill(LIST);

      const rows = page.getByTestId("calendar-list-rows").getByRole("listitem");
      assert.equal(await rows.count(), 3);
      await rows.nth(1).getByText("All day").waitFor();
      await rows
        .nth(2)
        .getByText("No date we can read", { exact: false })
        .waitFor();
      await shot("1-preview");

      await page.getByRole("button", { name: "Add 2 events" }).click();
      await page
        .getByTestId("calendar-list-form")
        .waitFor({ state: "detached" });

      // The Calendar moves to the first day added; both events are on it.
      for (const title of ["Plan review", "Team offsite"])
        await page
          .getByText(title)
          .and(page.locator(":visible"))
          .first()
          .waitFor();
      await shot("2-added");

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

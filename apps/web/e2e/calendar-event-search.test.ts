import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp } from "./sign-up.ts";

// A new user finds a Calendar event from search: create an event in the
// Sokosumi calendar, go to Tasks, open search and type a word of its title.
// The Events group lists it with its day and time; picking it opens the
// Calendar on that day with the event's details open. Picking it again from
// search while the Calendar is open opens the details too. Each size signs
// up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const TITLE = "Quokka pitch rehearsal";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}calendar-event-search-${size}-${step}.png`,
  });
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
}

async function openSearch(page: Page, size: string, query: string) {
  if (size === "phone") {
    await page.getByTestId("header-mobile-search-trigger").tap();
  } else {
    const showSidebar = page.getByRole("button", { name: "Show sidebar" });
    if (await showSidebar.isVisible()) await showSidebar.click();
    await page
      .getByRole("button", { name: "Search", exact: true })
      .and(page.locator("[aria-keyshortcuts]"))
      .click();
  }
  const dialog = page.getByRole("dialog", { name: "Search" });
  const input = dialog.getByRole("combobox");
  await input.waitFor();
  if (size === "phone") await page.keyboard.type(query);
  else await input.fill(query);
  return dialog;
}

async function press(locator: Locator, size: string) {
  if (size === "phone") await locator.tap();
  else await locator.click();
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
    test("a new user finds a Calendar event in search and opens it on its day", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
        timezoneId: "America/Los_Angeles",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      const mailbox = await createMailbox();
      await openSignUp(page, BASE_URL);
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
      // Home is /chat.
      await page.waitForURL(/\/chat$/);

      // An event today in the Sokosumi calendar; nothing is sent.
      await page.goto(`${BASE_URL}/calendar?view=agenda`);
      await page.getByRole("button", { name: "New event" }).click();
      await page.getByRole("textbox", { name: "Title" }).fill(TITLE);
      await page.getByRole("button", { name: "Create" }).click();
      await page.getByText(TITLE).first().waitFor();

      // Search from another page, by one word of the title.
      await page.goto(`${BASE_URL}/tasks`);
      await page.getByRole("heading", { name: "Backlog" }).waitFor();
      const search = await openSearch(page, size, "quokka");
      const event = search
        .getByRole("group", { name: "Events" })
        .getByRole("option", { name: new RegExp(`^${TITLE}`) });
      await event.waitFor();
      await noSidewaysScroll(page);
      await shot(page, size, "1-search");

      await press(event, size);
      await page.waitForURL(/\/calendar\?.*entry=/);
      const detail = page.getByTestId("calendar-detail");
      await detail.getByText(TITLE).waitFor();
      await noSidewaysScroll(page);
      await shot(page, size, "2-details");

      // Closing drops the link, then the same pick from the open Calendar.
      await page.keyboard.press("Escape");
      await detail.waitFor({ state: "hidden" });
      // The Calendar writes the browser's time zone into its URL once; a
      // navigation while Search is open closes Search, so let it settle.
      await page.waitForURL(
        (url) =>
          !url.searchParams.has("entry") && url.searchParams.has("timezone"),
      );
      await page.waitForLoadState("networkidle");
      const again = await openSearch(page, size, "quokka");
      await press(
        again
          .getByRole("group", { name: "Events" })
          .getByRole("option", { name: new RegExp(`^${TITLE}`) }),
        size,
      );
      await page.getByTestId("calendar-detail").getByText(TITLE).waitFor();
      await shot(page, size, "3-from-calendar");

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user per size (disposable mail.tm inbox) who skips Soko Bot setup
// opens Connections through the app's own navigation. The list loads without
// a Soko Bot; a search that matches nothing says so; a service's detail sheet
// takes focus and gives it back to its card on Escape; Connect on a Soko Bot
// service opens Soko Bot setup instead of failing. Connects no account.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}connections-${size}-${step}.png`,
  });
}

async function openConnections(page: Page, size: string) {
  if (size === "phone") {
    // Home forwards to /chat after sign-up; a tap during that hop is lost,
    // so tap You again until the You page opens.
    const you = page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "You" });
    for (let attempt = 0; attempt < 3; attempt++) {
      await you.click();
      const opened = await page
        .waitForURL(`${BASE_URL}/you`, { timeout: 10_000 })
        .then(() => true)
        .catch(() => false);
      if (opened) break;
    }
    await page
      .getByRole("navigation", { name: "You" })
      .getByRole("link", { name: "Connections", exact: true })
      .click();
  } else {
    // The tablet collapses the sidebar; the desktop keeps it open.
    if (size === "tablet") {
      await page.getByRole("button", { name: "Show sidebar" }).click();
    }
    await page.getByRole("button", { name: /^Open account summary/ }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page
      .getByRole("button", { name: "Connections", exact: true })
      .click();
  }
  await page.waitForURL(`${BASE_URL}/connections`);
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
    test("a new user without a Soko Bot opens Connections, a service's sheet and Connect", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      const mailbox = await createMailbox();
      await page.goto(`${BASE_URL}/signup`);
      // The cookie banner covers the form on a phone; it shows once the page
      // has hydrated, so waiting for it also keeps the typed email.
      await page
        .getByRole("button", { name: "Reject non-essential" })
        .click({ timeout: 15_000 })
        .catch(() => {});
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("E2E");
      await page
        .getByRole("textbox", { name: "Last name" })
        .fill("Connections");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .fill(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      const origin = new URL(BASE_URL).origin;
      await page.waitForURL(
        (url) =>
          url.origin === origin &&
          (url.pathname === "/" || url.pathname === "/chat"),
      );

      await openConnections(page, size);
      await page
        .getByRole("heading", { name: "Connections", level: 1 })
        .waitFor();
      // No Soko Bot yet: the list still loads (it was a 500 before).
      await page
        .getByRole("heading", { name: "Calendar & mail", level: 3 })
        .waitFor();
      assert.equal(
        await page.getByText("Could not load connections.").count(),
        0,
      );
      await shot(page, size, "1-list");

      const search = page.getByRole("searchbox", {
        name: "Search connections",
      });
      await search.fill("zzz-nothing");
      await page.getByText("No connections match.").waitFor();
      await shot(page, size, "2-no-match");
      await search.fill("gmail");

      // The detail sheet takes focus and returns it to its card on Escape.
      const card = page.getByRole("button", { name: "Gmail", exact: true });
      await card.click();
      const sheet = page.getByRole("dialog", { name: "Gmail" });
      await sheet.waitFor();
      await page.waitForFunction(() =>
        document.activeElement?.closest("[role=dialog]"),
      );
      await shot(page, size, "3-detail");
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      await page.waitForFunction(
        () => document.activeElement?.textContent?.trim() === "Gmail",
      );

      // Without a Soko Bot, Connect opens Soko Bot setup.
      await page.getByRole("button", { name: "Connect Gmail" }).click();
      await page.waitForURL(`${BASE_URL}/personal-assistant`);
      await page
        .getByRole("heading", { name: "Name your Soko Bot", level: 1 })
        .waitFor();
      await shot(page, size, "4-setup");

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

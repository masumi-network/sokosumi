import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { after, before, describe, test } from "node:test";

import { type Browser, chromium, type Page } from "playwright";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user's contacts when something is missing or fails: a filtered map
// whose match has no location counts that person instead of saying nobody
// matches, and a person whose history read fails says it did not load
// instead of "No interactions yet". The failure is a 500 the browser
// answers for one Core read; nothing is written. Each size signs up its own
// disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const NAME = "Mira Testperson";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}contacts-load-${size}-${step}.png`,
  });
}

let browser: Browser;
before(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
after(() => browser.close());

for (const { name: size, isMobile, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("a new user's map and panel tell the truth when data is missing", async () => {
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
      // Later lands on Home, which may redirect on: wait to leave setup.
      await page.waitForURL((url) => !url.pathname.startsWith("/setup"));

      await page.goto(`${BASE_URL}/contacts`);
      await page.getByRole("button", { name: "Add someone" }).waitFor();
      await page.getByRole("button", { name: "Add someone" }).click();
      const add = page.getByRole("dialog", { name: "Add contact" });
      await add.getByLabel("Name").fill(NAME);
      await add.getByRole("button", { name: "Add contact" }).click();
      await page.getByRole("dialog", { name: NAME }).waitFor();
      await page.keyboard.press("Escape");

      // Map, filtered to the one relationship this person has.
      await page.getByRole("radio", { name: "Map" }).click();
      await page
        .getByText("The 1 contact here has no location yet", { exact: false })
        .waitFor();
      await page.getByRole("button", { name: "Filter" }).click();
      await page.getByRole("menuitem", { name: "Relationship" }).click();
      await page.getByRole("menuitemradio", { name: "Contact" }).click();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page
        .getByText("The 1 contact here has no location yet", { exact: false })
        .waitFor();
      assert.equal(
        await page.getByText("No contacts match these filters.").count(),
        0,
        "the map says nobody matches while the count says 1 person",
      );
      await shot(page, size, "1-map-filtered");

      // The person's history read fails: the panel says so. Loading the page
      // again drops the history the panel read when the contact was added.
      await page.route(/\/v1\/contacts\/[^/]+\/interactions/, (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          // Core is another origin: answer as it would, so the app reads it.
          headers: {
            "access-control-allow-origin": BASE_URL,
            "access-control-allow-credentials": "true",
          },
          body: JSON.stringify({
            error: "InternalServerError",
            message: "Internal error",
          }),
        }),
      );
      await page.goto(`${BASE_URL}/contacts`);
      await page
        .getByRole("button", { name: NAME })
        .filter({ visible: true })
        .first()
        .click();
      const panel = page.getByRole("dialog", { name: NAME });
      await panel
        .getByRole("alert")
        .filter({ hasText: "didn't load" })
        .waitFor({
          timeout: 60_000,
        });
      assert.equal(
        await panel.getByText(/^No interactions yet/).count(),
        0,
        "a failed timeline claims there are no interactions",
      );
      await shot(page, size, "2-panel-history-failed");

      await context.close();
      assert.deepEqual(errors, []);
    });
  });
}

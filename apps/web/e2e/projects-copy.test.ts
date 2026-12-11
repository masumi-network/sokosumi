import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user's first Project, read for its words: the briefing step says each
// thing once, the brand step's heading names the result, and closing the
// project explains what still runs without "cutoff" or "owed". Each size
// signs up its own disposable mail.tm inbox. Free only (brand generation).
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const PROJECT = "E2E copy launch";

const SIZES = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}projects-copy-${size}-${step}.png`,
  });
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, isMobile, ...viewport } of SIZES) {
  describe(size, () => {
    test("a new user's project setup and close say plainly what happens", async () => {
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
      await page.waitForURL(`${BASE_URL}/`);

      await page.goto(`${BASE_URL}/projects`);
      await page.getByRole("heading", { name: "No projects yet" }).waitFor();
      await page
        .getByRole("button", { name: /^(New project|Create project)$/ })
        .filter({ visible: true })
        .first()
        .click();
      const wizard = page.getByRole("dialog", { name: "New project" });
      await wizard.getByLabel("Project name").fill(PROJECT);
      await wizard.getByLabel("Website").fill("example.com");
      await wizard.getByRole("button", { name: "Continue" }).click();

      // The briefing step says each thing once, and the guidance tells what
      // the topic chips do.
      await wizard
        .getByRole("heading", { name: "Write the briefing" })
        .waitFor();
      await wizard
        .getByText("Say what this project is for and how it should sound.")
        .waitFor();
      await wizard
        .getByText("Cover these points. Click one to add it as a heading.")
        .waitFor();
      await wizard
        .getByText("Great briefings are 300+ words.", { exact: true })
        .waitFor();
      assert.equal(await wizard.getByText(/the more you write/i).count(), 0);
      await shot(page, size, "briefing");
      await wizard.getByRole("button", { name: "Goals" }).click();
      await page.keyboard.type("Sell more bread in spring.");
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Create project" }).click();

      // The brand step's heading ends on the result, not "Setting up brand".
      await wizard
        .getByRole("heading", {
          name: /^(Brand is ready|Brand didn't finish)$/,
        })
        .waitFor({ timeout: 120_000 });
      await shot(page, size, "brand-result");
      await wizard.getByRole("button", { name: "Open project" }).click();
      await page.getByRole("heading", { level: 1, name: PROJECT }).waitFor();

      // Closing says which scheduled work still runs, in plain words.
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Close" }).click();
      const confirm = page.getByRole("alertdialog", { name: "Close project?" });
      await confirm
        .getByText(
          "Scheduled runs that are already due still finish. Anything scheduled for later is canceled. You can't reopen a closed project.",
        )
        .waitFor();
      await shot(page, size, "close-dialog");
      await confirm.getByRole("button", { name: "Close project" }).click();
      const banner = page.getByText(
        /then moves to Closed\. Anything scheduled for later is canceled\./,
      );
      await banner.waitFor();
      assert.doesNotMatch(
        (await page.getByRole("main").textContent()) ?? "",
        /cutoff|owed/i,
      );
      await shot(page, size, "closing-banner");

      // The list card uses the same words as the banner.
      await page.goto(`${BASE_URL}/projects`);
      const card = page.getByRole("article").filter({ hasText: PROJECT });
      await card.getByText(/then moves to Closed/).waitFor();
      await shot(page, size, "closing-card");

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      assert.equal(overflow, false, "no sideways page scroll");
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

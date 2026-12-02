import assert from "node:assert/strict";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A brand-new organization's Ads, reached from the sidebar or, on a phone,
 * from the You page: the page asks for a project and creates one in place,
 * Campaigns says to connect an ad account and sends the reader on to
 * Accounts, which offers Google Ads and marks Meta Ads as coming soon, and
 * Market starts with its setup form. Nothing is connected or paid.
 */
const BASE_URL = resolveBaseUrl(process.env);

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function openAds(page: Page) {
  // Phones have no sidebar: the You page is their menu.
  const you = page.getByRole("link", { name: "You", exact: true });
  const marketing = page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Marketing" });
  // Right after sign-up, Home forwards to /chat and would replace a visit
  // started before then. Not `networkidle`: Ably keeps /chat busy.
  await page.waitForURL((url) => url.pathname === "/chat", { timeout: 30_000 });
  await you.or(marketing).first().waitFor({ timeout: 30_000 });
  if (await you.isVisible()) {
    await you.click();
    await page.getByTestId("you-ads").click();
  } else {
    // Ads sits in the Marketing group of the sidebar, which a tablet keeps
    // behind a toggle.
    const showSidebar = page.getByRole("button", { name: "Show sidebar" });
    if (await showSidebar.isVisible()) await showSidebar.click();
    await marketing.click();
    await page.getByRole("link", { name: "Ads", exact: true }).click();
  }
  // A client visit: wait for its URL, not a load event.
  await page.waitForURL(/\/ads$/, { waitUntil: "commit", timeout: 30_000 });
}

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("new organization finds Ads' empty tabs after creating a project", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);
      await openAds(page);

      await page.getByRole("heading", { name: "Pick a project" }).waitFor();
      await page.getByRole("button", { name: "Create project" }).click();
      await page
        .getByRole("textbox", { name: "Project name" })
        .fill("Coffee Ads");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("textbox", { name: "Briefing" }).fill("Beans.");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("button", { name: "Create project" }).click();

      await page
        .getByRole("heading", {
          name: "Connect an ad account to see campaigns",
        })
        .waitFor();
      await page.getByRole("button", { name: "Go to accounts" }).click();
      await page
        .getByRole("heading", { name: "No ad accounts connected yet" })
        .waitFor();
      assert.ok(
        await page
          .getByRole("button", { name: "Connect Google Ads" })
          .isEnabled(),
      );
      assert.ok(
        await page
          .getByRole("button", { name: "Connect Meta Ads" })
          .isDisabled(),
      );

      await page.getByRole("tab", { name: "Market" }).click();
      await page.getByRole("heading", { name: "Set up your market" }).waitFor();
      assert.ok(
        await page.getByRole("button", { name: "Save market" }).isVisible(),
      );

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

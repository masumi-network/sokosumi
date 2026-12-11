import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { joinByInviteLink, signUpWithOrganization } from "./sign-up.ts";

/**
 * Find a teammate in Search: an owner and a teammate (who joins by the
 * Organization's invite link, so no invite email is sent). The owner opens
 * Search, types part of the teammate's name, sees them under Teammates and
 * picks them: their Direct message opens.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function openSearch(page: Page, size: string) {
  if (size === "phone") {
    await page.getByTestId("header-mobile-search-trigger").tap();
  } else {
    const showSidebar = page.getByRole("button", { name: "Show sidebar" });
    if (await showSidebar.isVisible()) await showSidebar.click();
    await page.getByRole("button", { name: "Search", exact: true }).click();
  }
  const dialog = page.getByRole("dialog", { name: "Search" });
  await dialog.getByRole("combobox").waitFor();
  return dialog;
}

for (const { name: size, isMobile, ...viewport } of PROJECTS) {
  describe(size, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("a teammate found in Search opens their Direct message", async () => {
      const contextOptions = { viewport, isMobile, hasTouch: isMobile };
      const owner = await (await browser.newContext(contextOptions)).newPage();
      const teammate = await (
        await browser.newContext(contextOptions)
      ).newPage();
      owner.setDefaultTimeout(60_000);
      const errors: string[] = [];
      owner.on("pageerror", (e) => errors.push(e.message));

      const inviteLink = await signUpWithOrganization(owner, BASE_URL, {
        inviteLink: true,
      });
      await joinByInviteLink(teammate, inviteLink);

      await owner.goto(`${BASE_URL}/tasks`);
      const dialog = await openSearch(owner, size);
      await owner.keyboard.type("jon");
      await dialog.getByText("Teammates", { exact: true }).waitFor();
      const option = dialog.getByRole("option", { name: /Jonas Weber/ });
      // A placeholder address (`…@example.invalid`) is never shown.
      assert.doesNotMatch(await option.innerText(), /\.invalid/);
      await owner.screenshot({
        path: `${RESULTS_DIR}search-teammates-${size}-group.png`,
      });

      if (isMobile) await option.tap();
      else await option.click();
      await owner.waitForURL(/\/chat\/rooms\/[^/]+$/);
      await owner.getByText("Jonas Weber").first().waitFor();
      await owner.screenshot({
        path: `${RESULTS_DIR}search-teammates-${size}-direct.png`,
      });

      const overflow = await owner.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
      assert.deepEqual(errors, []);
    });
  });
}

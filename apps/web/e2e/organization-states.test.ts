import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new owner removes the DESIGN.md that setup generated, then goes Back to
 * the editor: it says there is no DESIGN.md yet (not that a fetch failed) and
 * leads to Profile, where Generate waits. Account › Delete account names the
 * organization page it links to: Organization settings. Free only: setup's
 * brand generation and removing that file; the account is never deleted.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}organization-states-${size}-${step}.png`,
  });
}

async function assertNoOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page is ${overflow}px wider than the screen`);
}

/** Opens a DESIGN.md `…` menu item; a page refresh can close the menu. */
async function chooseDesignMdAction(page: Page, item: string) {
  for (let attempt = 1; ; attempt++) {
    await page
      .getByRole("button", { name: "Open DESIGN.md actions" })
      .filter({ visible: true })
      .first()
      .click();
    try {
      await page
        .getByRole("menuitem", { name: item })
        .click({ timeout: 5_000 });
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      await page.keyboard.press("Escape");
    }
  }
}

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("Back to a removed DESIGN.md says there is none yet; delete-account links to Organization settings", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);
      await page.goto(`${BASE_URL}/company/profile`);

      // Setup generates the DESIGN.md in the background.
      // Profile renders the DESIGN.md row twice (one hidden per layout).
      const attached = page
        .getByText("DESIGN.md attached to this profile")
        .filter({ visible: true })
        .first();
      for (let attempt = 1; !(await attached.isVisible()); attempt++) {
        assert.ok(attempt <= 36, "DESIGN.md was not generated in 3 minutes");
        await page.waitForTimeout(5_000);
        await page.reload();
      }

      await chooseDesignMdAction(page, "Edit");
      await page.waitForURL(/\/organizations\/[^/]+\/design-md\/edit$/);
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.waitForURL(/\/company\/profile$/);

      await chooseDesignMdAction(page, "Remove");
      await page.getByRole("button", { name: "Remove DESIGN.md" }).click();
      await page
        .getByRole("button", { name: "Generate" })
        .filter({ visible: true })
        .first()
        .waitFor();

      await page.goBack();
      await page.waitForURL(/\/organizations\/[^/]+\/design-md\/edit$/);
      await page
        .getByRole("heading", { level: 1, name: "No DESIGN.md yet" })
        .waitFor();
      assert.equal(
        await page.getByText("The file could not be fetched").count(),
        0,
      );
      await assertNoOverflow(page);
      await shot(page, name, "no-design-md");

      await page.getByRole("link", { name: "Back to profile" }).click();
      await page.waitForURL(/\/company\/profile$/);
      await page
        .getByRole("button", { name: "Generate" })
        .filter({ visible: true })
        .first()
        .waitFor();

      await page.goto(`${BASE_URL}/account`);
      await page.getByRole("button", { name: "Delete account" }).click();
      const settings = page.getByRole("link", {
        name: "Organization settings",
      });
      assert.match(
        (await settings.getAttribute("href")) ?? "",
        /^\/organizations\/[^/]+$/,
      );
      await settings.click();
      await page.getByText("Delete organization").first().waitFor();
      await assertNoOverflow(page);
      await shot(page, name, "organization-settings");

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}

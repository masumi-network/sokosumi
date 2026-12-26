import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new founder adds a round on Company > Fundraising: the round dialog
 * prices it at its target while they type, the saved round shows post-money
 * and the share sold, and the Company overview card repeats it.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const PRICED = "If priced at target: $6M post · 16.7% sold";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

/** Company > `link` through the sidebar, opened first where it is hidden. */
async function openCompany(page: Page, link: string) {
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  if (await showSidebar.isVisible()) await showSidebar.click();
  const companyLink = page.getByRole("link", { name: link, exact: true });
  const company = page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Company" });
  // A second click on the pressed Company button closes its group.
  if (
    !(await companyLink.isVisible()) &&
    (await company.getAttribute("aria-pressed")) !== "true"
  ) {
    await company.click();
  }
  await companyLink.click();
}

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("a new founder sees what a round costs", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
        locale: "en-US",
      });
      const page = await context.newPage();
      try {
        await signUpWithOrganization(page, BASE_URL);
        await openCompany(page, "Fundraising");
        await page.getByRole("heading", { name: "Fundraising" }).waitFor();

        await page.getByRole("button", { name: "Add round" }).click();
        const dialog = page.getByRole("dialog", { name: "Add round" });
        await dialog.getByLabel("Name", { exact: true }).fill("Seed");
        await dialog.getByText("Add a target and a pre-money to see").waitFor();
        await dialog.getByLabel("Target (USD)").fill("$1,000,000");
        await dialog.getByLabel("Pre-money (USD)").fill("5,000,000");
        await dialog
          .getByText(/worth \$6,000,000 after the round .* own 16\.7%/)
          .waitFor();
        await dialog.getByRole("button", { name: "Save" }).click();
        await dialog.waitFor({ state: "hidden" });

        await page.getByText(PRICED).waitFor();
        await openCompany(page, "Overview");
        await page.getByText(PRICED).waitFor();
        assert.ok(await page.getByText(PRICED).isVisible());
      } catch (error) {
        await page.screenshot({
          path: `${RESULTS_DIR}company-round-dilution-${name}.png`,
        });
        throw error;
      } finally {
        await context.close();
      }
    });
  });
}

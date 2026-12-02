import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new owner creates a Project, makes its client progress link from the
 * Project menu, opens it signed out in a separate browser context (Project
 * name, nothing to show yet, never indexed), stops sharing, and the same link
 * answers 404. Free only: a Project and a share link.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const PROJECT = "E2E client progress";

const SIZES = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function assertNoOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page is ${overflow}px wider than the screen`);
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
    test("a Project's client link shows progress signed out and stops", async () => {
      const options = { viewport, isMobile, hasTouch: isMobile };
      const context = await browser.newContext(options);
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);
      await page.goto(`${BASE_URL}/projects`);
      await page
        .getByRole("button", { name: /^(New project|Create project)$/ })
        .filter({ visible: true })
        .first()
        .click();
      const wizard = page.getByRole("dialog", { name: "New project" });
      await wizard.getByLabel("Project name").fill(PROJECT);
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Create project" }).click();
      await page.getByRole("heading", { level: 1, name: PROJECT }).waitFor();

      const openShare = async () => {
        await page.getByRole("button", { name: "More actions" }).click();
        await page.getByRole("menuitem", { name: "Share with client" }).click();
        return page.getByRole("dialog", {
          name: "Share progress with a client",
        });
      };
      const dialog = await openShare();
      // The client's view is explained before any link exists.
      await dialog
        .getByText("They never see briefs, results, files", { exact: false })
        .waitFor();
      await dialog.getByRole("button", { name: "Create link" }).click();
      const linkField = dialog.getByRole("textbox", { name: "Client link" });
      await linkField.waitFor();
      const link = await linkField.inputValue();
      assert.match(link, /\/share\/[0-9a-f-]{36}$/);
      await assertNoOverflow(page);
      await page.screenshot({
        path: `${RESULTS_DIR}project-client-link-${size}-dialog.png`,
      });

      const client = await browser.newContext(options);
      const clientPage = await client.newPage();
      await clientPage.goto(link);
      await clientPage
        .getByRole("heading", { level: 1, name: PROJECT })
        .waitFor();
      await clientPage.getByText("No tasks to show yet.").waitFor();
      assert.equal(
        await clientPage.locator('meta[name="robots"]').getAttribute("content"),
        "noindex, nofollow",
      );
      assert.equal(await clientPage.title(), "Sokosumi - Project progress");
      await assertNoOverflow(clientPage);
      await clientPage.screenshot({
        path: `${RESULTS_DIR}project-client-link-${size}-client.png`,
      });

      await dialog.getByRole("button", { name: "Stop sharing" }).click();
      await page
        .getByText("Sharing stopped. The link no longer works.")
        .waitFor();
      // The route streams, so Next answers 200 and renders the not-found page.
      await clientPage.reload();
      await clientPage
        .getByText("The page you're looking for doesn't exist")
        .waitFor();
      assert.equal(
        await clientPage.getByRole("heading", { name: PROJECT }).count(),
        0,
        "a stopped link still shows the Project",
      );

      assert.deepEqual(errors, []);
      await client.close();
      await context.close();
    });
  });
}

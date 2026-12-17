import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp, waitForSetup } from "./sign-up.ts";

// A new user's table, then the same page after switching to their second
// workspace: the
// archive dialog names its action, and a table that is not in the active
// workspace says so at once with a way back, instead of "Loading…" for a
// minute and a Retry that cannot work. Each size signs up its own
// disposable mail.tm inbox. Free actions only.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const ORGANIZATION = "Ada Test Studio";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}drive-table-${size}-${step}.png`,
  });
}

/** The workspace switcher this width shows: the rail icon or the sidebar row. */
async function workspaceTrigger(page: Page) {
  const show = page.getByRole("button", { name: "Show sidebar" });
  const rail = page.getByRole("button", { name: "Switch organisation" });
  if (!(await rail.isVisible()) && (await show.isVisible())) await show.click();
  return page
    .getByTestId("workspace-switcher-chrome")
    .filter({ visible: true })
    .getByRole("button")
    .first();
}

/**
 * Picks a workspace, then waits until the switch has landed: the menu lists
 * "Invite members" only while an organization is active. Fails if it never
 * lands, so later steps never run in the wrong workspace.
 */
async function switchWorkspace(
  page: Page,
  to: string,
  toOrganization: boolean,
) {
  await (await workspaceTrigger(page)).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${to}\\b`) }).click();
  await page.getByRole("menu").waitFor({ state: "hidden" });
  for (let attempt = 0; attempt < 20; attempt++) {
    const trigger = await workspaceTrigger(page);
    if (await trigger.isEnabled()) {
      await trigger.click();
      const menu = page.getByRole("menu");
      await menu.waitFor();
      const organizationActive = await menu
        .getByRole("menuitem", { name: "Invite members" })
        .isVisible();
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      if (organizationActive === toOrganization) break;
    }
    assert.ok(attempt < 19, `workspace switch to ${to} never landed`);
    await page.waitForTimeout(1_000);
  }
  // On a phone the sidebar is a sheet over the page; close it.
  const sheet = page.getByRole("dialog");
  if (await sheet.isVisible()) {
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
  }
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
    test("a table from another workspace says so at once and leads back to Files", async () => {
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
      await waitForSetup(page, BASE_URL);

      // A second workspace, free, so the table can belong to the other one.
      await page.goto(`${BASE_URL}/tables`);
      await page.getByRole("tab", { name: "Tables", selected: true }).waitFor();
      await (await workspaceTrigger(page)).click();
      await page.getByRole("menuitem", { name: "Create workspace" }).click();
      const setup = page.getByRole("dialog", { name: "Create organization" });
      await setup.getByRole("textbox", { name: "Name" }).fill(ORGANIZATION);
      await setup
        .getByRole("textbox", { name: "Website" })
        .fill("https://example.com");
      await setup.getByRole("button", { name: "Continue" }).click();
      await setup.getByRole("button", { name: "Skip for now" }).click();
      await setup.getByRole("button", { name: "Finish setup" }).click();
      await setup.getByRole("button", { name: "Go to workspace" }).click();
      await setup.waitFor({ state: "hidden" });
      await switchWorkspace(page, "Personal", false);

      await page.goto(`${BASE_URL}/tables`);
      await page.getByRole("tab", { name: "Tables", selected: true }).waitFor();
      await page.getByRole("button", { name: "New table" }).click();
      const create = page.getByRole("dialog", { name: "New table" });
      await create.getByRole("textbox", { name: "Title" }).fill("E2E prices");
      await create.getByRole("button", { name: "Create table" }).click();
      await page.waitForURL(/\/tables\//);
      await page.getByRole("heading", { name: "E2E prices" }).waitFor();

      // Archiving is confirmed with its own name, not "Save".
      await page.getByRole("button", { name: "Table options" }).click();
      await page.getByRole("menuitem", { name: "Archive table" }).click();
      const archive = page.getByRole("dialog", { name: "Archive table" });
      await archive.getByRole("button", { name: "Archive table" }).waitFor();
      assert.equal(
        await archive.getByRole("button", { name: "Save" }).count(),
        0,
      );
      await shot(page, size, "1-archive-dialog");
      await page.keyboard.press("Escape");
      await archive.waitFor({ state: "hidden" });

      await switchWorkspace(page, ORGANIZATION, true);
      const startedAt = Date.now();
      await page
        .getByRole("heading", { name: "Can't open this table" })
        .waitFor({ timeout: 20_000 });
      assert.ok(
        Date.now() - startedAt < 20_000,
        "the missing table is reported without a minute of Loading",
      );
      // Asking again cannot bring it back, so there is no Retry.
      assert.equal(
        await page.getByRole("button", { name: "Retry" }).count(),
        0,
      );
      const back = page.getByRole("main").getByRole("link", {
        name: "Back to Files",
      });
      const box = await back.boundingBox();
      assert.ok(box && box.height >= 24, "Back to Files is a full tap target");
      assert.ok(
        box && box.x >= 0 && box.x + box.width <= viewport.width,
        "Back to Files is inside the viewport",
      );
      await shot(page, size, "2-unavailable");

      await back.click();
      await page.waitForURL(/\/tables/);
      await page.getByRole("tab", { name: "Tables", selected: true }).waitFor();

      await context.close();
      assert.deepEqual(errors, []);
    });
  });
}

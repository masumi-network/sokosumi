import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A brand-new organization's Soko Bots: the team section says nobody else is
 * here and links to the invites; a new shared bot's switched-off schedules
 * read "Off"; an archived shared bot folds under a closed "Archived" row
 * and offers a translated Reactivate.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function openSokoBots(page: Page, name: string) {
  if (name === "phone") {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Chats" })
      .click();
  }
  // The tablet layout keeps the sidebar behind a toggle.
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  if (name === "tablet" && (await showSidebar.isVisible())) {
    await showSidebar.click();
  }
  // The Soko Bot row opens your bot; its Agents tab leads to the team's page.
  await page
    .getByRole("link", { name: "Soko Bot", exact: true })
    .first()
    .click();
  await page.getByRole("link", { name: "Agents", exact: true }).first().click();
  await page.waitForURL(`${BASE_URL}/agents`);
}

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("new organization sees helpful empty states on Soko Bots", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);
      await openSokoBots(page, name);

      const invite = page.getByRole("link", { name: "Invite your team" });
      await invite.waitFor();
      assert.equal(
        await invite.getAttribute("href"),
        "/company/team#invite-links",
      );

      await page.getByRole("button", { name: "New Soko Bot" }).click();
      await page.getByRole("textbox", { name: "Name" }).fill("Studio Desk");
      await page.getByRole("button", { name: "Create" }).click();
      await page.waitForURL(/\/soko-bots\/[^/]+$/);
      await page.getByRole("heading", { name: "Schedules" }).waitFor();
      const nextDisabled = await page.getByText("Next disabled").count();
      const off = await page.getByText("Off", { exact: true }).count();

      await page.getByRole("switch", { name: "Advanced" }).click();
      await page.getByRole("button", { name: "Archive" }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Archive" })
        .click();
      await page.waitForURL(`${BASE_URL}/soko-bots`);
      const main = page.getByRole("main");
      await main.getByText("0 active · 1 archived").waitFor();
      const noneActive = await main
        .getByText("No shared bot is active right now.")
        .count();
      // The archived card waits behind a closed disclosure.
      const archivedRow = main.getByRole("button", { name: /^Archived/ });
      const expandedBefore = await archivedRow.getAttribute("aria-expanded");
      // The sidebar lists the bot's room by the same name; open its card.
      const card = main.getByRole("link", { name: /^Studio Desk/ }).first();
      const cardHiddenBefore = !(await card.isVisible());
      await archivedRow.click();
      await card.click();
      await page
        .getByRole("heading", { name: "Studio Desk is archived" })
        .waitFor();
      const reactivate = page.getByRole("button", { name: "Reactivate" });
      await reactivate.waitFor();
      const rawKeys = await page.getByText("App.SokoBots").count();
      // Both archived actions stay inside the viewport, wrapping on a phone.
      const offScreen: string[] = [];
      for (const control of [
        reactivate,
        page.getByRole("link", { name: "Back to Soko Bots" }),
      ]) {
        const box = await control.boundingBox();
        if (!box || box.x < 0 || box.x + box.width > viewport.width) {
          offScreen.push((await control.textContent()) ?? "?");
        }
      }
      await page.screenshot({
        path: `${RESULTS_DIR}${name}-soko-bots-archived.png`,
      });
      await reactivate.click();
      await page.getByText("Soko Bot reactivated.").waitFor();
      await context.close();

      assert.equal(nextDisabled, 0, '"Next disabled" on a schedule');
      assert.equal(noneActive, 1, "no-active note with only archived bots");
      assert.equal(expandedBefore, "false", "Archived row starts closed");
      assert.ok(cardHiddenBefore, "archived card hidden until opened");
      assert.ok(off > 0, '"Off" on the switched-off schedules');
      assert.equal(rawKeys, 0, "untranslated App.SokoBots key on the page");
      assert.deepEqual(offScreen, [], "archived actions outside the viewport");
      assert.deepEqual(errors, []);
    });
  });
}

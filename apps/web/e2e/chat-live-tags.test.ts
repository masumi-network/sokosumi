import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new user creates a channel and posts a decision. Its Decision tag shows on
 * the message while the room stays open, with no reload: Core tags it within
 * seconds and sends the tagged message on the room's live channel.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const DECISION = "Decided: we print the spring catalog on recycled stock.";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("a decision gets its tag without a reload", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);
      if (name === "phone") {
        await page
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("link", { name: "Chats" })
          .click();
      }
      if (name === "tablet") {
        await page.getByRole("button", { name: "Show sidebar" }).click();
      }
      // The chat list redraws once rooms load; a tap before that can be lost.
      await page.getByText("No direct messages yet.").waitFor();
      await page.getByRole("button", { name: "Create channel" }).click();
      await page
        .getByRole("textbox", { name: "Name" })
        .pressSequentially("Spring catalog", { delay: 30 });
      await page.getByRole("button", { name: "Next" }).click();
      await page.getByRole("button", { name: "Create" }).click();
      await page.waitForURL(/\/chat\/rooms\//);
      await page.getByText("No messages yet").waitFor();

      await page
        .getByRole("textbox", { name: /^Message / })
        .pressSequentially(DECISION, { delay: 10 });
      await page.getByRole("button", { name: "Send message" }).click();
      const message = page.locator("article", { hasText: DECISION });
      await message.waitFor();

      // Core waits about 4 s for the room to go quiet, then tags; the room's
      // background refresh comes only after a minute.
      const tagged = await message
        .getByText("Decision", { exact: true })
        .first()
        .waitFor({ timeout: 30_000 })
        .then(() => true)
        .catch(() => false);
      await page.screenshot({ path: `${RESULTS_DIR}${name}-live-tags.png` });
      await context.close();

      assert.deepEqual({ tagged, errors }, { tagged: true, errors: [] });
    }, 240_000);
  });
}

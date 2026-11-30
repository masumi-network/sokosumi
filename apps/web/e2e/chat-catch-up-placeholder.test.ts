import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { after, before, describe, test } from "node:test";

import { type Browser, chromium } from "playwright";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new user opens Catch up before any room exists. From the click until the
 * first-visit message, the overview shows one placeholder shape only: the
 * route's loading shell and the overview's own wait are the same card, and the
 * first-steps read no longer swaps in a second one after the summary.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    before(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    after(() => browser.close());

    test("Catch up shows one placeholder shape until the first-visit message", async () => {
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
      const showSidebar = page.getByRole("button", { name: "Show sidebar" });
      if (name === "tablet") await showSidebar.click();
      // The chat list redraws once rooms load; a tap before that can be lost.
      await page.getByText("No direct messages yet.").waitFor();

      // Every busy placeholder in the page column, once per frame, by shape.
      await page.evaluate(() => {
        const seen = new Set<string>();
        (window as unknown as { placeholders: Set<string> }).placeholders =
          seen;
        const tick = () => {
          const main = document.querySelector("main");
          for (const busy of main?.querySelectorAll("[aria-busy]") ?? []) {
            seen.add(
              busy.closest("[data-testid]")?.getAttribute("data-testid") ??
                "unnamed",
            );
          }
          if (main?.querySelector("[data-testid=chat-unread-view-loading]")) {
            seen.add("chat-unread-view-loading");
          }
          requestAnimationFrame(tick);
        };
        tick();
      });
      await page.getByRole("link", { name: "Catch up" }).click();
      await page.getByText("Nothing to catch up on yet").waitFor();
      const placeholders = await page.evaluate(() => [
        ...(window as unknown as { placeholders: Set<string> }).placeholders,
      ]);
      await page.screenshot({ path: `${RESULTS_DIR}${name}-catch-up.png` });
      await context.close();

      // Seen at all depends on timing; any other shape is the swap.
      assert.deepEqual(
        placeholders.filter((shape) => shape !== "catch-up-placeholder"),
        [],
      );
      assert.deepEqual(errors, []);
    });
  });
}

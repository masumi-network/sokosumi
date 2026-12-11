import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { openHome, signUpWithSokoBot } from "./sign-up-with-soko-bot.ts";

// A new keyboard user skips the app chrome into Agents, opens New task from a
// coworker's profile, closes it with Escape and is back on the button that
// opened it (focus once fell to <body>). Nothing is created or spent.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

async function focusedName(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    return el ? `${el.tagName}:${(el.textContent ?? "").trim()}` : "";
  });
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("a keyboard user skips to Agents and gets focus back from New task", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile: size !== "desktop",
        hasTouch: size !== "desktop",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const shot = (step: string) =>
        page.screenshot({
          path: `${RESULTS_DIR}agents-keyboard-${size}-${step}.png`,
        });

      await signUpWithSokoBot(page, BASE_URL, {
        bot: "Scout",
        lastName: "Keyboard",
      });
      if (size === "phone") {
        await openHome(page, true);
        await page.getByRole("button", { name: "Show sidebar" }).click();
        const drawer = page.getByRole("dialog", { name: "Sidebar" });
        await drawer
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("button", { name: "Agents" })
          .click();
        await drawer.getByRole("link", { name: "Agents", exact: true }).click();
      } else {
        const showSidebar = page.getByRole("button", { name: "Show sidebar" });
        if (await showSidebar.isVisible()) await showSidebar.click();
        await page.getByRole("link", { name: "All Soko Bots" }).click();
      }
      await page.waitForURL(/\/agents(\?|$)/);
      await page.getByRole("heading", { level: 1, name: "Agents" }).waitFor();

      // The first Tab stop skips the workspace, rail, sidebar and header.
      // A fresh page: the first Tab lands on the skip link.
      await page.reload();
      await page.getByRole("heading", { level: 1, name: "Agents" }).waitFor();
      const focusBefore = await focusedName(page);
      await page.keyboard.press("Tab");
      assert.equal(
        await focusedName(page),
        "A:Skip to main content",
        `focus before Tab: ${focusBefore}`,
      );
      const skipLink = page.getByRole("link", { name: "Skip to main content" });
      const box = await skipLink.boundingBox();
      assert.ok(box && box.width > 24, "the skip link shows when focused");
      // Nothing (the phone's fixed top bar once did) covers it.
      assert.ok(
        await skipLink.evaluate((link) => {
          const r = link.getBoundingClientRect();
          const top = document.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
          );
          return top === link || link.contains(top);
        }),
        "the focused skip link is on top",
      );
      await shot("0-skip-link");
      await page.keyboard.press("Enter");
      assert.equal(
        await page.evaluate(() => document.activeElement?.id),
        "app-main",
      );
      assert.equal(new URL(page.url()).hash, "", "no hash entry is pushed");
      // The next Tab continues inside main, not back in the chrome.
      await page.keyboard.press("Tab");
      assert.ok(
        await page.evaluate(
          () => document.activeElement?.closest("main#app-main") != null,
        ),
        `Tab after the skip lands in main, not on ${await focusedName(page)}`,
      );

      await page
        .getByRole("main")
        .getByRole("link", { name: "Hannah", exact: true })
        .click();
      const giveTask = page.getByRole("button", {
        name: "Give a task",
        exact: true,
      });
      await giveTask.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.waitForFunction(
        () => document.activeElement !== document.body,
      );
      assert.equal(await focusedName(page), "BUTTON:Give a task");
      await shot("1-focus-back");
      await context.close();
    });
  });
}

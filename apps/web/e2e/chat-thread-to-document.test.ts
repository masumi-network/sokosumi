import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * Save a thread as a document: a new user starts a channel, asks a question,
 * answers it twice in the thread, and picks Save as document in the thread's
 * header. The document opens named after the question, with a link back to
 * the thread and both replies in the order they were written.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

const QUESTION = "Who does what for the Friday launch?";
const REPLIES = ["I draft the announcement post.", "I check the pricing page."];

async function replyInThread(page: Page, text: string, count: number) {
  await page.getByRole("textbox", { name: "Reply in thread" }).fill(text);
  // Enter adds a line on touch screens; the thread's own Send works on all.
  await page
    .getByRole("complementary")
    .filter({ has: page.getByRole("heading", { name: "Thread" }) })
    .getByRole("button", { name: "Send message" })
    .click();
  await page
    .getByText(count === 1 ? "1 reply" : `${count} replies`)
    .first()
    .waitFor({ state: "attached" });
}

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("Save as document writes the whole thread to a document", async () => {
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
      await page.getByText("No direct messages yet.").waitFor();
      await page.getByRole("button", { name: "Create channel" }).click();
      await page
        .getByRole("textbox", { name: "Name" })
        .pressSequentially("Launch Plans", { delay: 30 });
      await page.getByRole("button", { name: "Next" }).click();
      await page.getByRole("button", { name: "Create" }).click();
      await page.waitForURL(/\/chat\/rooms\//);

      await page
        .getByRole("textbox", { name: "Message #Launch Plans" })
        .fill(QUESTION);
      await page.getByRole("button", { name: "Send message" }).click();
      const actions = page
        .getByRole("article")
        .filter({ hasText: QUESTION })
        .getByRole("button", { name: "Message actions" });
      await actions.waitFor({ state: "attached" });
      await actions.focus();
      await page.keyboard.press("Enter");
      await page
        .getByRole("dialog", { name: "Message actions" })
        .getByRole("button", { name: "Open thread" })
        .click();

      await replyInThread(page, REPLIES[0], 1);
      await replyInThread(page, REPLIES[1], 2);

      await page.getByRole("button", { name: "Save as document" }).click();
      await page.waitForURL(/\/documents\/[^/]+$/, { timeout: 30_000 });
      const editor = page.getByRole("textbox", {
        name: "Document",
        exact: true,
      });
      await editor.getByText(REPLIES[1]).waitFor();
      const text = await editor.innerText();
      await page.screenshot({
        path: `${RESULTS_DIR}${name}-chat-thread-to-document.png`,
      });
      await context.close();

      assert.match(text, /Open the thread in chat/);
      assert.match(page.url(), /\/documents\//);
      const first = text.indexOf(REPLIES[0]);
      const second = text.indexOf(REPLIES[1]);
      assert.ok(first > 0 && second > first, "both replies, in order");
      assert.deepEqual(errors, []);
    });
  });
}

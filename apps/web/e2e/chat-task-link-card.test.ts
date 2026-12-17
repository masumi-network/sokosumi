import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp } from "./sign-up.ts";

// A new user sends a Draft Task to their own notes chat with Send to chat, and
// the message shows the Task's card (status, due date) under its link. Then a
// pasted link to a Task nobody can open stays a plain link with no card. Each
// size signs up its own disposable mail.tm inbox; everything it does is free.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const TASK_NAME = "Plan the December launch post";
const NO_SUCH_TASK = "01a226b2-0000-7000-8000-000000000001";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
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
    test("a Task sent to chat shows its card; an unreadable link does not", async () => {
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
      await page.waitForURL(/\/chat/);

      // A notes chat to send to: a new user has no chats yet.
      const showSidebar = page.getByRole("button", { name: "Show sidebar" });
      if (size === "phone") {
        await page
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("link", { name: "Chats" })
          .click();
      }
      if (size === "tablet") await showSidebar.click();
      await page.getByRole("button", { name: "Start a message" }).click();
      const newDirect = page.getByRole("dialog", {
        name: "New direct message",
      });
      await newDirect
        .getByRole("textbox", { name: "Search people or AI coworkers" })
        .fill("E2E");
      await newDirect.getByRole("button", { name: /Message yourself/ }).click();
      await newDirect.getByRole("button", { name: "Create" }).click();
      await page.waitForURL(/\/chat\/rooms\//);

      // A Draft for no one: nothing runs and nothing is charged.
      await page.goto(`${BASE_URL}/tasks`);
      await page.getByRole("heading", { name: "Backlog" }).waitFor();
      const fab = page.getByRole("button", { name: "Create task" });
      if (await fab.isVisible()) await fab.click();
      else {
        if (await showSidebar.isVisible()) await showSidebar.click();
        await page.getByRole("button", { name: "New task" }).click();
      }
      const newTask = page.getByRole("dialog", { name: "New task" });
      await newTask.getByRole("textbox", { name: "Task name" }).fill(TASK_NAME);
      await newTask.getByRole("combobox", { name: /^Status/ }).click();
      await page.keyboard.type("Draft");
      await page.keyboard.press("Enter");
      await newTask.getByRole("combobox", { name: "Status: Draft" }).waitFor();
      await newTask.getByRole("button", { name: "Create task" }).click();
      await newTask
        .getByRole("button", { name: "Bring me to the task" })
        .click({ timeout: 120_000 });
      await page.getByRole("heading", { level: 1, name: TASK_NAME }).waitFor();

      await page.getByRole("button", { name: "Actions" }).click();
      await page.getByRole("menuitem", { name: "Send to chat" }).click();
      const send = page.getByRole("dialog", { name: "Send task to chat" });
      await send.getByRole("combobox", { name: "Send to" }).click();
      await page.getByRole("option", { name: /\(you\)/ }).click();
      await page.getByRole("listbox").waitFor({ state: "hidden" });
      await send
        .getByRole("textbox", { name: "Message (optional)" })
        .fill("Pick this up Monday.");
      await send.getByRole("button", { name: "Send" }).click();
      await page.getByRole("button", { name: "Open chat" }).click();
      await page.waitForURL(/\/chat\/rooms\//);

      const card = page
        .getByTestId("room-message-task-links")
        .getByRole("heading", { level: 2, name: TASK_NAME });
      await card.waitFor();
      await noSidewaysScroll(page);
      await page.screenshot({
        path: `${RESULTS_DIR}chat-task-link-card-${size}.png`,
      });

      const composer = page.getByRole("textbox", {
        name: "Write a note to yourself",
      });
      await composer.fill(`${BASE_URL}/tasks/${NO_SUCH_TASK}`);
      // Its card read answers "no card"; wait for that answer, not a timer.
      const cardRead = page.waitForResponse((response) =>
        response.url().includes(`/api/tasks/${NO_SUCH_TASK}/card`),
      );
      // Touch keyboards take Enter as a new line: press Send, as a person would.
      await page.getByRole("button", { name: "Send message" }).click();
      const cardStatus = (await cardRead).status();
      const lastRow = page.getByRole("article").last();
      await lastRow
        .getByRole("link", { name: `${BASE_URL}/tasks/${NO_SUCH_TASK}` })
        .waitFor();
      const lastCards = await lastRow
        .getByTestId("room-message-task-links")
        .getByRole("heading")
        .count();
      await context.close();

      assert.equal(cardStatus, 200, "no card is an answer, not an error");
      assert.equal(lastCards, 0, "no card for a Task the reader cannot open");
      assert.deepEqual(errors, []);
    });
  });
}

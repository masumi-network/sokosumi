import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";

import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user sends a Draft Task to their own notes chat with Send to chat, and
// the message shows the Task's card (status, due date) under its link. Then a
// pasted link to a Task nobody can open stays a plain link with no card.
const TASK_NAME = "Plan the December launch post";
const NO_SUCH_TASK = "01a226b2-0000-7000-8000-000000000001";

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
}

test.use({ ...touchBelowDesktop, owner: { name: "E2E Tester" } });

test("a Task sent to chat shows its card; an unreadable link does not", async ({
  signedInPage: page,
  baseURL,
}, testInfo) => {
  test.setTimeout(180_000);
  const size = testInfo.project.name;
  page.setDefaultTimeout(30_000);
  const errors = collectPageErrors(page);
  await page.goto("/");
  await rejectNonEssentialCookies(page);
  await expect(page).toHaveURL(/\/chat/);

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
  await page.goto(`${baseURL}/tasks`);
  await page.getByRole("heading", { name: "Backlog" }).waitFor();
  const fab = page.getByRole("button", { name: "Create task" });
  if (await fab.isVisible()) await fab.click();
  else {
    const create = page.getByRole("button", { name: "New task" });
    // Wait for the header before branching: `isVisible()` does not.
    await showSidebar.or(create).filter({ visible: true }).first().waitFor();
    if (await showSidebar.isVisible()) await showSidebar.click();
    await create.click();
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

  const composer = page.getByRole("textbox", {
    name: "Write a note to yourself",
  });
  // Only a sokosumi.com link becomes a card, so a localhost link would pass
  // without asking. The card read itself stays on this stack.
  const unreadable = `https://app.sokosumi.com/tasks/${NO_SUCH_TASK}`;
  await composer.fill(unreadable);
  // Its card read answers "no card"; wait for that answer, not a timer.
  const cardRead = page.waitForResponse((response) =>
    response.url().includes(`/api/tasks/${NO_SUCH_TASK}/card`),
  );
  // Touch keyboards take Enter as a new line: press Send, as a person would.
  await page.getByRole("button", { name: "Send message" }).click();
  const cardResponse = await cardRead;
  const cardStatus = cardResponse.status();
  const cardBody: unknown = await cardResponse.json();
  const lastRow = page.getByRole("article").last();
  await lastRow.getByRole("link", { name: unreadable }).waitFor();
  const lastCards = await lastRow
    .getByTestId("room-message-task-links")
    .getByRole("heading")
    .count();

  assert.equal(cardStatus, 200, "no card is an answer, not an error");
  assert.equal(cardBody, null, "the answer names no Task");
  assert.equal(lastCards, 0, "no card for a Task the reader cannot open");
  assert.deepEqual(errors, []);
});

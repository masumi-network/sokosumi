import { expect } from "@playwright/test";

import { showChatList } from "./chat-list.ts";
import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A brand-new user's first chat: create an Organization, start an External
 * channel from the first Catch up and post in it. Then the chat list must not
 * claim "No channels yet." beside that channel.
 */
test.use({
  ...touchBelowDesktop,
  owner: { name: "Ada Tester", organization: true },
});

test("new user starts an External channel from Catch up and posts in it", async ({
  signedInPage: page,
}, testInfo) => {
  const name = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto(name === "phone" ? "/chat/rooms" : "/");
  await rejectNonEssentialCookies(page);
  // The tablet layout keeps the sidebar behind a toggle.
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  const noDirectMessages = page.getByText("No direct messages yet.");
  if (name === "tablet") {
    await showChatList(page, name);
  }
  // The chat list redraws once rooms load; a tap before that can be lost.
  await expect(noDirectMessages).toBeVisible();
  // A first Catch up says what it is for and starts the first channel.
  await page.getByRole("link", { name: "Catch up" }).first().click();
  await expect(page.getByText("Nothing to catch up on yet")).toBeVisible();
  await expect(page.getByText("You're caught up")).toBeHidden();
  // Nobody else is in this new organization, so there is no one to message.
  await expect(
    page.getByRole("button", { name: "Message a teammate" }),
  ).toBeHidden();
  await page.getByRole("button", { name: "Create a channel" }).click();
  // Typed, not filled: the name drives the link and an availability check.
  await page
    .getByRole("textbox", { name: "Name" })
    .pressSequentially("Launch Plans", { delay: 30 });
  await page.getByRole("radio", { name: "External" }).click();
  await page
    .getByRole("dialog", { name: "Create a channel" })
    .getByRole("button", { name: "Next", exact: true })
    .click();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/chat\/rooms\//);

  const composer = page.getByRole("textbox", {
    name: "Message #Launch Plans",
  });
  await composer.fill("Kickoff notes for the spring launch go here.");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(
    page.getByText("Kickoff notes for the spring launch go here.").last(),
  ).toBeVisible();

  if (name === "phone") {
    await page.getByRole("link", { name: "Back to chats" }).click();
    // Back to chats navigates to the mobile rooms list at /chat/rooms.
    await expect(page).toHaveURL(/\/chat\/rooms$/);
  }
  if (name === "tablet" && (await showSidebar.isVisible())) {
    await showSidebar.click();
  }
  await expect(
    page.getByRole("link", { name: "Launch Plans" }).first(),
  ).toBeVisible();
  await expect(page.getByText("No channels yet.")).toBeHidden();

  expect(errors).toEqual([]);
});

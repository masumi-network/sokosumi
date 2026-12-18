import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";

import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Reply privately: an owner and a teammate share a channel. The teammate asks
 * a question there. The owner already has a half-written draft in their
 * Direct with the teammate, then picks Reply privately on the question: the
 * Direct opens with the question quoted and the draft still in the composer.
 * Nothing is sent.
 */
const QUESTION = "Can someone check the pricing section before Friday?";
const DRAFT = "Quick question about the brief:";

/**
 * Shows the chat list: the Chats tab on a phone, the sidebar above. Not the
 * shared `showChatList` (chat-list.ts): a phone here goes to the list by URL.
 */
async function openChatListForReply(page: Page, name: string) {
  if (name === "phone") {
    await page.goto(`/chat/rooms`);
    return;
  }
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  if (await showSidebar.isVisible()) await showSidebar.click();
}

/** Opens a message's actions: the More menu on a pointer, the sheet on touch. */
async function replyPrivately(page: Page, name: string) {
  const row = page.getByRole("article").filter({ hasText: QUESTION });
  if (name === "desktop") {
    await row.hover();
    await row.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Reply privately" }).click();
    return;
  }
  // The sheet opens on a long press; its keyboard button does the same.
  await row.getByRole("button", { name: "Message actions" }).focus();
  await page.keyboard.press("Enter");
  await page
    .getByRole("dialog", { name: "Message actions" })
    .getByRole("button", { name: "Reply privately" })
    .click();
}

test.use({
  ...touchBelowDesktop,
  owner: { name: "Ada Tester", teammate: "Jonas Weber", organization: true },
});

test("Reply privately quotes the message and keeps the Direct draft", async ({
  signedInPage: owner,
  teammatePage: teammate,
}, testInfo) => {
  test.setTimeout(180_000);
  const name = testInfo.project.name;
  const errors = collectPageErrors(owner);
  await owner.goto("/");
  await rejectNonEssentialCookies(owner);
  await expect(owner).toHaveURL(/\/chat$/);
  await teammate.goto("/");
  await rejectNonEssentialCookies(teammate);

  // A channel with everyone, the teammate included.
  await openChatListForReply(owner, name);
  await owner.getByRole("button", { name: "Create channel" }).first().click();
  await owner
    .getByRole("textbox", { name: "Name" })
    .pressSequentially("Spring Launch", { delay: 30 });
  await owner.getByText("#spring-launch").first().waitFor();
  await owner
    .getByRole("dialog", { name: "Create a channel" })
    .getByRole("button", { name: "Next", exact: true })
    .click();
  await owner.getByRole("button", { name: "Create" }).click();
  await owner.waitForURL(/\/chat\/rooms\/[^/]+$/);
  const channelUrl = owner.url();

  // The teammate asks in the channel.
  await teammate.goto(channelUrl);
  await teammate
    .getByRole("textbox", { name: "Message #Spring Launch" })
    .pressSequentially(QUESTION);
  // On touch, Enter adds a line; the Send button sends.
  await teammate.getByRole("button", { name: "Send message" }).click();
  await teammate.getByRole("article").filter({ hasText: QUESTION }).waitFor();

  // The owner starts a Direct with the teammate and leaves a draft there.
  await openChatListForReply(owner, name);
  await owner
    .getByRole("button", { name: /^(Start a message|New direct message)$/ })
    .first()
    .click();
  await owner.getByRole("button", { name: /Jonas Weber/ }).click();
  await owner.getByRole("button", { name: "Create" }).click();
  const draftBox = owner.getByRole("textbox", {
    name: "Message Jonas Weber",
  });
  await draftBox.click();
  await draftBox.pressSequentially(DRAFT);
  // The composer stores a draft a moment after the last keystroke.
  await owner.waitForFunction(
    (draft) =>
      Object.keys(localStorage).some(
        (key) =>
          key.startsWith("sokosumi:compose-draft:v1:") &&
          localStorage.getItem(key)?.includes(draft),
      ),
    DRAFT,
  );
  const directUrl = owner.url();

  // Back in the channel, Reply privately on the question.
  await owner.goto(channelUrl);
  await owner.getByRole("article").filter({ hasText: QUESTION }).waitFor();
  await replyPrivately(owner, name);

  await owner.waitForURL(directUrl);
  const quote = owner.getByRole("status", { name: "Quoting Jonas Weber" });
  await quote.waitFor();
  const quoteText = await quote.innerText();
  const draftText = await draftBox.innerText();
  const sentMessages = await owner.getByRole("article").count();

  assert.match(quoteText, /pricing section before Friday/);
  assert.equal(draftText.trim(), DRAFT, "the Direct draft is kept");
  assert.equal(sentMessages, 0, "nothing was sent");
  assert.deepEqual(errors, []);
});

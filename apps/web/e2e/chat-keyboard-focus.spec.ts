import { expect, type Page } from "@playwright/test";

import { showChatList } from "./chat-list.ts";
import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A new keyboard user in a channel: the room name is the page's h1, tabbing
 * onto a message's screen-reader-only actions button marks its row, and
 * closing a thread puts focus back where it was opened from (the message's
 * actions button while the thread has no replies, its "1 reply" bar after),
 * with the bar's ring whole inside the message column. Escape closes the
 * thread from inside it and puts focus back on the same place, and closes
 * Threads straight after opening it, focus still on its button. A heading
 * written in a message keeps its look but stays out of the page's headings.
 * Message yourself is headed "Ada Tester (you)", without the avatar's
 * initials.
 */
test.use({
  ...touchBelowDesktop,
  owner: { name: "Ada Tester", organization: true },
});

/** What has focus, as a user and a screen reader would name it. */
function focused(page: Page) {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    const row = active?.closest("article");
    let clip = active?.parentElement ?? null;
    while (clip && getComputedStyle(clip).overflowX !== "clip") {
      clip = clip.parentElement;
    }
    const box = active?.getBoundingClientRect();
    const clipBox = clip?.getBoundingClientRect();
    return {
      name: active?.getAttribute("aria-label") ?? active?.textContent ?? "",
      focusVisible: active?.matches(":focus-visible") ?? false,
      rowText: row?.textContent ?? "",
      rowMarked: row ? getComputedStyle(row).boxShadow.includes("rgb") : false,
      // A 2px ring needs 2px of room inside the column's clip.
      ringInsideClip:
        box && clipBox
          ? box.left - 2 >= clipBox.left && box.right + 2 <= clipBox.right
          : null,
    };
  });
}

async function send(page: Page, text: string, shownAs = text) {
  await page.getByRole("textbox", { name: "Message #Launch Plans" }).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
  // Sent, not just drawn: an optimistic row has no actions button yet.
  await expect(
    page
      .getByRole("article")
      .filter({ hasText: shownAs })
      .getByRole("button", { name: "Message actions" }),
  ).toBeAttached();
}

/** From the composer, Shift+Tab onto the last message's actions button. */
async function tabToLastMessageActions(page: Page, name: string) {
  await page.getByRole("textbox", { name: "Message #Launch Plans" }).click();
  await page.keyboard.press("Shift+Tab");
  // Phone puts the compact "More composer options" button before the textbox.
  if (name === "phone") {
    await expect(
      page.getByRole("button", { name: "More composer options" }),
    ).toBeFocused();
    await page.keyboard.press("Shift+Tab");
  }
}

async function openThreadFromActions(page: Page) {
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Message actions" });
  await sheet.getByRole("button", { name: "Open thread" }).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Close thread" }),
  ).toBeVisible();
}

/** Close from inside the thread: its X with Enter, or Escape. */
async function closeThread(page: Page, key: "Enter" | "Escape" = "Enter") {
  await page.getByRole("button", { name: "Close thread" }).focus();
  await page.keyboard.press(key);
  await expect(page.getByRole("button", { name: "Close thread" })).toBeHidden();
}

test("room heading, visible row focus and focus kept when a thread closes", async ({
  signedInPage: page,
}, testInfo) => {
  const name = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/chat");
  await rejectNonEssentialCookies(page);
  await showChatList(page, name);
  // The chat list redraws once rooms load; a tap before that can be lost.
  await expect(page.getByText("No direct messages yet.")).toBeVisible();
  await page.getByRole("button", { name: "Create channel" }).click();
  await page
    .getByRole("textbox", { name: "Name" })
    .pressSequentially("Launch Plans", { delay: 30 });
  await page
    .getByRole("dialog", { name: "Create a channel" })
    .getByRole("button", { name: "Next", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Add people to Launch Plans" })
    .getByRole("button", { name: "Create" })
    .click();
  await expect(page).toHaveURL(/\/chat\/rooms\//);

  const roomHeading = page.getByRole("heading", {
    level: 1,
    name: "Launch Plans",
  });
  await expect(roomHeading).toBeVisible();

  await send(page, "Can someone draft the announcement post by Friday?");
  await send(page, "### Next steps", "Next steps");
  await expect(
    page.getByRole("article").filter({ hasText: "Next steps" }).locator("h3"),
    "message heading keeps its h3",
  ).toHaveText("Next steps");
  await expect(
    page.getByRole("heading", { name: "Next steps" }),
    "and stays out of the outline",
  ).toBeHidden();
  await send(page, "Checklist lives in the shared drive.");

  // A thread with no replies: focus goes back to the message's actions.
  const checklistActions = page
    .getByRole("article")
    .filter({ hasText: "Checklist lives in the shared drive." })
    .getByRole("button", { name: "Message actions" });
  await tabToLastMessageActions(page, name);
  await expect(checklistActions).toBeFocused();
  const onActions = await focused(page);
  expect(onActions.focusVisible).toBe(true);
  expect(onActions.rowMarked, "focused row shows a ring").toBe(true);

  await openThreadFromActions(page);
  await closeThread(page);
  await expect(checklistActions).toBeFocused();

  // Reply in the first message's thread, then close it.
  // Automatic tags can add stops between the rows, so walk back until
  // the first message's actions button has focus.
  const announcementRow = page
    .getByRole("article")
    .filter({ hasText: "announcement post by Friday" });
  await tabToLastMessageActions(page, name);
  for (let step = 0; step < 12; step++) {
    const now = await focused(page);
    if (
      now.name === "Message actions" &&
      /announcement post by Friday/.test(now.rowText)
    ) {
      break;
    }
    await page.keyboard.press("Shift+Tab");
  }
  await expect(
    announcementRow.getByRole("button", { name: "Message actions" }),
  ).toBeFocused();
  await openThreadFromActions(page);
  await page
    .getByRole("textbox", { name: "Reply in thread" })
    .fill("I can take it.");
  // Enter adds a line on touch screens; the thread's own Send works on all.
  await page
    .getByRole("complementary")
    .filter({ has: page.getByRole("heading", { name: "Thread" }) })
    .getByRole("button", { name: "Send message" })
    .click();
  // On a phone or tablet the thread covers the room, so the bar is in
  // the page but not on screen until the thread closes.
  const replyBar = announcementRow.getByRole("button", { name: "1 reply" });
  await expect(replyBar).toBeAttached();
  await closeThread(page, "Escape");
  await expect(replyBar).toBeFocused();
  await expect
    .poll(() => focused(page))
    .toMatchObject({
      focusVisible: true,
      ringInsideClip: true,
    });

  // Threads, opened with Enter from the header (its menu below md), then
  // Escape at once: focus never moved into the pane.
  const threadsOpener =
    name === "phone"
      ? page.getByRole("button", { name: /^More chat options/ })
      : page.getByRole("button", { name: /^Threads/ });
  await threadsOpener.focus();
  if (name === "phone") {
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Threads" }).focus();
  }
  await page.keyboard.press("Enter");
  const closeThreads = page.getByRole("button", { name: "Close threads" });
  await expect(closeThreads).toBeVisible();
  if (name === "phone") {
    // Let the More chat options menu finish closing so it does not consume Escape.
    await expect(page.getByRole("menu")).toBeHidden();
  }
  await page.keyboard.press("Escape");
  await expect(closeThreads).toBeHidden();
  await expect(threadsOpener).toBeFocused();
  await expect.poll(() => focused(page)).toMatchObject({ focusVisible: true });

  // Message yourself: its heading leaves the avatar's initials out.
  if (name === "phone") {
    await page.getByRole("link", { name: "Back to chats" }).click();
    // Back to chats navigates to the mobile rooms list at /chat/rooms.
    await expect(page).toHaveURL(/\/chat\/rooms$/);
  }
  await showChatList(page, name);
  // With no direct messages yet the sidebar renders "Start a message" instead of "New direct message".
  await page.getByRole("button", { name: "Start a message" }).click();
  await page.getByRole("button", { name: /Message yourself/ }).click();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Ada Tester (you)",
      exact: true,
    }),
  ).toBeVisible();

  expect(errors).toEqual([]);
});

import { expect } from "@playwright/test";

import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * The chat list keeps the first tap. A new user opens Create channel as soon
 * as the list takes taps, and the dialog must still be open once the list has
 * settled: the phone's Chats page once replaced its list when the archived
 * rooms arrived, which closed the dialog. Repeated, because that was a race.
 */
const ROUNDS = 3;

test.use({
  ...touchBelowDesktop,
  owner: { name: "Ada Tester", organization: true },
});

test("a dialog opened from the chat list stays open while the list loads", async ({
  signedInPage: page,
  baseURL,
}, testInfo) => {
  const name = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/chat");
  await rejectNonEssentialCookies(page);

  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  const dialog = page.getByRole("dialog", { name: "Create a channel" });
  const closed: number[] = [];

  for (let round = 1; round <= ROUNDS; round++) {
    if (name === "phone") {
      await nav.getByRole("link", { name: "Home" }).click();
      // On phone, /chat renders Home (the Chats tab opens /chat/rooms).
      await page.waitForURL(
        (url) => url.href === `${baseURL}/` || url.href === `${baseURL}/chat`,
      );
      await nav.getByRole("link", { name: "Chats" }).click();
    } else {
      await page.goto("/");
      // The tablet layout keeps the sidebar behind a toggle.
      if (name === "tablet") await showSidebar.click();
    }
    // Playwright clicks once the button takes taps, the earliest a person can.
    await page.getByRole("button", { name: "Create channel" }).click();
    await expect(dialog).toBeVisible();
    // elapsed-time: wait for the deferred chat list read to settle with no visible end signal
    await page.waitForTimeout(3000);
    if (!(await dialog.isVisible())) closed.push(round);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }

  expect(closed, "Create a channel closed while loading").toEqual([]);
  expect(errors).toEqual([]);
});
